import { test as __nodeTest } from 'node:test';
let __pass = 0;
let __total = 0;
const test = (name, fn) => { __total += 1; return __nodeTest(name, async (...a) => { const r = await fn(...a); __pass += 1; return r; }); };
process.on('exit', () => { console.log(`\nRESULT: ${__pass}/${__total} passed`); });
import assert from 'node:assert/strict';
import { newState, recordVote, tick, canCommit, pendingTargets, degradeIfStuck } from './index.js';

const T0 = Date.parse('2026-10-31T04:00:00.000Z');

function fresh(targets = ['session-a', 'session-b']) {
  return newState({ id: 'r1', requester: 'session-me', note: '测试', targets, now: T0 });
}

test('newState 去掉重复与发起者自身', () => {
  const s = newState({ id: 'r', requester: 'me', targets: ['me', 'a', 'a', 'b'], now: T0 });
  assert.deepEqual(s.targets, ['a', 'b']);
  assert.equal(s.phase, 'collecting');
  assert.equal(s.token, null);
});

test('recordVote 只认被通知者，且拒绝必须写理由', () => {
  const s = fresh();
  assert.equal(recordVote(s, 'session-x', 'allow').error, '你不是本次被通知的对象');
  assert.equal(recordVote(s, 'session-a', 'deny').error, '拒绝必须附上理由');
  assert.equal(recordVote(s, 'session-a', 'deny', '  ').error, '拒绝必须附上理由');
});

test('一票同意后仍未批准；全部同意才批准（不再生成 token）', () => {
  let s = fresh();
  const r1 = recordVote(s, 'session-a', 'allow', undefined, T0 + 1000);
  assert.equal(r1.transition, null);
  assert.equal(r1.state.phase, 'collecting');
  assert.deepEqual(pendingTargets(r1.state), ['session-b']);

  const r2 = recordVote(r1.state, 'session-b', 'allow', undefined, T0 + 2000);
  assert.equal(r2.transition, 'approved');
  assert.equal(r2.state.phase, 'approved');
  // 2026-11-21 起不再生成 token：一次性由插件记住的状态保证
  assert.equal(r2.state.token, null);
});

test('任一拒绝立即 denied，并保留理由', () => {
  const r = recordVote(fresh(), 'session-b', 'deny', '正在跑 40 分钟构建', T0 + 1000);
  assert.equal(r.transition, 'denied');
  assert.equal(r.state.phase, 'denied');
  assert.equal(r.state.votes['session-b'].reason, '正在跑 40 分钟构建');
});

test('重复投票被拒', () => {
  const r1 = recordVote(fresh(), 'session-a', 'allow');
  assert.equal(recordVote(r1.state, 'session-a', 'allow').error, '你已经表决过了');
});

test('tick：5 分钟催一次，10 分钟作废', () => {
  const s = fresh();
  assert.equal(tick(s, T0 + 60_000).nudge, false);

  const at5 = tick(s, T0 + 5 * 60_000);
  assert.equal(at5.nudge, true);
  assert.equal(at5.state.phase, 'collecting');
  assert.equal(at5.state.nudged, true);

  // 已经催过就不再催
  assert.equal(tick(at5.state, T0 + 6 * 60_000).nudge, false);

  const at10 = tick(s, T0 + 10 * 60_000);
  assert.equal(at10.state.phase, 'expired');
});

test('canCommit：只认状态、不看 token（一次性靠状态）', () => {
  const s = fresh();
  assert.equal(canCommit(null, 'x').ok, false);
  assert.equal(canCommit(s, 'x').ok, false);            // 还在 collecting

  // ① 批准后：无参数也能提交
  const approved = recordVote(recordVote(s, 'session-a', 'allow').state, 'session-b', 'allow').state;
  assert.equal(canCommit(approved).ok, true);
  assert.equal(canCommit(approved, '任意旧 token').ok, true);   // 旧 token 被忽略

  // ② 提交一次后：状态已 consumed，第二次拒绝
  const used = { ...approved, tokenUsed: true, phase: 'committed' };
  assert.equal(canCommit(used).ok, false);
  assert.match(canCommit(used).error, /已经执行过|不能重复|committed/);
  // 兼容旧状态：phase 仍是 approved 但 tokenUsed=true
  assert.equal(canCommit({ ...approved, tokenUsed: true }).ok, false);

  // ③ 收集阶段：拒绝
  assert.equal(canCommit(s).ok, false);
  assert.match(canCommit(s).error, /collecting/);
});

test('批准超过 10 分钟失效', () => {
  const s = fresh();
  const approved = recordVote(recordVote(s, 'session-a', 'allow', undefined, T0).state, 'session-b', 'allow', undefined, T0).state;
  assert.equal(canCommit(approved, undefined, T0 + 60_000).ok, true);
  assert.equal(canCommit(approved, undefined, T0 + 11 * 60_000).ok, false);
});

test('phase=approved 但还有未表决者 ⇒ 拒绝，并列出未决 id', () => {
  const s = fresh(['session-a', 'session-b', 'session-c']);
  // 只投两票就人为把状态标成 approved（模拟状态被外部改坏/老版本残留）
  const partial = recordVote(recordVote(s, 'session-a', 'allow').state, 'session-b', 'allow').state;
  const forced = { ...partial, phase: 'approved', approvedAt: new Date(T0).toISOString() };

  // 时间点用 T0+1s，避免被"批准后超过 10 分钟"那条先挡住
  const gate = canCommit(forced, undefined, T0 + 1000);
  assert.equal(gate.ok, false);
  assert.match(gate.error, /未表决/);
  assert.match(gate.error, /session-c/);          // 一眼能看出谁没投
  assert.match(gate.error, /1 个会话未表决/);

  // 正常走完表决（全员投完）之后就能提交
  const s2 = fresh(['session-a', 'session-b']);
  const done = recordVote(recordVote(s2, 'session-a', 'allow').state, 'session-b', 'allow').state;
  assert.equal(done.phase, 'approved');
  assert.equal(pendingTargets(done).length, 0);
  assert.equal(canCommit(done).ok, true);
});

// 2027-01-02（DSH 0.4.0-rc.2 回归）：降级批准记下的 nonResponders 不能再算未决。
test('降级批准：nonResponders 被豁免，canCommit 放行；仍活着的未投者不被豁免', () => {
  const s = fresh(['session-a', 'session-b', 'session-c']);
  const voted = recordVote(s, 'session-a', 'allow').state;
  const at = T0 + 3 * 60_000;

  // b 还活着（慢），c 确实投不了票 ⇒ 可以降级，但 b 不算 nonResponders，仍须等它的票
  const stillSlow = degradeIfStuck(voted, at, (sid) => sid !== 'session-c');
  assert.equal(stillSlow.degraded, true);
  assert.deepEqual(stillSlow.state.nonResponders, ['session-c']);
  assert.deepEqual(pendingTargets(stillSlow.state), ['session-b']);
  assert.equal(canCommit(stillSlow.state, undefined, at + 1000).ok, false);

  // b、c 都投不了票 ⇒ 降级为 approved，两者进 nonResponders
  const down = degradeIfStuck(voted, at, (sid) => sid === 'session-a');
  assert.equal(down.degraded, true);
  assert.deepEqual(down.state.nonResponders, ['session-b', 'session-c']);
  assert.equal(down.state.phase, 'approved');
  assert.deepEqual(pendingTargets(down.state), []);
  assert.equal(canCommit(down.state, undefined, at + 1000).ok, true);

  // 没有 nonResponders 的 approved（状态被外部改坏）仍然拒绝提交
  const forced = { ...voted, phase: 'approved', approvedAt: new Date(at).toISOString() };
  assert.equal(canCommit(forced, undefined, at + 1000).ok, false);
  // 收集阶段的 nonResponders 字段不赋予豁免权（仅防御性）
  assert.deepEqual(pendingTargets({ ...voted, nonResponders: ['session-b', 'session-c'] }), ['session-b', 'session-c']);
});
