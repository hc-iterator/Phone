/** lib/round.js 自测：next（推进）/ ahead（放行完成）/ back（回退）三动作 + 不变量 3/4 */
import * as R from '../lib/round.js';
import { next, ahead, back, currentStage, isDone, sumUsage, normalize, statusLine, STAGES } from '../lib/round.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const T0 = 1_700_000_000_000;

const base = () => ({
  id: 'task-1', name: '转写P21-P40', lifecycle: 'active', round: 1,
  status: { exploring: 'not_started', coding: 'not_started', testing: 'not_started' },
  rounds: [{ n: 1, startAt: T0, startedBy: 's-mgr', reason: 'init', deliveries: [], status: 'open' }],
  approvals: [],
});

// ① 口径：删掉了 jump* 与 rewind
{
  check('没有 rewind', R.rewind === undefined);
  check('没有 jumpahead', R.jumpahead === undefined);
  check('没有 jumpback', R.jumpback === undefined);
  check('有 ahead / back / next', typeof R.ahead === 'function' && typeof R.back === 'function' && typeof R.next === 'function');
}

// ② next 只推进到 running，不完成
{
  const t = base();
  const r = next(t, { by: 's-w', message: '开始探', now: T0 + 1000 });
  check('next 把 exploring 点成 running', r.ok && r.task.status.exploring === 'running');
  check('next 不完成任何阶段', r.task.status.exploring !== 'completed');
  check('next 记交付', r.task.rounds[0].deliveries.length === 1);
  const again = next(r.task, { by: 's-w', now: T0 + 2000 });
  check('重复 next 只记交付（alreadyRunning）', again.ok && again.alreadyRunning === true && again.task.status.exploring === 'running');
}

// ③ ahead：必须带 pio（不变量 3 的落点）
{
  const t = base(); t.status.exploring = 'running';
  const bad = ahead(t, { by: 's-w', now: T0 });
  check('空 pio ⇒ needs_pio', bad.ok === false && bad.code === 'needs_pio', JSON.stringify(bad));
  const ok = ahead(t, { pio: 'PM-2026-12-05', by: 's-mgr', message: '探索合格', now: T0 });
  check('带 pio 可放行', ok.ok && ok.task.status.exploring === 'completed');
  const ap = ok.task.approvals[0];
  check('approvals 写入 {at,by,pio,message}', ap && ap.at === T0 && ap.by === 's-mgr' && ap.pio === 'PM-2026-12-05' && ap.message === '探索合格', JSON.stringify(ap));
  check('ahead 记录带 stage', ap.stage === 'exploring');
}

// ④ 三段走完：next + ahead 交替
{
  let t = base();
  t = next(t, { by: 's-w', now: T0 }).task;            // exploring running
  t = ahead(t, { pio: 'p1', by: 's-mgr', now: T0 }).task; // exploring completed
  check('完成后 exploring=completed', t.status.exploring === 'completed');
  t = next(t, { by: 's-w', now: T0 }).task;            // coding running
  check('next 把 coding 点起来', t.status.coding === 'running');
  t = ahead(t, { pio: 'p2', by: 's-mgr', now: T0 }).task;
  t = next(t, { by: 's-w', now: T0 }).task;            // testing running
  check('testing 起来', t.status.testing === 'running');
  const done = ahead(t, { pio: 'p3', by: 's-mgr', now: T0 });
  check('testing 放行后全完成', done.ok && isDone(done.task) === true);
  check('testing 完成 ⇒ 当前轮归档', done.task.rounds.find((x) => x.n === 1).status === 'archived');
  check('三条 ahead 记录都在', done.task.approvals.length === 3);
}

// ⑤ back：round+1、旧轮归档（不变量 4）
{
  const t = base();
  t.status.exploring = 'completed'; t.status.coding = 'running';
  const r = back(t, { pio: 'PM-1', by: 's-w', message: '编码失败退回探索', to: 'exploring', now: T0 + 5000 });
  check('back 成功', r.ok === true, JSON.stringify(r));
  check('round 变成 2', r.task.round === 2);
  check('旧轮 archived', r.task.rounds.find((x) => x.n === 1).status === 'archived');
  check('新轮 open 且带 message', r.task.rounds.find((x) => x.n === 2).status === 'open' && r.task.rounds.find((x) => x.n === 2).deliveries.length === 1);
  check('目标阶段 running，其后 not_started', r.task.status.exploring === 'running' && r.task.status.coding === 'not_started' && r.task.status.testing === 'not_started');
  check('back 记录 pio', back(t, { pio: 'p9', message: '再来一轮', to: 'coding', now: T0 }).task.rounds.find((x) => x.n === 2).pio === 'p9');
}

// ⑥ 生命周期锁
{
  const t = base(); t.lifecycle = 'cancelled';
  check('已取消卡 next 被拒', next(t, {}).code === 'lifecycle_locked');
  check('已取消卡 ahead 被拒', ahead(t, { pio: 'x' }).code === 'lifecycle_locked');
  check('已取消卡 back 被拒', back(t, { pio: 'p', message: 'm' }).code === 'lifecycle_locked');
}

// ⑦ usage 合计 / normalize / statusLine / 纯函数
{
  const t = base();
  t.rounds[0].usage = { token: 100, money: 0.1, time: 10 };
  t.rounds.push({ n: 2, usage: { token: 250, money: 0.25, time: 30 }, status: 'open', deliveries: [] });
  const u = sumUsage(t);
  check('usage 合计正确', u.token === 350 && Math.abs(u.money - 0.35) < 1e-9 && u.time === 40, JSON.stringify(u));

  const n = normalize({ id: 'x' });
  check('缺 status 自动补齐', STAGES.every((s) => n.status[s] === 'not_started'));
  check('缺 rounds 自动补首轮', n.rounds.length === 1);
  check('空卡 currentStage=exploring', currentStage(n) === 'exploring');
  check('statusLine 可读', statusLine(n).includes('探索=not_started'), statusLine(n));

  const before = JSON.stringify(base());
  const t2 = base();
  next(t2, { by: 'w', now: T0 }); ahead(t2, { pio: 'p', now: T0 }); back(t2, { pio: 'p', message: 'm', now: T0 });
  check('三个动作都不改入参', JSON.stringify(t2) === before);
}


// ⑧ 评审四处修正 + 回退通知规则（2026-12-05）
{
  // ① next(state:'completed') 只通知，不改状态
  const t = base();
  const r = next(t, { state: 'completed', message: '我这边做完了', now: T0 });
  check('① next(state=completed) 不改阶段', r.ok === true && r.task.status.exploring === 'not_started' && r.changed === false, JSON.stringify(r).slice(0, 160));
  check('① 产出 notify_pm 事件', r.notified === true && r.events[0].kind === 'notify_pm', JSON.stringify(r.events));

  // ② 全完成 ⇒ ok:true + 通知，而不是失败
  const done = base();
  done.status = { exploring: 'completed', coding: 'completed', testing: 'completed' };
  const r2 = next(done, { message: '全部做完', now: T0 });
  check('② 全完成 ⇒ ok:true（不报 all_done 失败）', r2.ok === true && r2.done === true, JSON.stringify(r2).slice(0, 160));
  check('② 全完成仍产出通知事件', r2.events[0].kind === 'all_done_notify');

  // ③ back 缺 pio / message 一律拒绝
  const t3 = base(); t3.status.exploring = 'running';
  check('③ back 缺 pio ⇒ needs_pio', back(t3, { message: 'm' }).code === 'needs_pio');
  check('③ back 缺 message ⇒ needs_message', back(t3, { pio: 'p' }).code === 'needs_message');

  // ④ ahead 不能跳过前置阶段（V1.6）
  const t4 = base(); t4.status.exploring = 'running';
  const bad = ahead(t4, { pio: 'p1', stage: 'coding', now: T0 });
  check('④ exploring 未完成时 ahead(coding) 被拒', bad.ok === false && bad.code === 'stage_blocked', JSON.stringify(bad).slice(0, 160));
}

// ⑨ 回退通知规则：exploring ⇒ pm；coding/testing ⇒ null
{
  const t = base();
  t.status.exploring = 'completed'; t.status.coding = 'running';
  const backExplore = back(t, { pio: 'p', message: '目标要重议', to: 'exploring', now: T0 });
  check('⑨ 回退 exploring ⇒ notify=pm', backExplore.ok === true && backExplore.notify === 'pm', JSON.stringify(backExplore.notify));

  const backCoding = back(t, { pio: 'p', message: '重写编码', to: 'coding', now: T0 });
  check('⑨ 回退 coding ⇒ notify=null', backCoding.ok === true && backCoding.notify === null, JSON.stringify(backCoding.notify));

  const t2 = base();
  t2.status = { exploring: 'completed', coding: 'completed', testing: 'running' };
  const backTesting = back(t2, { pio: 'p', message: '重测', to: 'testing', now: T0 });
  check('⑨ 回退 testing ⇒ notify=null', backTesting.ok === true && backTesting.notify === null, JSON.stringify(backTesting.notify));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;

