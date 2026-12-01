/**
 * dsh-agent-bus · V1.3 自测（自动转发 / 阻断 / 指令发送与回复）
 * ======================================================================
 * 验收要求 8 条：
 *   1. 免工具转发生效（B 被拉起后直接输出，插件把该轮输出转给 A）；
 *   2. 期待回话为 false 时不转发；
 *   3. A 闭合后不转发；
 *   4. 群发只产生 1 次调用；
 *   5. OK 接口不能带文字；
 *   6. 超时分支（3 + 10 秒）；
 *   7. 汇总计数正确；
 *   8. 原有 agent_send / agent_broadcast 不回归。
 *
 * 跑法：node --test v13.test.mjs
 */
import { test as __nodeTest } from 'node:test';
let __pass = 0;
let __total = 0;
const test = (name, fn) => { __total += 1; return __nodeTest(name, async (...a) => { const r = await fn(...a); __pass += 1; return r; }); };
process.on('exit', () => { console.log(`\nRESULT: ${__pass}/${__total} passed`); });
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// 先隔离临时目录再导入：插件在模块加载时就把审计路径定下来了。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-v13-'));
process.env.TEMP = TMP;
process.env.TMP = TMP;
const HOME = path.join(TMP, 'home');
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true });
process.env.DSH_HOME = HOME;
const mod = await import('./index.js');
const {
  AutoRelayChain, emptyTally, renderTally, classifyReply, countReply, waitDecision,
  WAIT_PHASES_MS, WAIT_TOTAL_MS,
} = mod;

const BUS_LOG = path.join(TMP, 'dsh_agent_bus', 'bus.jsonl');
const A = 'session-aaaaaaaa-1111-2222-3333-444444444444';
const B = 'session-bbbbbbbb-1111-2222-3333-444444444444';
const C = 'session-cccccccc-1111-2222-3333-444444444444';

function auditLines() {
  try { return fs.readFileSync(BUS_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
}

/**
 * 会话替身：既当 agents.get 的返回值（有 steer/followup/status），
 * 也当 Session（有 on，能手动喂事件）。
 */
function makeSession(id, status = 'idle') {
  const listeners = [];
  return {
    id,
    status,
    steers: [],
    followups: [],
    steer(msg) { this.steers.push(msg); },
    followup(msg) { this.followups.push(msg); },
    session: {
      // 与真实 Session.on 同形：注册回调，返回一个解绑函数。
      on(type, fn) { if (type === 'session/event') listeners.push(fn); return () => {}; },
    },
    /** 手动投一条会话事件（模拟运行时的 post-commit feed）。 */
    emit(ev) { for (const fn of listeners) fn(ev); },
    texts() { return this.steers.map((m) => m.content[0].text); },
  };
}

function makeCtx(sessions, extra = {}) {
  const tools = new Map();
  const hooks = new Map();
  const ctx = {
    tools: { register: (def) => { tools.set(def.name, def); return () => tools.delete(def.name); } },
    effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d(); }; },
    on: (name, fn) => {
      const list = hooks.get(name) ?? [];
      list.push(fn);
      hooks.set(name, list);
      return () => {};
    },
    get: (name) => {
      if (name === 'agents') {
        return { list: () => sessions, get: (id) => sessions.find((s) => s.id === id) };
      }
      return extra[name];
    },
  };
  mod.apply(ctx);
  /** 模拟运行时广播一次工具结果（插件用它给「指令回复」计数）。 */
  const emitToolResult = (e, result) => {
    for (const fn of hooks.get('tools/result') ?? []) fn(e, result);
  };
  return { tools, ctx, hooks, emitToolResult };
}

const exec = (id) => ({ agent: { id } });

// ── 1. 免工具转发生效 ────────────────────────────────────────────────
test('1 免工具转发：B 直接输出（不调 agent_send）→ 插件把该轮输出转给 A', async () => {
  const a = makeSession(A, 'running');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  const r = await tools.get('cmd_send').execute({ targets: [B], text: '把日志贴一下', await: false }, exec(A));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(b.steers.length, 1, 'B 应收到指令');

  // B 被拉起后直接输出，一个字都没调工具。
  b.emit({
    type: 'assistant/message', seq: 1, time: 1,
    data: { message: { content: [{ type: 'text', text: '日志已贴好，共 30 行' }] } },
  });

  assert.equal(a.steers.length, 1, 'A 应自动收到回话');
  assert.match(a.texts()[0], /【Agent 消息·reply】/);
  assert.match(a.texts()[0], /日志已贴好/);
  const fwd = auditLines().filter((l) => l.ev === 'auto-forward');
  assert.equal(fwd.length, 1);
  assert.equal(fwd[0].ok, true);
  assert.equal(fwd[0].from, B);
  assert.equal(fwd[0].to, A);
});

test('1b 同一条输出只转一次：链转发后就收尾，B 再输出不重复转发', async () => {
  const a = makeSession(A, 'running');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '干活', await: false }, exec(A));
  b.emit({ type: 'assistant/message', seq: 1, time: 1, data: { message: { content: [{ type: 'text', text: '第一次' }] } } });
  b.emit({ type: 'assistant/message', seq: 2, time: 2, data: { message: { content: [{ type: 'text', text: '第二次' }] } } });
  assert.equal(a.steers.length, 1, '只应转发一次');
});

// ── 2. 期待回话为 false 时不转发 ──────────────────────────────────────
test('2 期待回话为 false → B 的输出不转发给 A', async () => {
  const a = makeSession(A, 'running');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  const before = auditLines().filter((l) => l.ev === 'auto-forward').length;
  await tools.get('cmd_send').execute({ targets: [B], text: '知会一声', expectsReply: false, await: false }, exec(A));
  assert.equal(b.steers.length, 1);
  b.emit({ type: 'assistant/message', seq: 1, time: 1, data: { message: { content: [{ type: 'text', text: '收到' }] } } });
  assert.equal(a.steers.length, 0, 'A 不应收到任何东西');
  // 审计文件跨用例累积，只看本次新增的行。
  const fwd = auditLines().filter((l) => l.ev === 'auto-forward').slice(before);
  assert.equal(fwd.length, 0, '不应新增任何 auto-forward 记录');
});

test('2b 纯逻辑：expectsReply=false 的链必然判为不转发', () => {
  const chain = new AutoRelayChain({ now: () => 1 });
  const token = chain.open({ from: A, to: B, expectsReply: false, waiting: true });
  chain.markPushed(token);
  const d = chain.decideAutoForward({ from: B, text: 'hi', senderOpen: true, senderWaiting: true });
  assert.equal(d.action, 'suppress');
  assert.equal(d.reason, 'expects-reply-false');
});

// ── 3. A 闭合后不转发 ────────────────────────────────────────────────
test('3 A 闭合（回合已结束）后 → 插件不得把 B 的输出再转给 A', async () => {
  const a = makeSession(A, 'idle'); // A 已经没有回合在跑
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '算一下', await: false }, exec(A));
  b.emit({ type: 'assistant/message', seq: 1, time: 1, data: { message: { content: [{ type: 'text', text: '算完了' }] } } });
  assert.equal(a.steers.length, 0, 'A 闭合后不应再被转发');
});

test('3b 纯逻辑：senderOpen=false / senderWaiting=false 都阻断', () => {
  const mk = (opts) => {
    const chain = new AutoRelayChain({ now: () => 1 });
    const token = chain.open({ from: A, to: B, expectsReply: true, waiting: true });
    chain.markPushed(token);
    return chain.decideAutoForward({ from: B, text: 'hi', ...opts });
  };
  assert.equal(mk({ senderOpen: true, senderWaiting: true }).action, 'forward');
  assert.equal(mk({ senderOpen: false, senderWaiting: true }).reason, 'sender-closed');
  assert.equal(mk({ senderOpen: true, senderWaiting: false }).reason, 'sender-closed');
});

test('3c B 自己调了 agent_send / 指令回复 → 不重复转发（避免多绕一圈）', () => {
  const chain = new AutoRelayChain({ now: () => 1 });
  const token = chain.open({ from: A, to: B, expectsReply: true, waiting: true });
  chain.markPushed(token);
  const d = chain.decideAutoForward({ from: B, text: 'hi', usedExplicitTool: true, senderOpen: true, senderWaiting: true });
  assert.equal(d.reason, 'explicit-tool-used');
});

// ── 4. 群发只产生 1 次调用 ────────────────────────────────────────────
test('4 群发：一次「指令发送」把指令发给 3 个人，只算 1 次工具调用', async () => {
  const s1 = makeSession(A, 'running');
  const s2 = makeSession(B, 'running');
  const s3 = makeSession(C, 'running');
  const { tools } = makeCtx([s1, s2, s3]);
  let calls = 0;
  const def = tools.get('cmd_send');
  const original = def.execute;
  def.execute = async (args, e) => { calls += 1; return original(args, e); };

  const r = await def.execute({ targets: [A, B, C], text: '各自报一下进度', await: false }, exec('session-sender-group'));
  assert.equal(calls, 1, '群发必须只产生 1 次调用');
  assert.equal(r.ok, true);
  assert.equal(s1.steers.length, 1);
  assert.equal(s2.steers.length, 1);
  assert.equal(s3.steers.length, 1);
  // 审计里 3 条 command，同一个 id：一次调用、多个目标
  const cmds = auditLines().filter((l) => l.ev === 'command' && l.id === r.id);
  assert.equal(cmds.length, 3);
  assert.equal(new Set(cmds.map((l) => l.id)).size, 1);
});

// ── 5. OK 接口不能带文字 ──────────────────────────────────────────────
test('5 OK 接口带文字 → 拒绝；via=chain 才允许带文字', async () => {
  const a = makeSession(A, 'running');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  const reply = tools.get('cmd_reply');

  const bad = await reply.execute({ to: A, via: 'ok', text: '顺便说一句' }, exec(B));
  assert.equal(bad.ok, false, 'OK 接口不能带文字');
  assert.match(bad.text, /OK 接口不能带文字/);
  assert.equal(a.steers.length, 0);

  const ok = await reply.execute({ to: A, via: 'ok' }, exec(B));
  assert.equal(ok.ok, true);
  assert.equal(a.steers.length, 1);
  assert.match(a.texts()[0], /【指令回复·通过】/);
  assert.doesNotMatch(a.texts()[0], /顺便/);

  const chained = await reply.execute({ to: A, via: 'chain', text: '附上结果' }, exec(B));
  assert.equal(chained.ok, true);
  assert.match(a.texts()[1], /【指令回复·有链】/);
  assert.match(a.texts()[1], /附上结果/);
});

test('5b 纯逻辑：classifyReply 三分类互斥', () => {
  assert.equal(classifyReply({ via: 'ok' }), 'ok');
  assert.equal(classifyReply({ via: 'chain' }), 'chained');
  assert.equal(classifyReply({ via: 'chain', text: '有话说' }), 'chainedWithText');
  assert.equal(classifyReply({ via: 'ok', text: '  ' }), 'ok');
});

// ── 6. 超时分支 ───────────────────────────────────────────────────────
test('6 超时分支：3 秒先等、未完成续 10 秒，13 秒判超时', () => {
  assert.equal(WAIT_PHASES_MS[0], 3000);
  assert.equal(WAIT_PHASES_MS[1], 10000);
  assert.equal(WAIT_TOTAL_MS, 13000);
  assert.deepEqual(waitDecision(0), { done: false, timeout: false, wait: 3000, phase: 1 });
  assert.deepEqual(waitDecision(2999), { done: false, timeout: false, wait: 1, phase: 1 });
  assert.deepEqual(waitDecision(3000), { done: false, timeout: false, wait: 10000, phase: 2 });
  assert.deepEqual(waitDecision(12999), { done: false, timeout: false, wait: 1, phase: 2 });
  assert.deepEqual(waitDecision(13000), { done: true, timeout: true, wait: 0, phase: 2 });
});

test('6b 超时分支：没人回话时「指令发送」到点返回超时汇总，而不是报错', async () => {
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([b]);
  const r = await tools.get('cmd_send').execute({ targets: [B], text: '等你回话' }, exec(A));
  assert.equal(r.ok, true);
  assert.match(r.text, /等待超时（3\+10 秒）/);
  assert.match(r.text, /0 个通过 \/ 0 个有链 \/ 0 个有链文字/);
});

// ── 7. 汇总计数正确 ───────────────────────────────────────────────────
test('7 汇总计数：2 个 OK + 1 个有链 + 1 个有链文字', () => {
  const tally = emptyTally();
  countReply(tally, { via: 'ok' });
  countReply(tally, { via: 'ok' });
  countReply(tally, { via: 'chain' });
  countReply(tally, { via: 'chain', text: '带话' });
  assert.equal(renderTally(tally), '2 个通过 / 1 个有链 / 1 个有链文字');
});

test('7b 汇总计数：「指令回复」真的回话后，发送者的汇总被累加', async () => {
  const b = makeSession(B, 'running');
  const { tools, emitToolResult } = makeCtx([b]);
  const reply = tools.get('cmd_reply');
  const pending = tools.get('cmd_send').execute({ targets: [B], text: '报个数' }, exec(A));
  await new Promise((r) => setTimeout(r, 5));
  const args = { to: A, via: 'chain', text: '3' };
  await reply.execute(args, exec(B));
  // 运行时广播工具结果；插件据此给等待者计数。
  emitToolResult({ name: 'cmd_reply', args, agent: { id: B } }, { isError: false });
  const r = await pending;
  /*
   * 用户定的三种回话互斥：通过（OK 接口）/ 有链（反向投递、无文字）/ 有链文字（反向投递、带文字）。
   * 这里 B 用 via="chain" 带「3」回话，所以只该计「有链文字 = 1」，另两格为 0。
   */
  assert.match(r.text, /0 个通过 \/ 0 个有链 \/ 1 个有链文字/);
  assert.equal(r.tally.ok, 0);
  assert.equal(r.tally.chained, 0);
  assert.equal(r.tally.chainedWithText, 1);
});

// ── 8. 原有接口不回归 ─────────────────────────────────────────────────
test('8 不回归：agent_send 仍然投递 Agent 消息（role=user、source=agent-message）', async () => {
  const a = makeSession(A);
  const b = makeSession(B);
  const { tools } = makeCtx([a, b]);
  const r = await tools.get('agent_send').execute({ to: B, kind: 'notice', body: '你好' }, exec(A));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(b.steers.length, 1);
  const msg = b.steers[0];
  assert.equal(msg.role, 'user');
  assert.equal(msg.source.kind, 'agent-message');
  assert.equal(msg.source.form, 'relay');
  assert.match(msg.content[0].text, /【Agent 消息·notice】/);
});

test('8b 不回归：agent_broadcast 仍然逐目标投递并回统计', async () => {
  const s1 = makeSession(A);
  const s2 = makeSession(B);
  const { tools } = makeCtx([s1, s2]);
  const r = await tools.get('agent_broadcast').execute({ targets: [A, B], text: '群发一下' }, exec('session-sender-x'));
  assert.equal(r.succeeded, 2, JSON.stringify(r));
  assert.equal(s1.steers.length, 1);
  assert.equal(s2.steers.length, 1);
  assert.match(s1.steers[0].source.kind, /agent-message/);
});

test('8c 不回归：agent_broadcast 的限流与密钥扫描仍然生效', async () => {
  const s1 = makeSession(A);
  const { tools } = makeCtx([s1]);
  const def = tools.get('agent_broadcast');
  const first = await def.execute({ targets: [A], text: '第一次' }, exec('sender-rate-1'));
  assert.equal(first.succeeded, 1);
  const second = await def.execute({ targets: [A], text: '第二次' }, exec('sender-rate-1'));
  assert.equal(second.ok, false);
  assert.match(second.text, /群发过于频繁/);
  const secret = await def.execute({ targets: [A], text: 'key sk-abcdefghijklmnopqrstuvwx' }, exec('sender-rate-2'));
  assert.equal(secret.ok, false);
  assert.match(secret.text, /疑似含密钥/);
});
