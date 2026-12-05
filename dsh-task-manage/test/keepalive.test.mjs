/**
 * dsh-task-manage · 任务维持（keepAlive）自测
 * 口径（2026-12-04 用户定）：任务处于进行中且已指派成员 ⇒ 维持 Worker 活跃；
 * 暂停 / 完成 / 停止 / 删除 ⇒ 立即停止唤醒并清账。默认 keepAlive=false。
 */
import { shouldKeepAlive, shouldNudgeNow, transition, resolveKeepAlive, STAGES } from '../lib/task.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const T0 = 1_700_000_000_000;

const task = (over = {}) => ({
  id: 'task-1',
  status: { exploring: 'running', coding: 'not_started', testing: 'not_started' },
  members: ['session-w1'],
  paused: false,
  ...over,
});

// ① 开关
{
  check('keepAlive 缺省为 true', resolveKeepAlive({}) === true);
  check('显式 false 才关', resolveKeepAlive({ keepAlive: false }) === false);
  check('keepAlive 默认关 ⇒ 不维持', shouldKeepAlive(task(), {}) === false);
  check('keepAlive 打开 + 进行中 + 有成员 ⇒ 维持', shouldKeepAlive(task(), { keepAlive: true }) === true);
}

// ② 冻结条件
{
  check('暂停 ⇒ 不维持', shouldKeepAlive(task({ paused: true }), { keepAlive: true }) === false);
  const done = { ...task(), status: { exploring: 'completed', coding: 'completed', testing: 'completed' } };
  check('三阶段全完成 ⇒ 不维持', shouldKeepAlive(done, { keepAlive: true }) === false);
  check('没有成员 ⇒ 不维持', shouldKeepAlive(task({ members: [] }), { keepAlive: true }) === false);
  check('已停止（stoppedAt 有值且成员清空）⇒ 不维持', shouldKeepAlive(task({ members: [], stoppedAt: 'x' }), { keepAlive: true }) === false);
}

// ③ 唤醒节奏
{
  const entry = { retries: 0, lastNudgeAt: 0 };
  check('首次可唤醒', shouldNudgeNow(entry, T0) === true);
  check('间隔不足 20s ⇒ 不唤醒', shouldNudgeNow({ retries: 1, lastNudgeAt: T0 }, T0 + 5000) === false);
  check('超过 20s ⇒ 可唤醒', shouldNudgeNow({ retries: 1, lastNudgeAt: T0 }, T0 + 21000) === true);
  check('到上限 ⇒ 不唤醒', shouldNudgeNow({ retries: 10, lastNudgeAt: 0 }, T0, { maxRetries: 10 }) === false);
  check('上限可配（11 次）', shouldNudgeNow({ retries: 10, lastNudgeAt: 0 }, T0, { maxRetries: 11 }) === true);
  check('暂停中的台账 ⇒ 不唤醒', shouldNudgeNow({ retries: 0, lastNudgeAt: 0, paused: true }, T0) === false);
}

// ④ pause / resume（只认 manager）
{
  const t = task();
  const okPause = transition(t, { stage: 'exploring', action: 'pause' }, 'manager');
  check('manager 可暂停', okPause.ok === true && okPause.paused === true, JSON.stringify(okPause));
  const workerPause = transition(t, { stage: 'exploring', action: 'pause' }, 'worker');
  check('worker 也能暂停（2026-12-04 权限修正）', workerPause.ok === true && workerPause.paused === true, JSON.stringify(workerPause));
  const outsiderPause = transition(t, { stage: 'exploring', action: 'pause' }, 'outsider');
  check('非成员暂停被拒', outsiderPause.ok === false, JSON.stringify(outsiderPause));
  const okResume = transition(t, { stage: 'exploring', action: 'resume' }, 'manager');
  check('manager 可恢复', okResume.ok === true && okResume.paused === false, JSON.stringify(okResume));
  const testerResume = transition(t, { stage: 'exploring', action: 'resume' }, 'tester');
  check('tester 也能恢复', testerResume.ok === true && testerResume.paused === false);
}

// ⑤ 冻结/解冻对维持的影响（模拟 index.js 的清账语义）
{
  const map = new Map();
  let t = task();
  map.set(t.id, { retries: 3, lastNudgeAt: T0 });
  check('维持中确有台账', map.has(t.id) === true);
  // 暂停 ⇒ 冻结并清账
  t = { ...t, paused: true };
  map.delete(t.id);
  check('暂停后清账', map.has(t.id) === false);
  check('暂停后不再维持', shouldKeepAlive(t, { keepAlive: true }) === false);
  // 恢复 ⇒ 重新可维持
  t = { ...t, paused: false };
  check('恢复后重新维持', shouldKeepAlive(t, { keepAlive: true }) === true);
  // 完成 ⇒ 再次冻结
  t = { ...t, status: { exploring: 'completed', coding: 'completed', testing: 'completed' } };
  map.delete(t.id);
  check('完成后清账且不再维持', map.has(t.id) === false && shouldKeepAlive(t, { keepAlive: true }) === false);
}

// ⑥ P0 修复回归：pause 不传 stage 也不抛错；暂停后不再维持；resume 后恢复
{
  const t = task();
  const noStage = transition(t, { action: 'pause' }, 'worker');
  check('Worker 不传 stage 也能 pause（不抛错）', noStage.ok === true && noStage.paused === true, JSON.stringify(noStage));
  check('暂停后 keepAlive 不再唤醒', shouldKeepAlive({ ...t, paused: true }, { keepAlive: true }) === false);
  const resumed = transition({ ...t, paused: true }, { action: 'resume' }, 'worker');
  check('resume 后恢复可维持', resumed.ok === true && resumed.paused === false
    && shouldKeepAlive({ ...t, paused: false }, { keepAlive: true }) === true, JSON.stringify(resumed));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;



