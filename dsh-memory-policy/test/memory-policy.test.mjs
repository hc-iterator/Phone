/**
 * dsh-memory-policy 自测：按身份定策略（记忆管理 V1.2）。
 *
 * 覆盖：
 *  1 manager → 压缩      2 approver → 压缩
 *  3 worker → 摘要       4 tester → 摘要
 *  5 未知身份 → 回落压缩（不崩）
 *  6 worker 无好经验 → 丢弃
 *  7 只有投票的会话 → 替换成 xxx投票
 *  8 混合会话里的投票块 → 也替换
 *  9 agent_bus 不进墓碑  10 userinput 不进墓碑
 * 11 墓碑超限被收纳    12 查询默认分页 10 条
 * 13 第二页 hasMore    14 正文按需取（recall）
 * 15 无 sessionSettings 服务时不崩
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `memory-policy-${Date.now()}`);
fs.mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;

const T = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS', name, extra); }
  else { fail++; console.log('FAIL', name, extra); }
};

// 1-4 身份 → 策略
ok('1 manager 走压缩', T.policyFor('manager') === 'compress');
ok('2 approver 走压缩', T.policyFor('approver') === 'compress');
// V1.6：worker/tester 由「摘要」改成「直接丢弃过程，只留事实+经验」。
ok('3 worker 走丢弃', T.policyFor('worker') === 'discard');
ok('4 tester 走丢弃', T.policyFor('tester') === 'discard');

// 5 未知身份回落
ok('5a 未知身份回落 compress', T.policyFor('root') === 'compress' && T.policyFor(undefined) === 'compress' && T.policyFor('') === 'compress');
ok('5b 大小写不敏感', T.policyFor('MANAGER') === 'compress' && T.policyFor('Worker') === 'discard');

// 6 无好经验 → 丢弃
ok('6 worker 无好经验丢弃', T.decideAtThreshold('worker', { hasGoodExperience: false }) === 'discard');
ok('6b manager 即使没经验也压缩', T.decideAtThreshold('manager', { hasGoodExperience: false }) === 'compress');

// worker 摘要：保留自选 + 压其余
{
  const blocks = [
    { id: 'b1', text: '第一段' }, { id: 'b2', text: '第二段' },
    { id: 'b3', text: '第三段' }, { id: 'b4', text: '第四段' }, { id: 'b5', text: '第五段' },
  ];
  const r = T.summarizeForWorker(blocks, { keep: 2 });
  ok('6c 摘要保留前 2 段、压其余 3 段', r.kept.length === 2 && r.dropped === 3 && r.summary.includes('其余 3 段'), JSON.stringify(r.kept));
}

// 7 只有投票的会话 → xxx投票
{
  const votes = [{ id: 'v1', kind: 'vote', text: '会话 A 请求重启，同意/拒绝？' }, { id: 'v2', kind: 'vote', text: '另一条投票' }];
  const out = T.normalizeSession(votes);
  ok('7a 投票会话被替换成一条', out.length === 1 && out[0].text === 'xxx投票', JSON.stringify(out));
  ok('7b 不是投票会话不替换', T.isVoteOnlySession([{ kind: 'vote' }, { kind: 'text' }]) === false);
}

// 8 混合会话：投票块也替换
{
  const mixed = T.normalizeSession([{ id: 'v', kind: 'vote', text: '长投票内容' }, { id: 'n', kind: 'text', source: 'agent', text: '正常内容' }]);
  ok('8 混合会话里的投票被折叠', mixed[0].text === 'xxx投票' && mixed[1].text === '正常内容');
}

// 9/10 agent_bus / userinput 不进墓碑
{
  const bus = T.normalizeBlock({ id: 'b', source: 'agent-bus', text: '来自 agent bus 的消息' });
  const ui = T.normalizeBlock({ id: 'u', source: 'userinput', text: '用户原话' });
  const norm = T.normalizeBlock({ id: 'n', source: 'agent', text: '普通块' });
  ok('9 agent_bus 不进墓碑', bus.tombstone === false);
  ok('10 userinput 不进墓碑', ui.tombstone === false);
  ok('10b 普通块进墓碑', norm.tombstone === true);
}

// 11 墓碑超限收纳
{
  const many = Array.from({ length: 25 }, (_, i) => T.tombstoneEntry({ id: 't' + i, text: '块 ' + i, source: 'agent' }));
  const out = T.condenseTombstones(many, 20);
  ok('11a 收纳后条数 ≤ 上限', out.length <= 20, 'len=' + out.length);
  ok('11b 第一条是"更早查询"', out[0].condensed === true && out[0].oneLine.includes('更早') && out[0].oneLine.includes('memory_query'), out[0].oneLine);
  ok('11c 收纳条数对得上', out[0].covered === 25 - Math.floor(20 / 2), 'covered=' + out[0].covered);
}

// 12/13 分页
{
  const list = Array.from({ length: 25 }, (_, i) => ({ id: 'p' + i, oneLine: '摘要' + i, tokens: 1 }));
  const p1 = T.paginate(list);
  ok('12 默认每页 10 条', p1.size === 10 && p1.items.length === 10 && p1.total === 25 && p1.hasMore === true, JSON.stringify({ size: p1.size, n: p1.items.length }));
  const p3 = T.paginate(list, 3);
  ok('13 第三页 5 条且没有更多', p3.items.length === 5 && p3.hasMore === false);
}

// 14 正文按需取
{
  T.saveBody('tomb-x', '这是墓碑正文，只有 recall 才取');
  T.saveTombstones([T.tombstoneEntry({ id: 'tomb-x', text: '索引一行', source: 'agent' })]);
  const tombs = T.loadTombstones();
  ok('14a 索引里只有一行摘要', tombs.length === 1 && tombs[0].oneLine === '索引一行' && !('body' in tombs[0]));
  ok('14b recall 取到正文', T.loadBody('tomb-x') === '这是墓碑正文，只有 recall 才取');
  ok('14c 取不存在的正文返回 null', T.loadBody('nope') === null);
}

// 15 无 sessionSettings 服务时不崩（走假 ctx 的 identityOf）
{
  let threw = '';
  try {
    const handlers = new Map();
    const ctx = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'on') return (n, fn) => { handlers.set(n, fn); return () => {}; };
        if (prop === 'effect') return (fn) => { try { fn(); } catch { /* ignore */ } return () => {}; };
        if (prop === 'get') return () => undefined;   // 故意没有 sessionSettings
        if (prop === 'tools') return { register: () => () => {} };
        return undefined;
      },
    });
    T.apply(ctx, {});
  } catch (e) { threw = String(e && e.message); }
  ok('15 无 sessionSettings 不崩', threw === '', threw);
}

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
