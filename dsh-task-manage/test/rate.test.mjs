/** lib/rate.js 自测：PM 15/min 限速 + Worker ≥5 排队 / 按 Worker 计 / 优先级 / 让位 */
import * as L from '../lib/rate.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const T0 = 1_700_000_000_000;

// ① PM 限速：15 次放行，第 16 次 rate_limited
{
  const s = L.createState();
  let okCount = 0;
  let last;
  for (let i = 0; i < 16; i += 1) {
    last = L.pmTake(s, { actor: 'pm-1', now: T0 + i * 10 });
    if (last.ok) okCount += 1;
  }
  check('① 前 15 次放行', okCount === 15, String(okCount));
  check('① 第 16 次报 rate_limited', last.ok === false && last.code === 'rate_limited', JSON.stringify(last));
  check('① 报错里带重置时间', typeof last.resetAt === 'number' && last.resetAt > T0);
  check('① 文案含 rate_limited', String(last.error).includes('rate_limited'), last.error);
}

// ② 滑动窗口：过窗口后可再调
{
  const s = L.createState();
  for (let i = 0; i < 15; i += 1) L.pmTake(s, { actor: 'pm-2', now: T0 });
  check('② 满 15 次后拒绝', L.pmTake(s, { actor: 'pm-2', now: T0 + 1000 }).ok === false);
  check('② 61 秒后恢复', L.pmTake(s, { actor: 'pm-2', now: T0 + 61_000 }).ok === true);
}

// ③ 按 actor 独立计数
{
  const s = L.createState();
  for (let i = 0; i < 15; i += 1) L.pmTake(s, { actor: 'pm-3', now: T0 });
  check('③ 另一个 actor 不受影响', L.pmTake(s, { actor: 'pm-4', now: T0 }).ok === true);
}

// ④ 不足 5 个在跑：不排队
{
  const s = L.createState();
  for (let i = 0; i < 4; i += 1) L.markRunning(s, { projectId: 'p1', workerId: 'w' + i, now: T0 });
  const r = L.enqueue(s, { projectId: 'p1', workerId: 'idle-1', now: T0 });
  check('④ 4 个在跑 ⇒ 不排队', r.ok === true && r.queued === false && r.reason === 'below_threshold', JSON.stringify(r));
}

// ⑤ 满 5 个：空闲 Worker 的消息排队
{
  const s = L.createState();
  for (let i = 0; i < 5; i += 1) L.markRunning(s, { projectId: 'p2', workerId: 'w' + i, now: T0 });
  const r = L.enqueue(s, { projectId: 'p2', workerId: 'idle-1', now: T0, message: '干活' });
  check('⑤ 5 个在跑 ⇒ 排队', r.ok === true && r.queued === true, JSON.stringify(r));
  check('⑤ 队列里有一条', L.rank(s, { projectId: 'p2', now: T0 }).length === 1);
}

// ⑥ 按 Worker 计：同一 Worker 多条消息只占一个位
{
  const s = L.createState();
  for (let i = 0; i < 5; i += 1) L.markRunning(s, { projectId: 'p3', workerId: 'w' + i, now: T0 });
  L.enqueue(s, { projectId: 'p3', workerId: 'idle-1', now: T0, message: 'm1' });
  const again = L.enqueue(s, { projectId: 'p3', workerId: 'idle-1', now: T0 + 1000, message: 'm2' });
  check('⑥ 同一 Worker 不重复占位', again.deduped === true && L.rank(s, { projectId: 'p3', now: T0 }).length === 1, JSON.stringify(again));
  check('⑥ 但积压条数累加', again.entry.messages === 2, String(again.entry.messages));
}

// ⑦ 优先级：等得越久越高
{
  const s = L.createState();
  for (let i = 0; i < 5; i += 1) L.markRunning(s, { projectId: 'p4', workerId: 'w' + i, now: T0 });
  L.enqueue(s, { projectId: 'p4', workerId: 'idle-1', now: T0 });
  const p0 = L.rank(s, { projectId: 'p4', now: T0 })[0].priority;
  const p1 = L.rank(s, { projectId: 'p4', now: T0 + 60_000 })[0].priority;
  check('⑦ 等 1 分钟后优先级上升', p1 > p0, `${p0} → ${p1}`);
}

// ⑧ 刚停下的 Worker 优先级低（有让位惩罚）
{
  const s = L.createState();
  for (let i = 0; i < 5; i += 1) L.markRunning(s, { projectId: 'p5', workerId: 'w' + i, now: T0 });
  L.enqueue(s, { projectId: 'p5', workerId: 'idle-new', now: T0 });
  L.enqueue(s, { projectId: 'p5', workerId: 'idle-stopped', now: T0 });
  // 让它"刚跑过又刚停下" ⇒ justStopped 惩罚
  L.markRunning(s, { projectId: 'p5', workerId: 'idle-stopped', now: T0 + 10 });
  L.markStopped(s, { projectId: 'p5', workerId: 'idle-stopped' });
  const ranked = L.rank(s, { projectId: 'p5', now: T0 + 60_000 });
  check('⑧ 刚停下的排在后面', ranked[0].workerId === 'idle-new' && ranked[1].workerId === 'idle-stopped', JSON.stringify(ranked.map((x) => [x.workerId, x.priority])));
}

// ⑨ 到阈值 ⇒ 选在跑最早的那个让位
{
  const s = L.createState();
  L.markRunning(s, { projectId: 'p6', workerId: 'early', now: T0 });
  L.markRunning(s, { projectId: 'p6', workerId: 'late', now: T0 + 30_000 });
  for (let i = 0; i < 3; i += 1) L.markRunning(s, { projectId: 'p6', workerId: 'w' + i, now: T0 + 40_000 });
  L.enqueue(s, { projectId: 'p6', workerId: 'waiter', now: T0 });
  const low = L.pickPreemption(s, { projectId: 'p6', now: T0 + 1000, threshold: 5 });
  check('⑨ 优先级不够时不让位', low.preempt === false && low.reason === 'below_priority', JSON.stringify(low));
  const hit = L.pickPreemption(s, { projectId: 'p6', now: T0 + 600_000, threshold: 5 });
  check('⑨ 到阈值 ⇒ 让位', hit.preempt === true, JSON.stringify(hit));
  check('⑨ 让位对象是在跑最早的', hit.pauseWorkerId === 'early', hit.pauseWorkerId);
  check('⑨ 让位对象是等待者', hit.replaceWith === 'waiter');
  check('⑨ 通知文案含让位与原因', String(hit.notice).includes('暂停让位') && String(hit.notice).includes('waiter'), hit.notice);
}

// ⑩ 上位：等待者进 running、出队列
{
  const s = L.createState();
  for (let i = 0; i < 5; i += 1) L.markRunning(s, { projectId: 'p7', workerId: 'w' + i, now: T0 });
  L.enqueue(s, { projectId: 'p7', workerId: 'waiter', now: T0 });
  const pr = L.promote(s, { projectId: 'p7', workerId: 'waiter', now: T0 + 1000 });
  check('⑩ 上位成功', pr.ok === true && pr.workerId === 'waiter', JSON.stringify(pr));
  check('⑩ 队列空了', L.rank(s, { projectId: 'p7', now: T0 }).length === 0);
  check('⑩ running 数 +1', L.runningCount(s, 'p7') === 6, String(L.runningCount(s, 'p7')));
}

// ⑪ 在跑的 Worker 自己不受排队影响
{
  const s = L.createState();
  for (let i = 0; i < 5; i += 1) L.markRunning(s, { projectId: 'p8', workerId: 'w' + i, now: T0 });
  const r = L.enqueue(s, { projectId: 'p8', workerId: 'w0', now: T0 });
  check('⑪ 在跑的不排队', r.queued === false && r.reason === 'running', JSON.stringify(r));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;
