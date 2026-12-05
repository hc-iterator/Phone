/**
 * dsh-agent-bus · 轮末 ack 台账自测（纯逻辑，不需要 DSH）
 *
 * 最终口径（2026-12-04 用户原话，以此为准）：
 *   **停手就唤醒，直到 ack 才不再唤醒。**
 *   · 停手 = 回合结束；不管这轮发没发过 agent_send/cmd_reply，只要没调 report_ack 就继续唤醒；
 *   · 每次唤醒固定一句；间隔 ≥20s；每 session 每分钟 ≤1 次；
 *   · 上限 maxAckRetries（默认 10），到上限才 giveUp 并在 Manager 侧留一条短台账；
 *   · 1 小时内已 giveUp 过不再纠缠；全局开关 ackEnforce 默认 false。
 *
 * 跑法：node test/ack.test.mjs；退出码 0 = 全过。
 */
import { AckLedger, FIXED_ACK_PROMPT, ACK_DEFAULTS, shouldTrackAck, canStopTask } from '../lib/ack.js';
import { resolveTarget } from '../index.js';

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${label}`); }
  else { fail++; console.log(`  FAIL ${label} ${extra}`); }
};

const T0 = 1_700_000_000_000;
const A = 'session-aaaa';
const B = 'session-bbbb';

// ① 停手未 ack（即使发过 agent_send）→ 唤醒
{
  const led = new AckLedger({ ackEnforce: true });
  led.notePending(A, { requestId: 'r1', from: 'mgr', at: T0 });
  const v = led.onTurnEnd(A, { now: T0 + 1000 });
  check('停手未 ack ⇒ retry', v.action === 'retry', JSON.stringify(v));
  check('第一次 retries=1', v.retries === 1);
  check('固定提示语含 report_ack', v.prompt.includes('report_ack'));
  check('提示语要求零参数、不要解释', v.prompt.includes('零参数') && v.prompt.includes('不要解释'));
}

// ② ack 后不再唤醒
{
  const led = new AckLedger({ ackEnforce: true });
  led.notePending(A, { requestId: 'r1', from: 'mgr', at: T0 });
  led.noteAck(A, undefined, T0 + 500);
  const v = led.onTurnEnd(A, { now: T0 + 1000 });
  check('ack 过 ⇒ acked（不再唤醒）', v.action === 'acked', JSON.stringify(v));
  check('ack 后 pending 被清', led.pending.has(A) === false);
  const again = led.onTurnEnd(A, { now: T0 + 2000 });
  check('消账后不再纠缠（none）', again.action === 'none', JSON.stringify(again));
}

// ③ 达到 maxAckRetries 停止 + 留台账（只一条）
{
  const led = new AckLedger({ ackEnforce: true, ackWakeGapMs: 0 });
  led.notePending(A, { requestId: 'r1', from: 'mgr', at: T0 });
  let v;
  for (let i = 0; i < 10; i++) v = led.onTurnEnd(A, { now: T0 + i * 1000 });
  check('第 10 次仍是 retry', v.action === 'retry' && v.retries === 10, JSON.stringify(v));
  v = led.onTurnEnd(A, { now: T0 + 20_000 });
  check('第 11 次判定 ⇒ gaveup', v.action === 'gaveup', JSON.stringify(v));
  check('台账只有一条', led.ledgerLines().length === 1, JSON.stringify(led.ledgerLines()));
  check('台账写明 10 次', led.ledgerLines()[0].includes('未 ack（10 次）'), led.ledgerLines()[0]);
}

// ④ 开关关闭 → 一行都不发
{
  const led = new AckLedger({});
  check('默认 ackEnforce=false', led.enabled === false);
  led.notePending(A, { requestId: 'r1', from: 'mgr', at: T0 });
  const v = led.onTurnEnd(A, { now: T0 + 1000 });
  check('开关关闭 ⇒ off', v.action === 'off', JSON.stringify(v));
}

// ⑤ 同一回合重复 ack 只记一次
{
  const led = new AckLedger({ ackEnforce: true });
  const r1 = led.noteAck(A, 'turn-1');
  const r2 = led.noteAck(A, 'turn-1');
  check('首次 ack 记一条', r1.ok === true && r1.duplicate === false);
  check('重复 ack 返回 duplicate', r2.duplicate === true);
  check('acked 只有一条', led.snapshot().acked.length === 1, JSON.stringify(led.snapshot().acked));
}

// ⑥ 跨会话不串
{
  const led = new AckLedger({ ackEnforce: true });
  led.notePending(A, { requestId: 'r1', from: 'mgr', at: T0 });
  const vb = led.onTurnEnd(B, { now: T0 + 1000 });
  check('B 无 pending ⇒ none', vb.action === 'none', JSON.stringify(vb));
  const va = led.onTurnEnd(A, { now: T0 + 1000 });
  check('A 照常触发', va.action === 'retry', JSON.stringify(va));
  led.noteAck(A, undefined, T0 + 2000);
  check('A 的 ack 不影响 B', led.ackedFor(B, undefined) === false);
}

// ⑦ 节流：同 session 每分钟最多 1 次
{
  const led = new AckLedger({ ackEnforce: true });
  led.notePending(A, { requestId: 'r1', from: 'mgr', at: T0 });
  led.onTurnEnd(A, { now: T0 });
  const second = led.onTurnEnd(A, { now: T0 + 10_000 });
  check('10 秒内 ⇒ throttled', second.action === 'throttled', JSON.stringify(second));
  const third = led.onTurnEnd(A, { now: T0 + 61_000 });
  check('61 秒后放行', third.action === 'retry' && third.retries === 2, JSON.stringify(third));
}

// ⑧ gaveUp 后 1 小时内不纠缠，1 小时后恢复
{
  const led = new AckLedger({ ackEnforce: true, ackWakeGapMs: 0, maxAckRetries: 1 });
  led.notePending(A, { requestId: 'r1', from: 'mgr', at: T0 });
  led.onTurnEnd(A, { now: T0 });
  const v = led.onTurnEnd(A, { now: T0 + 1000 });
  check('上限 1 ⇒ 第二次 gaveup', v.action === 'gaveup', JSON.stringify(v));
  led.notePending(A, { requestId: 'r2', from: 'mgr', at: T0 + 2000 });
  const cooldown = led.onTurnEnd(A, { now: T0 + 60_000 });
  check('1 小时内 ⇒ cooldown', cooldown.action === 'cooldown', JSON.stringify(cooldown));
  const later = led.onTurnEnd(A, { now: T0 + 2 * 3600 * 1000 });
  check('1 小时后恢复', later.action === 'retry', JSON.stringify(later));
}

// ⑨ 默认值
{
  check('默认上限 10', ACK_DEFAULTS.maxRetries === 10);
  check('默认间隔 20 秒', ACK_DEFAULTS.retryGapMs === 20000);
  check('默认每分钟 1 次', ACK_DEFAULTS.wakeGapMs === 60000);
  const led = new AckLedger({ ackEnforce: true, maxAckRetries: 2, ackWakeGapMs: 0 });
  check('maxAckRetries 可配', led.maxRetries === 2);
}

// ⑩ 硬约束：只有「管理员发过消息」才会开始唠叨
{
  const admins = new Set(['session-mgr', 'session-admin']);
  check('管理员发 ⇒ 记账', shouldTrackAck('session-mgr', admins) === true);
  check('另一个管理员发 ⇒ 也记账', shouldTrackAck('session-admin', admins) === true);
  check('Worker 之间互发 ⇒ 不记账', shouldTrackAck('session-worker', admins) === false);
  check('空发送者 ⇒ 不记账', shouldTrackAck('', admins) === false);
  check('名单为空 ⇒ 一律不记账（fail-closed）', shouldTrackAck('session-mgr', new Set()) === false);

  // 关键场景：管理员从没找过它 ⇒ 停手一万次也不唤醒
  const led = new AckLedger({ ackEnforce: true });
  let woke = 0;
  for (let i = 0; i < 5; i++) {
    const v = led.onTurnEnd('session-untouched', { now: T0 + i * 1000 });
    if (v.action === 'retry' || v.action === 'gaveup') woke++;
  }
  check('未收到管理员消息的 session 停手时不唤醒', woke === 0);
  check('它的 pending 始终为空', led.pending.has('session-untouched') === false);
}

// ⑪ agent_stop：管理员可停 / 非管理员被拒 / 停后不再唤醒 / 空闲幂等 / 目标不存在
{
  const admins = new Set(['session-mgr']);
  const managers = ['session-boss'];
  const approvers = ['session-approver'];

  check('管理员可停', canStopTask('session-mgr', { admins: [...admins], managers, approvers }) === true);
  check('manager 可停', canStopTask('session-boss', { admins: [], managers, approvers }) === true);
  check('approver 可停', canStopTask('session-approver', { admins: [], managers, approvers }) === true);
  check('普通 worker 被拒', canStopTask('session-worker', { admins: [...admins], managers, approvers }) === false);
  check('空身份被拒', canStopTask('', { admins: [...admins] }) === false);

  // 停后不再唤醒：清账之后，停手一万次也不催
  const led = new AckLedger({ ackEnforce: true });
  led.notePending(A, { requestId: 'r1', from: 'session-mgr', at: T0 });
  const before = led.onTurnEnd(A, { now: T0 + 1000 });
  check('停之前会催', before.action === 'retry', JSON.stringify(before));
  const cleared = led.clearFor(A);
  check('clearFor 清掉 pending', cleared.clearedPending === true);
  const after = led.onTurnEnd(A, { now: T0 + 2000 });
  check('停后不再唤醒', after.action === 'none', JSON.stringify(after));

  // 空闲幂等：没有 pending 时 clearFor 不炸、也不制造假账
  const idle = led.clearFor('session-idle');
  check('目标空闲时幂等（无账可清）', idle.clearedPending === false && idle.clearedGaveUp === false);
  check('幂等后也没有 pending', led.hasPending('session-idle') === false);

  // 目标不存在：解析层报错
  const miss = resolveTarget(['session-aaaa', 'session-bbbb'], 'zzzzzzzz');
  check('目标不存在时报错', miss.ok === false && typeof miss.error === 'string', JSON.stringify(miss));
  const amb = resolveTarget(['session-12345678-aaaa', 'session-12345678-bbbb'], '12345678');
  check('前缀有歧义时报错而不是乱选', amb.ok === false, JSON.stringify(amb));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;


