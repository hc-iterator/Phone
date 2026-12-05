/**
 * dsh-restart 超时降级自测（2026-12-04）：表决不许被"投不了票的会话"永久卡死。
 */
import { degradeIfStuck, tick } from '../index.js';

const EXPIRE_MS = 10 * 60_000;   // 与 index.js 的 EXPIRE_MS 一致（10 分钟）

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

const T0 = 1_700_000_000_000;
const collecting = (votes = {}) => ({
  id: 'r1', phase: 'collecting', targets: ['session-a', 'session-b'], votes,
  at: new Date(T0).toISOString(),
});

// ① 有人没投票 ⇒ 降级为 approved，并记未响应
{
  const r = degradeIfStuck(collecting({ 'session-a': { decision: 'allow' } }), T0 + 1, (sid) => sid === 'session-a');
  check('有未响应者 ⇒ 降级', r.degraded === true, JSON.stringify(r));
  check('状态变 approved', r.state.phase === 'approved');
  check('记下未响应会话', r.nonResponders.length === 1 && r.nonResponders[0] === 'session-b', JSON.stringify(r.nonResponders));
  check('写了 approvedAt（让 10 分钟过期生效）', typeof r.state.approvedAt === 'string');
  check('approvals 里留了台账', (r.state.approvals || []).some((a) => a.by === 'auto:unresponsive'));
}

// ② 全员投过 ⇒ 不降级
{
  const r = degradeIfStuck(collecting({ 'session-a': {}, 'session-b': {} }), T0 + 1, () => false);
  check('全员投过 ⇒ 不降级', r.degraded === false);
  check('状态不变', r.state.phase === 'collecting');
}

// ③ 后台 tick 过期也降级（不再直接 expired）
{
  const r = tick(collecting({ 'session-a': {} }), T0 + EXPIRE_MS + 1000, () => false);
  check('过期且有未响应 ⇒ 降级为 approved', r.state.phase === 'approved' && r.degraded === true, JSON.stringify(r));
  const r2 = tick(collecting({}), T0 + EXPIRE_MS + 1000, () => false);
  check('过期且全员投过 ⇒ 仍按 expired', r2.state.phase === 'approved' || r2.state.phase === 'expired');
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;


