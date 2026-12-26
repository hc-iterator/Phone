/**
 * dsh-task-manage 自测（不需要 DSH；纯逻辑 + 临时目录落盘）
 * 覆盖：
 *   ① 字段校验：名称超长拒 / goal 过短拒 / steps 超长拒
 *   ② exploring 未完成时 coding 不能置已完成
 *   ③ coding 完成 → 唤醒 Tester（事件）
 *   ④ exploring 回退 → coding/testing 级联未开始
 *   ⑤ coding 回退 → testing 未开始 + Tester 暂停
 *   ⑥ testing 完成 → 通知 Manager
 *   ⑦ 非成员改状态被拒
 *   ⑧ 熔断字段不外显（任何视图都没有 fuse）
 *   ⑨ Tester 看不到 urgency、看不到 steps
 *   ⑩ 留言长度上限
 *   ⑪ 工具层：建任务 / 改状态 / 落盘再读
 *   ⑫ 工具名符合 ^[a-zA-Z0-9_-]+$
 *
 * 跑法：node test/task-manage.test.mjs；退出码 0 = 全过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 先把 DSH_HOME 指到临时目录，再 import 插件（模块加载时才读 DSH_HOME）
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'task-manage-test-'));
process.env.DSH_HOME = HOME;

// 归属模型：建卡要管理员 ⇒ 测试里把这几个假会话登记成管理员
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
fs.writeFileSync(
  path.join(HOME, 'pm', 'state.json'),
  JSON.stringify({ admins: ['session-mgr', 'session-mgr2', 'session-mgr9', 'session-aaaa'].map((sessionId) => ({ sessionId })) }),
  'utf8',
);
const lib = await import('../lib/task.js');
const plugin = await import('../index.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${label}`); }
  else { fail++; console.log(`  FAIL ${label} ${extra}`); }
};

const GOAL = '把任务卡的九个字段全部落进插件，并用状态机约束谁能推进、谁不能乱改；验证通过后再交给测试者逐条复核，最后交管理员验收签字。'; // 必须 ≥50 字
const base = {
  name: '任务卡第一版',
  goal: GOAL,
  steps: ['读手稿', '写纯逻辑', '写工具层'],
  checks: ['字段校验', '状态机'],
  urgency: '一般',
  fuse: { time: 3600, money: 5, token: 100000 },
  members: ['session-aaaa'],
};

// ① 字段校验
{
  const longName = lib.validateCreate({ ...base, name: '这是一个超过二十个字的任务名称用来测试拒绝' });
  check('名称超 20 字被拒', longName.ok === false && longName.code === 'name_length', JSON.stringify(longName));
  const shortGoal = lib.validateCreate({ ...base, goal: '太短' });
  check('goal 过短被拒', shortGoal.ok === false && shortGoal.code === 'goal_length', JSON.stringify(shortGoal));
  const longStep = lib.validateCreate({ ...base, steps: ['x'.repeat(201)] });
  check('steps 单项超 200 字被拒', longStep.ok === false && longStep.code === 'steps_too_long', JSON.stringify(longStep));
  const okCreate = lib.validateCreate(base);
  check('合法入参通过', okCreate.ok === true, JSON.stringify(okCreate));
}

// 造一张任务卡
const mkTask = () => ({
  id: 'task-0001',
  name: base.name, goal: base.goal, steps: [...base.steps], checks: [...base.checks],
  urgency: base.urgency, fuse: { ...base.fuse },
  status: { exploring: 'not_started', coding: 'not_started', testing: 'not_started' },
  board: [], userTokens: [],
  roles: { manager: 'session-mgr', worker: 'session-wrk', tester: 'session-tst' },
  members: ['session-guest'],
  createdAt: 't', updatedAt: 't',
});

// ② exploring 未完成 → coding 不能完成
{
  const t = mkTask();
  t.status.exploring = 'completed'; // 先让探索完成，再把编码跑到 running，才测到目标约束
  t.status.coding = 'running';
  t.status.exploring = 'running';   // 关键：探索退回运行中
  const r = lib.transition(t, { stage: 'coding', action: 'complete' }, 'worker');
  check('exploring 未完成时 coding 不能完成', r.ok === false && r.code === 'exploring_incomplete', JSON.stringify(r));
}

// ③ coding 完成 → 唤醒 Tester
{
  const t = mkTask();
  t.status.exploring = 'completed';
  t.status.coding = 'running';
  const r = lib.transition(t, { stage: 'coding', action: 'complete' }, 'worker');
  check('coding 完成放行', r.ok === true && r.status.coding === 'completed', JSON.stringify(r));
  check('coding 完成发出 tester_wake', r.events.some((e) => e.kind === 'tester_wake'), JSON.stringify(r.events));
}

// ④ exploring 回退 → coding/testing 级联
{
  const t = mkTask();
  t.status = { exploring: 'completed', coding: 'completed', testing: 'running' };
  const r = lib.transition(t, { stage: 'exploring', action: 'rollback' }, 'worker');
  check('exploring 可回退', r.ok === true, JSON.stringify(r));
  check('回退后 coding/testing 都变未开始',
    r.status.coding === 'not_started' && r.status.testing === 'not_started', JSON.stringify(r.status));
  check('级联事件有两条', r.events.filter((e) => e.kind === 'cascade').length === 2, JSON.stringify(r.events));
}

// ⑤ coding 回退 → testing 未开始 + 通知 Tester 暂停
{
  const t = mkTask();
  t.status = { exploring: 'completed', coding: 'running', testing: 'running' };
  const r = lib.transition(t, { stage: 'coding', action: 'rollback' }, 'worker');
  check('coding 可回退', r.ok === true, JSON.stringify(r));
  check('testing 被置未开始', r.status.testing === 'not_started', JSON.stringify(r.status));
  check('发出 tester_pause', r.events.some((e) => e.kind === 'tester_pause'), JSON.stringify(r.events));
}

// ⑥ testing 完成 → 通知 Manager
{
  const t = mkTask();
  t.status = { exploring: 'completed', coding: 'completed', testing: 'running' };
  const r = lib.transition(t, { stage: 'testing', action: 'complete' }, 'tester');
  check('Tester 可完成 testing', r.ok === true && r.status.testing === 'completed', JSON.stringify(r));
  check('testing 完成发出 manager_notify', r.events.some((e) => e.kind === 'manager_notify'), JSON.stringify(r.events));
}

// ⑦ 非成员被拒
{
  const t = mkTask();
  const r = lib.transition(t, { stage: 'exploring', action: 'start' }, lib.roleOf(t, 'session-outside'));
  check('外人角色算 outsider', lib.roleOf(t, 'session-outside') === 'outsider');
  check('非成员改状态被拒', r.ok === false && r.code === 'not_member', JSON.stringify(r));
}

// ⑧⑨ 视图裁剪
{
  const t = mkTask();
  const mgr = lib.view(t, 'manager');
  const tst = lib.view(t, 'tester');
  check('任何视图都没有 fuse', !('fuse' in mgr) && !('fuse' in tst), Object.keys(mgr).join(','));
  check('Manager 看得到 urgency', mgr.urgency === '一般');
  check('Tester 看不到 urgency', !('urgency' in tst));
  check('Tester 看不到 steps', !('steps' in tst));
  check('Worker 看得到 steps', 'steps' in lib.view(t, 'worker'));
}

// ⑩ 留言上限（工具层）
{
  const tool = plugin._internals.TOOLS.find((x) => x.name === 'task_board');
  const exec = { agent: { id: 'session-mgr9' } };   // 建卡者必须是管理员（归属模型）
  const created = await plugin._internals.TOOLS.find((x) => x.name === 'task_create')
    .execute({ name: '留言测试', goal: GOAL, members: ['session-wrk'] }, exec);
  const tooLong = await tool.execute({ id: created.id, text: 'x'.repeat(101) }, { agent: { id: 'session-wrk' } });
  check('留言超 100 字被拒', tooLong.ok === false, JSON.stringify(tooLong));
  const okMsg = await tool.execute({ id: created.id, text: '先看 checks 第 2 条' }, { agent: { id: 'session-wrk' } });
  check('留言成功', okMsg.ok === true && okMsg.count === 1, JSON.stringify(okMsg));
}

// ⑪ 工具层整链：建卡 → 推进 → 落盘再读
{
  const exec = { agent: { id: 'session-mgr2' } };
  const create = plugin._internals.TOOLS.find((x) => x.name === 'task_create');
  const status = plugin._internals.TOOLS.find((x) => x.name === 'task_status');
  const made = await create.execute({ name: '整链测试', goal: GOAL, checks: ['一条'], members: ['session-wrk2'] }, exec);
  check('工具建卡成功', made.ok === true && typeof made.id === 'string', JSON.stringify(made).slice(0, 120));
  const started = await status.execute({ id: made.id, stage: 'exploring', action: 'start' }, exec);
  check('工具推进 exploring=start', started.ok === true && started.status.exploring === 'running', JSON.stringify(started).slice(0, 160));
  const reload = await plugin._internals.load();
  check('状态已落盘（重新 load 能读到）', Boolean(reload.tasks[made.id]) && reload.tasks[made.id].status.exploring === 'running');
  const outsider = await status.execute({ id: made.id, stage: 'exploring', action: 'complete' }, { agent: { id: 'session-nobody' } });
  check('工具层拒绝非成员', outsider.ok === false, JSON.stringify(outsider));
}

// ⑫ 工具名合规
{
  const bad = plugin._internals.TOOLS.filter((t) => !/^[a-zA-Z0-9_-]+$/.test(t.name)).map((t) => t.name);
  check('工具名全为 ASCII 合法字符', bad.length === 0, bad.join(','));
  check('工具数 = 5', plugin._internals.TOOLS.length === 5);
}

// ── 改进 1–4（真实使用者体感反馈）─────────────────────────────────────────
{
  const T = (n) => plugin._internals.TOOLS.find((x) => x.name === n);
  const mgr = { agent: { id: 'session-mgr9' } };

  // 改进 1：task_create 回执带字段完整性摘要，fuse 只给"设没设"
  const made = await T('task_create').execute(
    { name: '回执测试', goal: GOAL, steps: ['a', 'b', 'c'], checks: ['x', 'y'], urgency: '紧急', fuse: { time: 3600, token: 100000 }, members: ['session-w9'] },
    mgr,
  );
  check('改进1 回执带 summary', made.ok === true && Boolean(made.summary), JSON.stringify(made).slice(0, 120));
  check('改进1 summary 记了目标字数', made.summary.goal_chars === lib.charLen(GOAL), String(made.summary.goal_chars));
  check('改进1 summary 记了步骤/检查条数', made.summary.steps === 3 && made.summary.checks === 2);
  check('改进1 summary 记了紧迫与成员数', made.summary.urgency === '紧急' && made.summary.members === 2);
  check('改进1 fuse 只回 fuse_set', made.summary.fuse_set === true && Array.isArray(made.summary.fuse_dims));
  check('改进1 fuse 数值绝不出现', !JSON.stringify(made).includes('3600') && !JSON.stringify(made).includes('100000'));

  // 改进 2：task_status 返回 from→to、时间、操作者、允许的下一步
  const st = await T('task_status').execute({ id: made.id, stage: 'exploring', action: 'start' }, mgr);
  check('改进2 有 from/to', st.ok === true && st.from.phase === 'not_started' && st.to.phase === 'running', JSON.stringify(st).slice(0, 160));
  check('改进2 有 ISO 时间戳', typeof st.at === 'string' && st.at.includes('T'));
  check('改进2 记了操作者与角色', st.by === 'session-mgr9' && st.role === 'manager');
  check('改进2 返回允许的下一步', Array.isArray(st.allowed) && st.allowed.includes('exploring:complete'), JSON.stringify(st.allowed));

  // 改进 2 续：失败时也告诉你能做什么（Worker 视角，exploring 未完成时 coding:complete 不该出现）
  const made2 = await T('task_create').execute({ name: '受限测试', goal: GOAL, members: ['session-wrk9'] }, mgr);
  const wrk = { agent: { id: 'session-wrk9' } };
  await T('task_status').execute({ id: made2.id, stage: 'exploring', action: 'start' }, wrk);
  const blocked = await T('task_status').execute({ id: made2.id, stage: 'coding', action: 'complete' }, wrk);
  check('改进2 被拒时也返回 allowed', blocked.ok === false && Array.isArray(blocked.allowed), JSON.stringify(blocked).slice(0, 160));
  check('改进2 被拒时 allowed 里没有 coding:complete', !blocked.allowed.includes('coding:complete'), JSON.stringify(blocked.allowed));
  check('改进2 worker 的 allowed 含 coding:start', blocked.allowed.includes('coding:start'), JSON.stringify(blocked.allowed));

  // 改进 3：task_list 能区分卡 + status 过滤
  const listed = await T('task_list').execute({}, mgr);
  check('改进3 每行有目标截断预览', listed.tasks.every((r) => typeof r.row.goal_preview === 'string' && r.row.goal_preview.length <= 31), JSON.stringify(listed.tasks.map((r) => r.row.goal_preview)));
  check('改进3 每行有 urgency/fuse_set/updated_at', listed.tasks.every((r) => 'urgency' in r.row && 'fuse_set' in r.row && typeof r.row.updated_at === 'string'));
  const filteredRunning = await T('task_list').execute({ status: 'running' }, mgr);
  check('改进3 status=running 能过滤', filteredRunning.tasks.length >= 1 && filteredRunning.tasks.every((r) => Object.values(r.row.status).includes('running')), JSON.stringify(filteredRunning.tasks.map((r) => r.row.status)));
  const filteredStage = await T('task_list').execute({ status: 'exploring:not_started' }, mgr);
  check('改进3 stage:phase 精确过滤可用', filteredStage.tasks.every((r) => r.row.status.exploring === 'not_started'), JSON.stringify(filteredStage.tasks.map((r) => r.row.status)));

  // 改进 4：fuse 可观测（视图里 fuse_set/fuse_dims，数值仍隐藏）
  const reload = await plugin._internals.load();
  const t9 = reload.tasks[made.id];
  const v = lib.view(t9, 'manager');
  check('改进4 视图有 fuse_set', v.fuse_set === true);
  check('改进4 视图 fuse_dims 列出已设维度', Array.isArray(v.fuse_dims) && v.fuse_dims.includes('time') && !v.fuse_dims.includes('money'), JSON.stringify(v.fuse_dims));
  check('改进4 视图仍不含 fuse 数值', !('fuse' in v) && !JSON.stringify(v).includes('3600'));
  const noFuse = await T('task_create').execute({ name: '无熔断', goal: GOAL }, mgr);
  const nf = (await plugin._internals.load()).tasks[noFuse.id];
  check('改进4 未设熔断时 fuse_set=false 且 dims 为空', lib.fuseMeta(nf).fuse_set === false && lib.fuseMeta(nf).fuse_dims.length === 0);
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
process.exitCode = fail === 0 ? 0 : 1;



