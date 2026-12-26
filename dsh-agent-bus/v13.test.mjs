/**
 * dsh-agent-bus · 2026-12-19 自测（问话/派活合并、发完即回、回话触发异步通知）
 * ======================================================================
 * 验收：
 *   1. cmd_send 只有一个接口：发完立即返回，不等回话，没有后台定时器；
 *   2. 回话三种形态都立即通知发起者：returnOK / returnQuestion(message) / 啥都没调直接输出；
 *   3. 直接输出算回话，且发起者即使 idle 也照样能收到（异步消息）；
 *   4. 回话一次即收尾，不重复通知；
 *   5. 原有 cmd_reply / agent_send / agent_broadcast 不回归。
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
// 某些受限运行环境里 os.tmpdir() 不可写/不可用（返回含 undefined 的假路径）：退回进程 cwd 下的 .tmp-test。
function makeTmpDir(prefix) {
  try { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
  catch { const base = path.join(process.cwd(), '.tmp-test'); fs.mkdirSync(base, { recursive: true }); return fs.mkdtempSync(path.join(base, prefix)); }
}
const TMP = makeTmpDir('bus-v13-');
process.env.TEMP = TMP;
process.env.TMP = TMP;
const HOME = path.join(TMP, 'home');
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true });
process.env.DSH_HOME = HOME;
const mod = await import('./index.js');
const { AutoRelayChain } = mod;
const SOURCE = fs.readFileSync(new URL('./index.js', import.meta.url), 'utf8');

const BUS_LOG = path.join(TMP, 'dsh_agent_bus', 'bus.jsonl');
const A = 'session-aaaaaaaa-1111-2222-3333-444444444444';
const B = 'session-bbbbbbbb-1111-2222-3333-444444444444';
const C = 'session-cccccccc-1111-2222-3333-444444444444';
const D = 'session-dddddddd-1111-2222-3333-444444444444';

function auditLines() {
  try { return fs.readFileSync(BUS_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
}

/** 会话替身：既当 agents.get 的返回值（有 steer/followup/status），也当 Session（能手动喂事件）。 */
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
      on(type, fn) { if (type === 'session/event') listeners.push(fn); return () => {}; },
    },
    emit(ev) { for (const fn of listeners) fn(ev); },
    texts() { return this.steers.map((m) => m.content[0].text); },
  };
}

function makeCtx(sessions, extra = {}) {
  const tools = new Map();
  const ctx = {
    tools: { register: (def) => { tools.set(def.name, def); return () => tools.delete(def.name); } },
    effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d(); }; },
    on: () => () => {},
    get: (name) => {
      if (name === 'agents') return { list: () => sessions, get: (id) => sessions.find((s) => s.id === id) };
      return extra[name];
    },
  };
  mod.apply(ctx);
  return { tools, ctx };
}

const exec = (id) => ({ agent: { id } });
const emitText = (s, text, seq = 1) => s.emit({
  type: 'assistant/message', seq, time: seq,
  data: { message: { content: [{ type: 'text', text }] } },
});

// ── 1. 发完立即返回，没有任何后台等待 ─────────────────────────────────
test('1 cmd_send 发完立即返回：无人回话也不阻塞，等待机制已删除', async () => {
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([b]);
  const t0 = Date.now();
  const r = await Promise.race([
    tools.get('cmd_send').execute({ targets: [B], text: '问一句：进度？' }, exec(A)),
    new Promise((res) => setTimeout(() => res({ timeout: true }), 500).unref?.()),
  ]);
  assert.equal(r.timeout, undefined, 'cmd_send 不应阻塞等待回话');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(Date.now() - t0 < 500);
  assert.equal(b.steers.length, 1, '指令应立刻送达');
  assert.equal(mod.WAIT_PHASES_MS, undefined, 'WAIT_PHASES_MS 应已删除');
  assert.equal(mod.WAIT_TOTAL_MS, undefined, 'WAIT_TOTAL_MS 应已删除');
  assert.equal(mod.waitDecision, undefined, 'waitDecision 应已删除');
  assert.equal(mod.emptyTally, undefined, '旧的三类计数应已删除');
  assert.doesNotMatch(SOURCE, /WAIT_PHASES_MS|awaitReplies|waitDecision/, '旧的定时等回话机制应已删除（续派器是另一套）');
});

test('1b 一个接口：cmd_send 不再有 await / expectsReply 开关；新增 returnOK / returnQuestion', () => {
  const { tools } = makeCtx([]);
  const props = tools.get('cmd_send').parameters.properties;
  assert.equal(props.await, undefined);
  assert.equal(props.expectsReply, undefined);
  assert.deepEqual(Object.keys(props).sort(), ['targets', 'text']);
  assert.ok(tools.get('returnOK'));
  assert.ok(tools.get('returnQuestion'));
  assert.equal(tools.get('cmd_ask'), undefined, '不应再有单独的“问话”接口');
});

// ── 2. 啥都没调、直接输出 → 立刻通知发起者 ─────────────────────────────
test('2 直接输出算回话：worker 不调工具只输出文字 → 立即通知发起者', async () => {
  const a = makeSession(A, 'running');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  const r = await tools.get('cmd_send').execute({ targets: [B], text: '把日志贴一下' }, exec(A));
  assert.equal(r.ok, true);
  assert.equal(b.steers.length, 1);

  emitText(b, '日志已贴好，共 30 行');
  assert.equal(a.steers.length, 1, 'A 应立刻收到回话');
  assert.match(a.texts()[0], /【Agent 消息·reply】/);
  assert.match(a.texts()[0], /日志已贴好/);
});

test('2b 发起者已 idle（不等在工具里）也照样收到异步回话', async () => {
  const a = makeSession(A, 'idle');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '算一下' }, exec(A));
  emitText(b, '算完了');
  assert.equal(a.steers.length, 1, '回话通知不依赖发起者仍在运行/阻塞');
  assert.match(a.texts()[0], /算完了/);
});

test('2c 一条输出只通知一次：链转发后收尾，B 再输出不重复通知', async () => {
  const a = makeSession(A, 'running');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '干活' }, exec(A));
  emitText(b, '第一次', 1);
  emitText(b, '第二次', 2);
  assert.equal(a.steers.length, 1, '只应通知一次');
});

// ── 3. worker 调 returnOK → 立刻通知发起者 ───────────────────────────
test('3 returnOK：零参数回 OK → 发起者立刻收到；之后直接输出不重复', async () => {
  const a = makeSession(A, 'idle');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '把门关上' }, exec(A));
  const rr = await tools.get('returnOK').execute({}, exec(B));
  assert.equal(rr.ok, true, JSON.stringify(rr));
  assert.equal(rr.notified, true);
  assert.equal(a.steers.length, 1, 'returnOK 应立即产生一条异步通知');
  assert.match(a.texts()[0], /回话·OK/);
  emitText(b, '补充一句');
  assert.equal(a.steers.length, 1, 'returnOK 已收尾，后续输出不应重复通知');
});

test('3b returnOK：没有待回话的指令时是无害空操作（不打扰别人）', async () => {
  const a = makeSession(A, 'idle');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  const rr = await tools.get('returnOK').execute({}, exec(B));
  assert.equal(rr.ok, true);
  assert.equal(rr.notified, false);
  assert.equal(a.steers.length, 0);
});

// ── 4. worker 调 returnQuestion(message) → 立刻通知发起者 ────────────
test('4 returnQuestion：带回消息 → 发起者立刻收到这条消息', async () => {
  const a = makeSession(A, 'idle');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '选个版本' }, exec(A));
  const rr = await tools.get('returnQuestion').execute({ message: '要 A 还是 B？' }, exec(B));
  assert.equal(rr.ok, true, JSON.stringify(rr));
  assert.equal(rr.notified, true);
  assert.equal(a.steers.length, 1);
  assert.match(a.texts()[0], /回话·question/);
  assert.match(a.texts()[0], /要 A 还是 B？/);
});

test('4b returnQuestion 接受 text 别名；再次问话会重新开链', async () => {
  const a = makeSession(A, 'idle');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '第一问' }, exec(A));
  await tools.get('returnQuestion').execute({ text: '第一个问题' }, exec(B));
  await tools.get('cmd_send').execute({ targets: [B], text: '第二问' }, exec(A));
  await tools.get('returnQuestion').execute({ message: '第二个问题' }, exec(B));
  assert.equal(a.steers.length, 2);
  assert.match(a.texts()[1], /第二个问题/);
});

test('4c returnQuestion 校验：空消息 / 含密钥被拒，不通知；之后合法消息仍可回', async () => {
  const a = makeSession(A, 'idle');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  await tools.get('cmd_send').execute({ targets: [B], text: '问一下' }, exec(A));
  const empty = await tools.get('returnQuestion').execute({ message: '   ' }, exec(B));
  assert.equal(empty.ok, false);
  const secret = await tools.get('returnQuestion').execute({ message: 'key sk-abcdefghijklmnopqrstuvwx' }, exec(B));
  assert.equal(secret.ok, false);
  assert.match(secret.text, /疑似含密钥/);
  assert.equal(a.steers.length, 0);
  const good = await tools.get('returnQuestion').execute({ message: '正常问题' }, exec(B));
  assert.equal(good.ok, true);
  assert.equal(a.steers.length, 1);
});

// ── 5. 群发仍只算 1 次调用，发完立即返回 ───────────────────────────────
test('5 群发：一次 cmd_send 发给 3 人只算 1 次调用，全部立即返回', async () => {
  const E = 'session-eeeeeeee-1111-2222-3333-444444444444';
  const e = makeSession(E, 'running');
  const s1 = makeSession(A, 'running');
  const s2 = makeSession(B, 'running');
  const s3 = makeSession(C, 'running');
  const { tools } = makeCtx([e, s1, s2, s3]);
  const def = tools.get('cmd_send');
  let calls = 0;
  const original = def.execute;
  def.execute = async (args, e) => { calls += 1; return original(args, e); };
  const r = await def.execute({ targets: [A, B, C], text: '各自报一下进度' }, exec(E));
  assert.equal(calls, 1, '群发必须只产生 1 次调用');
  assert.equal(r.ok, true);
  assert.equal(r.delivery.length, 3);
  assert.equal(s1.steers.length + s2.steers.length + s3.steers.length, 3);
  const cmds = auditLines().filter((l) => l.ev === 'command' && l.id === r.id);
  assert.equal(cmds.length, 3);
  assert.equal(new Set(cmds.map((l) => l.id)).size, 1);
  // 群里谁回话，发起者都能收到
  await tools.get('returnOK').execute({}, exec(B));
  assert.equal(e.steers.length, 1, 'E 应收到 B 的回话通知');
  emitText(s3, 'C 的进度是 80%');
  assert.equal(e.steers.length, 2, 'E 应收到 C 的直接输出回话');
});

// ── 6. 旧的 cmd_reply 仍可用（兼容） ───────────────────────────────────
test('6 兼容：cmd_reply via=ok 不能带文字；via=chain 才可带文字', async () => {
  const a = makeSession(A, 'running');
  const b = makeSession(B, 'running');
  const { tools } = makeCtx([a, b]);
  const reply = tools.get('cmd_reply');
  const bad = await reply.execute({ to: A, via: 'ok', text: '顺便说一句' }, exec(B));
  assert.equal(bad.ok, false);
  assert.match(bad.text, /OK 接口不能带文字/);
  assert.equal(a.steers.length, 0);
  const ok = await reply.execute({ to: A, via: 'ok' }, exec(B));
  assert.equal(ok.ok, true);
  assert.match(a.texts()[0], /【指令回复·通过】/);
  const chained = await reply.execute({ to: A, via: 'chain', text: '附上结果' }, exec(B));
  assert.equal(chained.ok, true);
  assert.match(a.texts()[1], /【指令回复·有链】/);
  assert.match(a.texts()[1], /附上结果/);
});

// ── 7. AutoRelayChain 纯逻辑 ──────────────────────────────────────────
test('7 纯逻辑：pushed 才可回话；空输出/显式工具被拦；takeReply 只取一次', () => {
  const chain = new AutoRelayChain({ now: () => 1 });
  const token = chain.open({ from: A, to: B });
  assert.equal(chain.decideAutoForward({ from: B, text: 'hi' }).reason, 'not-pushed');
  assert.equal(chain.takeReply(B), null, '没投递出去不算回话');
  chain.markPushed(token);
  assert.equal(chain.decideAutoForward({ from: B, text: '  ' }).reason, 'empty-output');
  assert.equal(chain.decideAutoForward({ from: B, text: 'hi', usedExplicitTool: true }).reason, 'explicit-tool-used');
  const d = chain.decideAutoForward({ from: B, text: 'hi' });
  assert.equal(d.action, 'forward');
  assert.equal(d.to, A);
  assert.equal(d.hop, 1);
  assert.ok(chain.takeReply(B), '已投递且有链 → 可回话');
  assert.equal(chain.takeReply(B), null, '链已收尾，只能取一次');
  assert.equal(chain.decideAutoForward({ from: B, text: 'again' }).reason, 'no-open-relay');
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
