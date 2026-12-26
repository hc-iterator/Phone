/**
 * dsh-agent-bus · 自动续派（保活）测试
 * =====================================================================
 * 口径：worker turn/end 且其绑定任务非终止态 → 排期续派（退避/重试/无进展上限）；
 *       worker returnQuestion → awaiting 永久阻塞，收到答复才解除；
 *       终态任务 / 已被别的 worker 绑的卡不续派。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ContinuationScheduler, isTerminalTask, isTaskWorker, taskSignature, resolveContinuationOptions,
} from '../lib/continuation.js';

const T0 = 1_700_000_000_000;
const W = 'session-w';
const PM = 'session-pm';

function task(over = {}) {
  return {
    id: 'task-1', name: 'T1', owner: PM, boundSession: W, roles: { worker: W, manager: PM, tester: null },
    status: { exploring: 'running', coding: 'not_started', testing: 'not_started' },
    round: 1, updatedAt: T0, lifecycle: 'active', paused: false, ...over,
  };
}

function harness(opts = {}) {
  let clock = T0;
  let tasks = { 'task-1': task() };
  let running = false;
  let wakeOk = true;
  const wakes = [];
  const gaveUp = [];
  const state = { workers: {} };
  const s = new ContinuationScheduler({
    now: () => clock,
    readTasks: () => tasks,
    isRunning: () => running,
    wake: async (id, list) => { wakes.push({ id, ids: list.map((t) => t.id) }); return typeof wakeOk === 'function' ? wakeOk(id) : wakeOk; },
    onGiveUp: (id, list, info) => gaveUp.push({ id, attempts: info.attempts }),
    continuation: { settleMs: 5000, pollMs: 1000, backoffMs: [1000, 2000, 4000], maxAttempts: 3, busyRecheckMs: 1000, ...opts },
    state,
  });
  return {
    s, wakes, gaveUp, state,
    setClock: (v) => { clock = v; }, get clock() { return clock; },
    setTasks: (v) => { tasks = v; }, getTasks: () => tasks,
    setRunning: (v) => { running = v; }, setWakeOk: (v) => { wakeOk = v; },
  };
}

test('终态判定：cancelled / closed / paused / 三阶段全 completed', () => {
  assert.equal(isTerminalTask(task()), false);
  assert.equal(isTerminalTask(task({ lifecycle: 'cancelled' })), true);
  assert.equal(isTerminalTask(task({ lifecycle: 'closed' })), true);
  assert.equal(isTerminalTask(task({ paused: true })), true);
  assert.equal(isTerminalTask(task({ status: { exploring: 'completed', coding: 'completed', testing: 'completed' } })), true);
  assert.equal(isTerminalTask(task({ status: { exploring: 'completed', coding: 'running', testing: 'not_started' } })), false);
});

test('归属：只认 boundSession（缺省 roles.worker），不再把所有 members 当 worker', () => {
  assert.equal(isTaskWorker(task(), W), true);
  assert.equal(isTaskWorker(task({ boundSession: 'session-x' }), W), false, 'boundSession 优先，别人的卡不算');
  assert.equal(isTaskWorker(task({ boundSession: null, roles: { worker: W } }), W), true);
  assert.equal(isTaskWorker(task({ boundSession: null, roles: { worker: 'session-x' }, members: [W] }), W), false);
  assert.equal(isTaskWorker(task({ boundSession: null, roles: {} }), W), false);
});

test('turn/end 只排期、到点才唤醒；终态/非本人任务不唤醒', async () => {
  const h = harness();
  const r = h.s.noteTurnEnd(W, T0);
  assert.equal(r.action, 'scheduled');
  assert.equal(r.delayMs, 5000);
  assert.equal(h.s.nextDueAt(), T0 + 5000);
  await h.s.tick(T0 + 4999);
  assert.equal(h.wakes.length, 0, '未到点不唤醒');
  await h.s.tick(T0 + 5000);
  assert.equal(h.wakes.length, 1);
  assert.deepEqual(h.wakes[0], { id: W, ids: ['task-1'] });
  assert.equal(h.state.workers[W].retries, 1);
  assert.equal(h.s.nextDueAt(), null, '成功后等下一次 turn/end，不轮询重发');
  await h.s.tick(T0 + 999999);
  assert.equal(h.wakes.length, 1);

  // 任务变终态 → noteTurnEnd 清掉待办，不唤醒
  const h2 = harness();
  h2.setTasks({ k: task({ status: { exploring: 'completed', coding: 'completed', testing: 'completed' } }) });
  assert.equal(h2.s.noteTurnEnd(W, T0).action, 'idle');
  await h2.s.tick(T0 + 60000);
  assert.equal(h2.wakes.length, 0);

  // 不是 W 的卡 → idle
  const h3 = harness();
  h3.setTasks({ k: task({ boundSession: 'session-other', roles: {} }) });
  assert.equal(h3.s.noteTurnEnd(W, T0).action, 'idle');
});

test('退避 + 连续无进展到上限 → giveUp 一次；有进展则清零', async () => {
  const h = harness();
  h.s.noteTurnEnd(W, T0);              // 首次 5s
  await h.s.tick(T0 + 5000);           // 唤醒第 1 次 → retries=1
  assert.equal(h.wakes.length, 1);
  h.s.noteTurnEnd(W, T0 + 10000);      // 没进展 → 退避 1000
  assert.equal(h.s.nextDueAt(), T0 + 11000);
  await h.s.tick(T0 + 11000);          // 第 2 次 → retries=2
  assert.equal(h.wakes.length, 2);
  h.s.noteTurnEnd(W, T0 + 20000);      // 没进展 → 退避 2000
  assert.equal(h.s.nextDueAt(), T0 + 22000);
  await h.s.tick(T0 + 22000);          // 第 3 次 → retries=3
  assert.equal(h.wakes.length, 3);
  const r = h.s.noteTurnEnd(W, T0 + 30000); // retries>=maxAttempts → giveUp
  assert.equal(r.action, 'gaveup');
  assert.equal(h.gaveUp.length, 1);
  assert.equal(h.gaveUp[0].attempts, 3);
  await h.s.tick(T0 + 999999);
  assert.equal(h.wakes.length, 3, 'giveUp 后不再唤醒');
  assert.equal(h.gaveUp.length, 1, 'giveUp 通知只一次');
  // 任务有进展 → 清零，重新可续派
  h.setTasks({ 'task-1': task({ updatedAt: T0 + 40000, round: 2, status: { exploring: 'completed', coding: 'running', testing: 'not_started' } }) });
  const r2 = h.s.noteTurnEnd(W, T0 + 40000);
  assert.equal(r2.action, 'scheduled');
  assert.equal(r2.delayMs, 5000);
  await h.s.tick(T0 + 45000);
  assert.equal(h.wakes.length, 4);
  assert.equal(h.state.workers[W].retries, 1);
});

test('投递失败：按退避重试，到上限 giveUp', async () => {
  const h = harness({ backoffMs: [1000, 2000], maxAttempts: 3 });
  h.setWakeOk(false);
  h.s.noteTurnEnd(W, T0);
  await h.s.tick(T0 + 5000);            // 失败 1 → due +1000
  assert.equal(h.state.workers[W].retries, 1);
  assert.equal(h.s.nextDueAt(), T0 + 6000);
  await h.s.tick(T0 + 6000);            // 失败 2 → due +2000
  assert.equal(h.state.workers[W].retries, 2);
  assert.equal(h.s.nextDueAt(), T0 + 8000);
  await h.s.tick(T0 + 8000);            // 失败 3 → giveUp
  assert.equal(h.state.workers[W].gaveUp, true);
  assert.equal(h.gaveUp.length, 1);
  assert.equal(h.s.nextDueAt(), null);
  await h.s.tick(T0 + 999999);
  assert.equal(h.wakes.length, 3);
});

test('awaiting：returnQuestion 后永久阻塞（时间过去也不会重派），入站答复才解除', async () => {
  const h = harness();
  h.s.noteTurnEnd(W, T0);
  await h.s.tick(T0 + 5000);
  assert.equal(h.wakes.length, 1);
  assert.equal(h.s.noteAwaiting(W, { to: PM, question: '要 A 还是 B？' }), true);
  assert.equal(h.state.workers[W].awaiting.to, PM);
  assert.equal(h.s.nextDueAt(), null);
  assert.equal(h.s.noteTurnEnd(W, T0 + 10000).action, 'blocked');
  await h.s.tick(T0 + 365 * 24 * 3600 * 1000);
  assert.equal(h.wakes.length, 1, '等 PM 答复没有超时');
  assert.equal(h.gaveUp.length, 0, '等答复不算无进展上限');
  // 答复到达 → 解除；再一轮 turn/end 后恢复排期
  assert.equal(h.s.noteInbound(W), true);
  assert.equal(h.state.workers[W].awaiting, null);
  assert.equal(h.s.noteInbound(W), false);
  assert.equal(h.s.noteTurnEnd(W, T0 + 20000).action, 'scheduled');
  await h.s.tick(T0 + 25000);
  assert.equal(h.wakes.length, 2);
});

test('worker 还在跑时不发；过后空闲才发', async () => {
  const h = harness({ busyRecheckMs: 1000 });
  h.s.noteTurnEnd(W, T0);
  h.setRunning(true);
  await h.s.tick(T0 + 5000);
  assert.equal(h.wakes.length, 0);
  assert.equal(h.s.nextDueAt(), T0 + 6000);
  h.setRunning(false);
  await h.s.tick(T0 + 6000);
  assert.equal(h.wakes.length, 1);
});

test('配置：连续 maxAttempts / 退避可配；state 可序列化恢复', async () => {
  assert.deepEqual(resolveContinuationOptions({}).settleMs, 5000);
  assert.equal(resolveContinuationOptions({ enabled: false }).enabled, false);
  assert.equal(resolveContinuationOptions({ maxAttempts: 0 }).maxAttempts, 1);
  const h = harness();
  h.s.noteAwaiting(W, { to: PM, question: 'q' });
  const saved = JSON.parse(JSON.stringify(h.state));
  const s2 = new ContinuationScheduler({ continuation: { settleMs: 5000 }, readTasks: () => h.getTasks(), state: saved });
  assert.equal(s2.noteTurnEnd(W, T0 + 1000).action, 'blocked', '重启后 awaiting 仍在');
  assert.equal(s2.noteInbound(W), true);
});

// ── 真插件 apply() 简单闭环测试（短定时器）─────────────────────────────
let TMP;
try { TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-cont-')); }
catch { const base = path.join(process.cwd(), '.tmp-test'); fs.mkdirSync(base, { recursive: true }); TMP = fs.mkdtempSync(path.join(base, 'bus-cont-')); }
process.env.TEMP = TMP;
process.env.TMP = TMP;
const HOME = path.join(TMP, 'home');
const TASKS_DIR = path.join(HOME, 'dsh-task-manage');
fs.mkdirSync(TASKS_DIR, { recursive: true });
process.env.DSH_HOME = HOME;
const mod = await import('../index.js');

function makeSession(id, status = 'idle') {
  const listeners = [];
  return {
    id, status, steers: [], steer(msg) { this.steers.push(msg); }, followup(msg) { this.steers.push(msg); },
    session: { on(type, fn) { if (type === 'session/event') listeners.push(fn); return () => {}; } },
    emit(ev) { for (const fn of listeners) fn(ev); },
    texts() { return this.steers.map((m) => m.content[0].text); },
  };
}
function emitTurnEnd(s) { s.emit({ type: 'turn/end', seq: 99, time: Date.now(), data: {} }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('集成：turn/end → 自动续派；无进展到上限通知 PM；returnQuestion 阻塞、PM 答复后恢复', async () => {
  const TASKS = path.join(TASKS_DIR, 'tasks.json');
  const pm = makeSession(PM, 'idle');
  const w = makeSession(W, 'idle');
  const w2 = makeSession('session-w2', 'idle');
  fs.writeFileSync(TASKS, JSON.stringify({ version: 1, tasks: {
    'task-1': task({ id: 'task-1', name: '续派卡', boundSession: W, roles: { worker: W, manager: PM } }),
  } }), 'utf8');
  const tools = new Map();
  const cleanups = [];
  const ctx = {
    tools: { register: (d) => { tools.set(d.name, d); return () => tools.delete(d.name); } },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') cleanups.push(d); return () => {}; },
    on: () => () => {},
    get: (name) => name === 'agents' ? { list: () => [pm, w, w2], get: (id) => [pm, w, w2].find((s) => s.id === id) } : undefined,
  };
  const stateFile = path.join(HOME, 'bus-cont-state.json');
  mod.apply(ctx, { continuation: { settleMs: 30, pollMs: 60, backoffMs: [30], maxAttempts: 2, busyRecheckMs: 20, stateFile, tasksFile: TASKS } });
  try {
    emitTurnEnd(w);
    await sleep(120);
    assert.equal(w.steers.length, 1, '第一轮结束 → 自动续派唤醒一次');
    assert.match(w.texts()[0], /系统·自动续派/);
    // 无进展再结束一轮 → 第 2 次唤醒（retries=2=maxAttempts）
    emitTurnEnd(w);
    await sleep(120);
    assert.equal(w.steers.length, 2);
    // 再没进展 → giveUp，不再 wake，PM 收到一条暂停通知
    emitTurnEnd(w);
    await sleep(120);
    assert.equal(w.steers.length, 2, 'giveUp 后不再唤醒');
    assert.ok(pm.steers.some((m) => /自动续派暂停/.test(m.content[0].text)), 'PM 应收到 giveUp 通知');

    // returnQuestion 阻塞：把 w2 绑到另一张非终止卡
    const data = JSON.parse(fs.readFileSync(TASKS, 'utf8'));
    data.tasks['task-2'] = task({ id: 'task-2', name: '问话卡', boundSession: 'session-w2', roles: { worker: 'session-w2', manager: PM } });
    fs.writeFileSync(TASKS, JSON.stringify(data), 'utf8');
    emitTurnEnd(w2);
    await sleep(80);
    assert.equal(w2.steers.length, 1, 'w2 第一轮结束 → 续派唤醒一次并建立回话链');
    const rq = await tools.get('returnQuestion').execute({ message: '要 A 还是 B？' }, { agent: { id: 'session-w2' } });
    assert.equal(rq.ok, true);
    assert.ok(pm.steers.some((m) => /要 A 还是 B/.test(m.content[0].text)), 'PM 收到问题');
    emitTurnEnd(w2);
    await sleep(200);
    assert.equal(w2.steers.length, 1, '等 PM 答复期间不重派');
    // PM 用同一个接口回复
    const cs = await tools.get('cmd_send').execute({ targets: ['session-w2'], text: '用 A' }, { agent: { id: PM } });
    assert.equal(cs.ok, true);
    assert.equal(w2.steers.length, 2, 'PM 的答复送达 w2');
    emitTurnEnd(w2);
    await sleep(120);
    assert.equal(w2.steers.length, 3, '答复后 w2 新一轮结束 → 恢复续派');
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.ok(saved.workers[W].gaveUp === true);
    assert.equal(saved.workers['session-w2'].awaiting, null, '答复后 awaiting 已清');
  } finally {
    for (const d of cleanups) { try { d(); } catch {} }
  }
});
