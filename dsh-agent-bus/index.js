/**
 * dsh-agent-bus —— Agent 之间的横向消息通道（L1 信封 + L2 请求/应答）
 * ======================================================================
 * 设计约束（2026-10-31 与用户确定）：
 *
 *  1. 消息必须是【Agent 消息】，绝不能落成【用户消息】。
 *     实现方式：投递时显式带
 *        source = { kind: 'agent-message', form: 'relay', senderSessionId }
 *     这正是 @deepseek-ai/dsh-subagent 内部投递子 Agent 消息用的同一套来源标记。
 *     后果（物理层，不依赖 Agent 自觉）：
 *        dsh-tool-goal 只在"当前回合存在 source.kind === 'user' 的 user/message"时
 *        才承认目标修改权 ⇒ 收到 bus 消息的 Agent 在协议层就没有改目标的资格。
 *
 *  2. 不许当"传秘密"的通道。发送前正则扫描，命中即拒发（尽力而为，不是 100%）。
 *
 *  3. 不许无限循环。信封带 hop，> MAX_HOP 直接拒收；正文限长；每会话限速。
 *
 *  4. 全量审计：%TEMP%\dsh_agent_bus\bus.jsonl，谁发给谁、发了什么、拦了什么。
 *
 * 本文件只依赖 node 内置模块：插件的 import 从 dsh-plugins 目录解析，
 * 拿不到 @deepseek-ai/dsh-* 的包，所以消息对象按协议形状手工构造。
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { AckLedger, FIXED_ACK_PROMPT, shouldTrackAck, canStopTask } from './lib/ack.js';
import { ContinuationScheduler, resolveContinuationOptions } from './lib/continuation.js';

export const name = '@local/dsh-agent-bus';
/*
 * V1.3 起额外读 `agents`（取每个会话的 session，用来观察回合结束）与 `sessions`（会话事件广播）。
 * 两者都是可选能力：取不到时 V1.2 的 agent_send / agent_broadcast 行为不变，只是少了自动转发。
 */
export const inject = ['tools'];

/**
 * 2026-12-19 用户口径：问话 / 派活合并成同一个接口（cmd_send）。
 *
 * 发送后立即返回，插件**没有后台定时等待**（原来的「等回话 + 3 分钟 / 10 分钟两段」机制已删除）。
 * 回话全部由事件驱动，插件立刻把回话作为异步 Agent 消息通知发起者：
 *   · worker 调 returnOK → 回「OK」；
 *   · worker 调 returnQuestion(message) → 回这个问题；
 *   · worker 啥都没调、直接输出 → assistant/message 的文本也算回话。
 * 「前台等 1 分钟」是界面 / 发起侧自己的等待，不属于本插件。
 */

/** 自动转发出去的正文长度上限：信封本身也占额度，所以比 MAX_BODY 小。 */
const AUTO_REPLY_MAX = 380;

/**
 * 一轮 Agent 输出里"有没有真的在等对方"的判定依据。
 *
 * 只看工具调用：调了 agent_send / 指令发送 / 指令回复 的回合，说明这个 Agent 自己开了回话链，
 * 插件就不该再替它转一次——那正是用户说的"多绕一圈"。
 */
export const EXPLICIT_REPLY_TOOLS = new Set(['agent_send', 'agent_broadcast', 'cmd_send', 'cmd_reply']);

/**
 * 自动转发链的纯逻辑：A→B→C 的多跳记录、待回话查询、阻断判定。
 *
 * 从 apply() 里摘出来是为了能脱离 DSH 运行时单测——这一段是 V1.3 的核心，
 * 也是唯一"错了会静默丢消息"的地方。
 */
export class AutoRelayChain {
  /** hop 上限与 agent_send 共享：链路深度继续按 2 跳封顶。 */
  constructor({ maxHop = MAX_HOP, now = () => Date.now() } = {}) {
    this.maxHop = maxHop;
    this.now = now;
    /** token -> { from, to, hop, openedAt, pushed } */
    this.pending = new Map();
    /** sessionId -> token：该会话当前有一个由总线开启、还没闭合的回合。 */
    this.openTurn = new Map();
    this.counter = 0;
  }

  /** 开一条新链。返回 token。 */
  open({ from, to, hop = 0 }) {
    this.counter += 1;
    const token = `relay-${this.counter}-${Math.random().toString(36).slice(2, 8)}`;
    this.pending.set(token, {
      token,
      from: String(from),
      to: String(to),
      hop,
      openedAt: this.now(),
      pushed: false,
    });
    this.openTurn.set(String(to), token);
    return token;
  }

  /** 该会话是否正处在总线开启的回合里（用于判断这一条 assistant/message 是不是"被拉起后的直接输出"）。 */
  tokenFor(sessionId) {
    return this.openTurn.get(String(sessionId));
  }

  get(token) {
    return this.pending.get(token);
  }

  /** 记下"已经把消息推给 B 了"：之后 B 的第一条真实输出才算 B 的回话。 */
  markPushed(token) {
    const entry = this.pending.get(token);
    if (entry) entry.pushed = true;
  }

  /**
   * 某会话的回合结束：把它的待办从「等待」状态摘掉。
   *
   * 回合结束本身就说明"此刻没有在等回话"，所以即使链路还挂在表里，也不能再往上游转发。
   */
  closeTurn(sessionId) {
    const token = this.openTurn.get(String(sessionId));
    if (token !== undefined) this.openTurn.delete(String(sessionId));
    return token;
  }

  /**
   * 取走一次回话资格（returnOK / returnQuestion 用）：
   * 只有「已收到指令（pushed）且链还没收尾」的 worker 才算回话。
   * 取到就把链收尾（同一轮后面再直接输出也不会重复通知）；取不到返回 null。
   */
  takeReply(from) {
    const token = this.tokenFor(from);
    if (token === undefined) return null;
    const entry = this.pending.get(token);
    if (entry === undefined || entry.pushed !== true) return null;
    this.settle(token);
    return entry;
  }

  /**
   * 自动转发判定（纯函数 + 记账）。
   *
   * @param {object} a
   * @param {string} a.from 刚结束回合的会话（被拉起的那一方，手稿里的 B）
   * @param {string} a.text 它这一轮的直接输出
   * @param {boolean} a.usedExplicitTool 这一轮有没有调过显式回话工具
   * @returns {{action:'forward'|'suppress', reason:string, token?:string, to?:string, hop?:number, text?:string}}
   */
  decideAutoForward({ from, text, usedExplicitTool = false }) {
    const token = this.tokenFor(from);
    if (token === undefined) return { action: 'suppress', reason: 'no-open-relay' };
    const entry = this.pending.get(token);
    if (entry === undefined || entry.pushed !== true) return { action: 'suppress', reason: 'not-pushed' };
    if (usedExplicitTool) return { action: 'suppress', reason: 'explicit-tool-used' };
    const body = String(text ?? '').trim();
    if (!body) return { action: 'suppress', reason: 'empty-output' };
    if (entry.hop + 1 > this.maxHop) return { action: 'suppress', reason: 'hop-limit' };
    const clipped = body.length > AUTO_REPLY_MAX ? `${body.slice(0, AUTO_REPLY_MAX - 1)}…` : body;
    return { action: 'forward', reason: 'auto', token, to: entry.from, hop: entry.hop + 1, text: clipped };
  }

  /** 收尾：转发完了、或已被显式回话工具接管，就把链删掉，避免下一轮再转一次。 */
  settle(token) {
    const entry = this.pending.get(token);
    if (entry === undefined) return;
    this.pending.delete(token);
    if (this.openTurn.get(entry.to) === token) this.openTurn.delete(entry.to);
  }
}

const DIR = path.join(os.tmpdir(), 'dsh_agent_bus');
const LOG = path.join(DIR, 'bus.jsonl');

const KINDS = new Set(['notice', 'request', 'reply', 'status']);
const MAX_BODY = 500;
const MAX_HOP = 2;
const RATE_LIMIT = 30;          // 每个发送者 1 分钟内的上限
const RATE_WINDOW = 60_000;

// 群发（2026-11-12 用户要求）：单次最多 20 个目标；同一调用者 30 秒内最多 1 次。
const BROADCAST_MAX_TARGETS = 20;
const BROADCAST_WINDOW = 30_000;

/** 密钥/凭据类特征。命中即拒发——降低手滑概率，不承诺 100%。 */
export const SECRET_PATTERNS = [
  { label: 'bitlocker-recovery-key', re: /\b(?:\d{6}-){7}\d{6}\b/ },
  { label: 'private-key-block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'api-key-sk', re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { label: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'password-assignment', re: /\b(?:password|passwd|pwd)\s*[:=]\s*\S+/i },
  { label: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}/ },
  { label: 'token-assignment', re: /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key)\s*[:=]\s*[A-Za-z0-9._-]{12,}/i },
];

/** 扫出第一个命中的密钥特征，返回 label；无命中返回 null。纯函数。 */
export function scanSecrets(text) {
  const s = String(text ?? '');
  for (const p of SECRET_PATTERNS) if (p.re.test(s)) return p.label;
  return null;
}

/** 校验一条待发消息；返回 {ok:true} 或 {ok:false, error}。纯函数。 */
export function validateSend({ kind, body, hop } = {}) {
  if (!KINDS.has(String(kind))) return { ok: false, error: `kind 必须是 ${[...KINDS].join(' / ')}` };
  const text = String(body ?? '').trim();
  if (!text) return { ok: false, error: '正文不能为空' };
  if (text.length > MAX_BODY) return { ok: false, error: `正文超过 ${MAX_BODY} 字` };
  const h = Number(hop ?? 0);
  if (!Number.isFinite(h) || h < 0) return { ok: false, error: 'hop 非法' };
  if (h > MAX_HOP) return { ok: false, error: `消息跳数超过 ${MAX_HOP}，拒绝继续转发` };
  const hit = scanSecrets(text);
  if (hit) return { ok: false, error: `正文疑似含密钥（${hit}），拒绝发送` };
  return { ok: true };
}

/**
 * 把 to 解析成会话编号。
 * 只接受两种确定形式：`session-<uuid>` 或裸 uuid；不做模糊匹配、不做标题猜测。
 */
export function resolveTarget(liveIds, to) {
  const raw = String(to ?? '').trim();
  if (!raw) return { ok: false, error: '目标不能为空' };
  const exact = liveIds.find((id) => id === raw);
  if (exact) return { ok: true, sessionId: exact };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    const prefixed = `session-${raw.toLowerCase()}`;
    if (liveIds.includes(prefixed)) return { ok: true, sessionId: prefixed };
  }
  return { ok: false, error: `找不到活动会话 ${JSON.stringify(raw)}（只接受 session-<uuid> 或裸 uuid）` };
}

function ensureDir() {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch {}
}

/** 追加一条审计记录。任何失败都不抛，只忽略（审计不能反过来弄坏调用）。 */
export function audit(record) {
  try {
    ensureDir();
    fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8');
  } catch {}
}

/**
 * 构造 Agent 消息（**语义上不是用户消息**，但落盘时必须是 user/message）。
 *
 * 2026-10-31 修复（第二次踩这个坑）：
 * - 会话校验器 `dsh-session/lib/index.js` 对事件类型做 `type → role` 一一映射：
 *   `user/message` 的 role **只能**是 `'user'`（没有按来源开例外）。
 * - 漏写 role 的后果不是"这条消息不可见"，而是**整段会话被判 corrupt**：
 *   `session event at seq N message must have role "user"` ⇒ 会话打不开。
 *   （PicoMode 会话就是这么坏的，seq 3953，已手工补齐救回。）
 * - 完全不写 role 时，组给模型还会 400：`messages[N]: missing field \`role\``。
 * - **"这是 Agent 消息"由 `source.kind = 'agent-message'` 表达，不靠 role**：
 *   role 是"模型眼里的席位"（只有 user/assistant/system/tool/developer），
 *   source.kind 是"真实来源"。两者分工，不能互相顶替。
 */
export function buildAgentMessage(senderSessionId, text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'agent-message', form: 'relay', senderSessionId },
  };
}

const rate = new Map(); // senderId -> { windowStart, count }
export function checkRate(senderId, now = Date.now()) {
  const st = rate.get(senderId);
  if (!st || now - st.windowStart > RATE_WINDOW) {
    rate.set(senderId, { windowStart: now, count: 1 });
    return { ok: true };
  }
  if (st.count >= RATE_LIMIT) return { ok: false, error: `发送过于频繁（${RATE_WINDOW / 1000}s 内上限 ${RATE_LIMIT} 条）` };
  st.count += 1;
  return { ok: true };
}

// ── 群发（2026-11-12 用户要求）────────────────────────────────────────────
// 一次给多个会话发同一条消息。工具名 agent_broadcast。
//   targets: 数组（完整 session id / 8 位短 id）或 "all" / "running"
//   text:    正文（沿用 agent_send 的信封与密钥扫描）
//   mode:    'steer'（默认，下一步读）/ 'turn'（排队）
//   kind:    默认 'notice'
//   includeSelf: 默认 false
// 规则：单次最多 20 个目标；同一调用者 30 秒内最多 1 次；密钥命中 ⇒ 整次取消。

const broadcastRate = new Map(); // senderId -> 上次群发的时间戳
export function checkBroadcastRate(senderId, now = Date.now()) {
  const last = broadcastRate.get(senderId);
  if (last !== undefined && now - last < BROADCAST_WINDOW) {
    const wait = Math.ceil((BROADCAST_WINDOW - (now - last)) / 1000);
    return { ok: false, error: `群发过于频繁（${BROADCAST_WINDOW / 1000} 秒内最多 1 次，还需等 ${wait} 秒）` };
  }
  broadcastRate.set(senderId, now);
  return { ok: true };
}

/**
 * 解析一个目标：先认完整编号（复用 resolveTarget），再认 8 位短 id。
 * 短 id 必须唯一命中，多义就报错，绝不猜。
 */
export function resolveShortTarget(liveIds, raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, error: '目标不能为空' };
  const exact = liveIds.find((id) => id === text);
  if (exact) return { ok: true, sessionId: exact };
  const bare = text.replace(/^session-/, '');
  if (/^[0-9a-f]{8}$/i.test(bare)) {
    const hits = liveIds.filter((id) => String(id).replace(/^session-/, '').toLowerCase().startsWith(bare.toLowerCase()));
    if (hits.length === 1) return { ok: true, sessionId: hits[0] };
    if (hits.length > 1) return { ok: false, error: `短 id ${bare} 命中 ${hits.length} 个会话，请给完整 id` };
  }
  return resolveTarget(liveIds, text);
}

/**
 * 把一组原始目标解析成 [{ target, sessionId, error }]（纯函数）。
 * 解析失败的目标保留在结果里（后面会记一条失败审计），不静默丢弃。
 *
 * 2026-11-12：完整 session id / uuid 即使**没加载**也收下——留给投递阶段先唤醒，
 * 不能在这里当成"找不到活动会话"拒掉（用户实测的 bug 2）。
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSessionId(raw) {
  const text = String(raw ?? '').trim().replace(/^session-/, '');
  return UUID_RE.test(text) ? `session-${text.toLowerCase()}` : null;
}

export function resolveBroadcastTargets(liveIds, rawTargets, { sender = '', includeSelf = false } = {}) {
  if (!Array.isArray(rawTargets)) return { ok: false, error: 'targets 必须是数组，或字符串 "all" / "running"' };
  if (rawTargets.length === 0) return { ok: false, error: 'targets 不能为空' };
  if (rawTargets.length > BROADCAST_MAX_TARGETS) {
    return { ok: false, error: `一次最多 ${BROADCAST_MAX_TARGETS} 个目标（给了 ${rawTargets.length} 个）` };
  }
  const senderId = normalizeSessionId(sender) || String(sender || '');
  const out = [];
  const seen = new Set();
  for (const raw of rawTargets) {
    const r = resolveShortTarget(liveIds, raw);
    if (!r.ok) {
      const wakeId = normalizeSessionId(raw);
      if (wakeId) {
        if (!includeSelf && wakeId === senderId) continue;
        if (seen.has(wakeId)) continue;
        seen.add(wakeId);
        out.push({ target: String(raw), sessionId: wakeId, needsWake: true });
      } else {
        out.push({ target: String(raw), sessionId: null, error: r.error });
      }
      continue;
    }
    if (!includeSelf && r.sessionId === senderId) continue;
    if (seen.has(r.sessionId)) continue;
    seen.add(r.sessionId);
    out.push({ target: String(raw), sessionId: r.sessionId });
  }
  return { ok: true, targets: out };
}


/**
 * 从审计日志尾部往前异步分块读，最多取 limit 条发给 me 的 send 记录（按时间正序返回）。
 * 不再 readFileSync 整份可能无限增长的 bus.jsonl，也不再把每一行都同步 JSON.parse。
 */
async function readInboxFromLog(me, limit) {
  let fh = null;
  try {
    fh = await fsp.open(LOG, 'r');
    const st = await fh.stat();
    let pos = st.size;
    const CHUNK = 64 * 1024;
    let carry = Buffer.alloc(0);
    const mine = [];
    while (pos > 0 && mine.length < limit) {
      const len = Math.min(CHUNK, pos);
      pos -= len;
      const buf = Buffer.allocUnsafe(len);
      const { bytesRead } = await fh.read(buf, 0, len, pos);
      const data = Buffer.concat([buf.subarray(0, bytesRead), carry]);
      const segs = [];
      let start = 0;
      for (let i = 0; i < data.length; i += 1) {
        if (data[i] === 10) { segs.push(data.subarray(start, i)); start = i + 1; }
      }
      const rest = data.subarray(start);
      if (pos > 0) carry = Buffer.from(rest);
      else if (rest.length) segs.push(rest);
      for (let k = segs.length - 1; k >= 0 && mine.length < limit; k -= 1) {
        const line = segs[k].toString('utf8').trim();
        if (!line) continue;
        try {
          const r = JSON.parse(line);
          if (r.ev === 'send' && r.to === me && r.ok) mine.push(r);
        } catch {}
      }
    }
    mine.reverse();
    return mine;
  } catch {
    return [];
  } finally {
    if (fh) { try { await fh.close(); } catch { /* ignore */ } }
  }
}

export function apply(ctx, config = {}) {
  ensureDir();
  /** 轮末 ack 台账（默认 ackEnforce=false：只记账、不唤醒） */
  const ack = new AckLedger(config);

  /**
   * V1.3 自动转发链：A→B 的待回话记录、B 的输出回流、阻断判定。
   * （2026-12-04 误删过一次 —— 见下方 keepalive 迁移记录，恢复这三行。）
   */
  const chain = new AutoRelayChain();
  /** 每个会话最近一轮里调用过的工具名，用来判断"它已经自己回话了"。 */
  const turnTools = new Map();

  /** 取某个会话的 Session 对象（观察回合结束要用），取不到返回 undefined。 */
  const sessionOf = (sessionId) => {
    try {
      const agents = ctx.get ? ctx.get('agents') : undefined;
      const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
      return agent && agent.session ? agent.session : undefined;
    } catch { return undefined; }
  };

  /**
   * 一个会话的回合结束（turn/end 或会话事件流结束）时调用。
   *
   * 三件事：清掉该会话本轮的显式工具记录；把链上"等待中"的 B 摘掉；
   * 若 B 是开着链的，重复一次自动转发判定（多数情况下回话在 assistant/message 已经转发过）。
   */
  const onTurnEnded = (sessionId, text = '', usedExplicitTool = false) => {
    const record = turnTools.get(String(sessionId));
    const usedTool = usedExplicitTool || (record !== undefined && [...record].some((n) => EXPLICIT_REPLY_TOOLS.has(n)));
    turnTools.delete(String(sessionId));
    const token = chain.tokenFor(sessionId);
    if (token === undefined) return;
    const entry = chain.get(token);
    if (entry === undefined) return;
    const decision = chain.decideAutoForward({
      from: String(sessionId),
      text,
      usedExplicitTool: usedTool,
    });
    chain.settle(token);
    if (decision.action === 'forward') {
      const envelope = `【Agent 消息·reply】from ${sessionId}（自动转发·hop=${decision.hop}）\n${decision.text}`;
      void deliverWithWake(decision.to, envelope, String(sessionId), 'steer');
      audit({ ev: 'auto-forward', from: sessionId, to: decision.to, hop: decision.hop, ok: true, body: decision.text });
    } else {
      audit({ ev: 'auto-forward', from: sessionId, to: entry.from, ok: false, reason: decision.reason, body: String(text).slice(0, 80) });
    }
  };

  /**
   * 挂一个会话事件监听：B 的回合里每来一条 assistant/message 就判一次自动转发。
   *
   * 用 `session.on` 的 post-commit feed：事件已经在日志里，读它不会影响任何写入。
   * 只挂上一次（每个会话一个标记），会话结束时摘掉。
   */
  const watched = new Set();
  const watchSession = (sessionId) => {
    const id = String(sessionId);
    if (watched.has(id)) return;
    const session = sessionOf(id);
    if (!session || typeof session.on !== 'function') return;
    watched.add(id);
    try {
      session.on('session/event', (ev) => {
        try {
          const type = ev && ev.type;
          // 逐行定位（V1.3 排障）：只在开了 DSH_AGENT_BUS_TRACE 时打印，平时零开销，
          // 免得每一帧都往 stderr 写一行。
          const trace = (step, extra) => {
            if (process.env.DSH_AGENT_BUS_TRACE === '1') {
              try { console.error(`[bus-trace] ${id} type=${String(type)} ${step}${extra ? ` ${extra}` : ''}`); } catch {}
            }
          };
          trace('enter');
          if (type === 'user/message') {
            // 有入站答复（PM/用户/其它 Agent）到达：解除 returnQuestion 的等待闸门。
            try { contScheduler.noteInbound(id); } catch { /* 调度器状态问题不能影响会话事件 */ }
            return;
          }
          if (type === 'tool/call') {
            const set = turnTools.get(id) ?? new Set();
            set.add(String(ev.data?.name ?? ''));
            turnTools.set(id, set);
            trace('tool-recorded', String(ev.data?.name ?? ''));
            return;
          }
          if (type === 'assistant/message') {
            const token = chain.tokenFor(id);
            trace('chain-token', String(token));
            if (token === undefined) return;
            const entry = chain.get(token);
            trace('chain-entry', entry === undefined ? 'undefined' : `pushed=${entry.pushed}`);
            if (entry === undefined) return;
            const recorded = turnTools.get(id);
            const usedExplicitTool = recorded !== undefined && [...recorded].some((n) => EXPLICIT_REPLY_TOOLS.has(n));
            const text = contentText(ev.data);
            trace('decide-input', `text=${JSON.stringify(text.slice(0, 30))} explicit=${usedExplicitTool}`);
            const decision = chain.decideAutoForward({
              from: id,
              text,
              usedExplicitTool,
            });
            trace('decision', `${decision.action}/${decision.reason}`);
            if (decision.action !== 'forward') return;
            // 转发一次就够了：链就此收尾，B 后面再输出也不会重复转。
            chain.settle(token);
            const envelope = `【Agent 消息·reply】from ${id}（自动转发·hop=${decision.hop}）\n${decision.text}`;
            trace('deliver-with-wake', `to=${decision.to}`);
            void deliverWithWake(decision.to, envelope, id, 'steer').then((sent) => {
              trace('delivered', `ok=${sent.ok} via=${sent.via ?? ''} error=${sent.error ?? ''}`);
            });
            audit({ ev: 'auto-forward', from: id, to: decision.to, hop: decision.hop, ok: true, body: decision.text });
            return;
          }
          if (type === 'turn/end') {
            trace('turn-end');
            onTurnEnded(id);
            // 自动续派：干完一轮且绑定任务未完成 → 排一次续派；等 PM 答复时 noteTurnEnd 自己会拦住。
            try { contScheduler.noteTurnEnd(id, Date.now()); armContTimer(); } catch { /* 调度失败只影响续派 */ }
          }
        } catch (e) {
          // 观察者不能把会话弄坏，但也不能悄悄吞掉：自动转发失败必须留痕，否则"没收到回话"
          // 这个现象就查无实据。写入审计（不抛），运行时只多一行。
          try { audit({ ev: 'auto-forward-error', from: String(id), error: e && e.message ? e.message : String(e) }); } catch {}
        }
      });
    } catch {
      watched.delete(id);
    }
  };

  /**
   * 从 assistant/message 事件里取纯文本输出。
   *
   * 结构是 `{ message: { content: [{type:'text', text}] } }`；非 text 块（工具调用等）直接跳过，
   * 因为自动转发只该转"它说出来的话"。
   */
  function contentText(data) {
    const blocks = data && data.message && Array.isArray(data.message.content) ? data.message.content : [];
    return blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
  }

  /**
   * 会话最后一次"真的动过"的时间（毫秒时间戳），取不到返回 undefined。
   *
   * 数据来源：投影缓存 `%DSH_HOME%\storages\session_projcache\sessions\session-<id>.json`
   * 的修改时间。这是运行时会话持久化时必然刷新的文件，比"内存里有没有加载"可信。
   */
  const lastActivityMs = (sessionId) => {
    try {
      const base = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
      // sessionId 本身通常已带 "session-" 前缀；重复拼接会永远取不到文件（2026-11-11 实测）。
      const bare = String(sessionId).replace(/^session-/, '');
      const dir = path.join(base, 'storages', 'session_projcache', 'sessions');
      const direct = path.join(dir, `session-${bare}.json`);
      try { return fs.statSync(direct).mtimeMs; } catch { /* 换一种布局再试 */ }
      // 兼容旧布局：分工作区目录下的 session.v4.jsonl.zstd
      const root = path.join(base, 'sessions');
      for (const ws of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ws.isDirectory()) continue;
        try {
          return fs.statSync(path.join(root, ws.name, `session-${bare}`, 'session.v4.jsonl.zstd')).mtimeMs;
        } catch { /* 继续找 */ }
      }
      return undefined;
    } catch { return undefined; }
  };

  const liveIds = () => {
    try {
      const svc = ctx.get ? ctx.get('agents') : undefined;
      if (!svc || typeof svc.list !== 'function') return [];
      return svc.list().map((a) => String(a?.id ?? '')).filter(Boolean);
    } catch { return []; }
  };

  /**
   * 真正"此刻有一个回合在跑"的会话（本地补丁，2026-11-11）。
   *
     * 一个会话被唤醒过一次就会一直挂在注册表里，于是界面显示"正在运行"，
   * 实际上一小时没有任何动作（用户实测：Worker_Pico_Low 16:45 之后再没动过，标记仍在）。
   *
   * 现在改成读每个 agent 自己的 `status`：`'running'` 表示有回合在跑，`'idle'` 表示没有。
   * 取不到 status 的（旧运行时）退回原判定，不把功能弄坏。
   */
  const liveRunningIds = () => {
    try {
      const svc = ctx.get ? ctx.get('agents') : undefined;
      if (!svc || typeof svc.list !== 'function') return [];
      const out = [];
      for (const a of svc.list()) {
        const id = String(a?.id ?? '');
        if (!id) continue;
        const status = a?.status;
        if (status === undefined || status === 'running') out.push(id);
      }
      return out;
    } catch { return []; }
  };

  const deliver = (toId, text, senderId, mode = 'steer') => {
    let agents = null;
    try { agents = ctx.get ? ctx.get('agents') : undefined; } catch { agents = null; }
    const agent = agents && typeof agents.get === 'function' ? agents.get(toId) : undefined;
    if (!agent) {
      /*
       * 2026-11-11：这句话以前写成"只能发给正在运行的会话"，把两件事混了——
       * 真正缺席的是"这个会话没有活着的 Agent"（没加载），而不是"它没有回合在跑"。
       * 加载了但空闲的会话是可以收消息的，收下后会被唤醒；所以这里如实说缺少什么。
       */
      return {
        ok: false,
        error: '目标会话没有活着的 Agent（既没加载也无法唤醒）；已加载但空闲的会话是可以接收消息的',
      };
    }
    const msg = buildAgentMessage(senderId, text);
    try {
      // 2026-11-08：原来用 followup ⇒ 排队到"下一个回合"，接收方要等整个回合跑完才看到，
      // 造成信息延迟。DSH 的"插话发送"走的是 steer ⇒ send(input,'next-step',true)，
      // 在下一个 step 开始前（上一次工具结果之后）就被读走。这里对齐 steer 语义。
      // 2026-11-12：群发需要 'turn' 模式，所以把边界变成参数；默认仍是 steer。
      if (mode === 'steer' && typeof agent.steer === 'function') { agent.steer(msg); noteInboundFromBus(toId); return { ok: true, mode: 'steer' }; }
      if (typeof agent.followup === 'function') { agent.followup(msg); noteInboundFromBus(toId); return { ok: true, mode: 'followup' }; }
      if (typeof agent.steer === 'function') { agent.steer(msg); noteInboundFromBus(toId); return { ok: true, mode: 'steer' }; }
      // 旧的 inbox.send 分支已删除：Inbox 没有 send 方法，'turn' 也不是合法边界（查证见
      // docs/调查-消息插入延迟.md），属于死代码。
      return { ok: false, error: '该 Agent 既没有 steer 也没有 followup，无法投递' };
    } catch (e) {
      return { ok: false, error: '投递失败：' + (e && e.message ? e.message : String(e)) };
    }
  };

  /**
   * 投递一条消息；目标没加载就先冷唤起再投——与 dsh_wake_session 同一条路
   * （sessionController.resolveAgent → steer/followup）。
   *
   * 2026-11-12 用户实测：群发到"没加载"的会话时原来直接漏掉，必须补唤醒。
   * @returns {Promise<{ok:boolean, mode?:string, via?:'live'|'wake', error?:string}>}
   */
  const deliverWithWake = async (toId, text, senderId, mode = 'steer') => {
    const first = deliver(toId, text, senderId, mode);
    if (first.ok) { watchSession(toId); return { ...first, via: 'live' }; }

    let sc = null;
    try { sc = ctx.get ? ctx.get('sessionController') : undefined; } catch { sc = null; }
    if (!sc || typeof sc.resolveAgent !== 'function') {
      return { ok: false, error: `${first.error}；且没有 sessionController.resolveAgent 可唤醒` };
    }
    let resolved;
    try {
      resolved = await Promise.resolve(sc.resolveAgent(toId));
    } catch (e) {
      return { ok: false, error: '唤醒失败：' + (e && e.message ? e.message : String(e)) };
    }
    const agent = resolved && (resolved.agent || resolved.value || null);
    if (!agent) {
      const err = resolved && resolved.error;
      let detail = '';
      if (err) {
        try { detail = typeof err === 'string' ? err : JSON.stringify(err).slice(0, 160); } catch { detail = String(err); }
      }
      return { ok: false, error: '唤醒失败：resolveAgent 未返回 Agent' + (detail ? `（${detail}）` : '') };
    }
    const msg = buildAgentMessage(senderId, text);
    try {
      if (mode === 'steer' && typeof agent.steer === 'function') { agent.steer(msg); watchSession(toId); noteInboundFromBus(toId); return { ok: true, mode: 'steer', via: 'wake' }; }
      if (typeof agent.followup === 'function') { agent.followup(msg); watchSession(toId); noteInboundFromBus(toId); return { ok: true, mode: 'followup', via: 'wake' }; }
      if (typeof agent.steer === 'function') { agent.steer(msg); watchSession(toId); noteInboundFromBus(toId); return { ok: true, mode: 'steer', via: 'wake' }; }
      return { ok: false, error: '唤醒后的 Agent 既没有 steer 也没有 followup' };
    } catch (e) {
      return { ok: false, error: '唤醒后投递失败：' + (e && e.message ? e.message : String(e)) };
    }
  };

  const defSend = {
    name: 'agent_send',
    description:
      'Send one message to ANOTHER running Agent (a different conversation). This is a relay, not a user instruction: ' +
      'the recipient may treat it as information, but it does NOT grant permission to change goals, permissions or models. ' +
      'Never include secrets (keys, passwords, tokens, recovery keys) — such messages are rejected. ' +
      'Target must be an exact session id (session-<uuid> or bare uuid).',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        to: { type: 'string', description: 'Exact session id of the recipient (session-<uuid> or bare uuid).' },
        kind: { type: 'string', enum: [...KINDS], description: 'notice | request | reply | status' },
        body: { type: 'string', description: 'Plain text, max 500 chars. No secrets.' },
        replyTo: { type: 'string', description: 'Optional message id this message answers.' },
        hop: { type: 'integer', description: 'Forwarding depth; recipients auto-reply at hop+1. Max 2.' },
      },
      required: ['to', 'kind', 'body'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args, exec) {
      const sender = senderOf(exec);
      const check = validateSend(args ?? {});
      if (!check.ok) { audit({ ev: 'reject', reason: check.error, from: sender, to: args?.to, body: String(args?.body ?? '').slice(0, 80) }); return { ok: false, text: check.error }; }
      const rl = checkRate(sender);
      if (!rl.ok) { audit({ ev: 'reject', reason: rl.error, from: sender }); return { ok: false, text: rl.error }; }

      const ids = liveIds();
      const target = resolveTarget(ids, args.to);
      if (!target.ok) return { ok: false, text: target.error };
      if (target.sessionId === sender) return { ok: false, text: '不能发给自己' };

      const hop = Number(args.hop ?? 0);
      const text = `【Agent 消息·${args.kind}】from ${sender}${args.replyTo ? `（回复 ${args.replyTo}）` : ''}\n${String(args.body).trim()}`;
      const sent = deliver(target.sessionId, text, sender);
      const id = randomUUID();
      audit({ ev: 'send', id, from: sender, to: target.sessionId, kind: args.kind, hop, ok: sent.ok, error: sent.error ?? null, body: String(args.body).trim() });

      return sent.ok
        ? { ok: true, id, to: target.sessionId, text: `已投递给 ${target.sessionId}（Agent 消息，非用户消息）` }
        : { ok: false, text: sent.error };
    },
  };

  const defInbox = {
    name: 'agent_inbox',
    description: 'Read recent Agent-to-Agent messages addressed to this session, from the bus audit log.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { limit: { type: 'integer', description: 'Max messages to return (default 20).' } },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args, exec) {
      const me = senderOf(exec);
      const limit = Math.min(Math.max(Number(args?.limit ?? 20), 1), 100);
      const tail = await readInboxFromLog(me, limit);
      if (tail.length === 0) return { ok: true, count: 0, text: '没有收到过 Agent 消息。' };
      const text = tail.map((m) => `[${m.at}] ${m.from} · ${m.kind}${m.hop ? ` · hop=${m.hop}` : ''}\n${m.body}`).join('\n---\n');
      return { ok: true, count: tail.length, text };
    },
  };

  /**
   * report_ack（A 步）：轮末上报接口。
   * 零参数、零文字：只把"本回合已上报"记进内存表，供轮末判定消账。
   * 设计要点（用户原话）："这个接口不写文字，只记录「本回合已上报」"——所以
   * 返回值只有一行「已记账」，不转发、不进收件箱、不产生任何正文。
   */
  const defReportAck = {
    name: 'report_ack',
    description: 'Report that you are stopping (zero arguments). Use it when a turn ends without calling agent_send/cmd_reply: it records the report and sends nothing. The manager-side ack enforcer only wakes a worker that stops silently.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(_args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const r = ack.noteAck(actor);
      return { ok: true, duplicate: r.duplicate, sessionId: actor, text: '已记账' };
    },
  };

  const defBroadcast = {
    name: 'agent_broadcast',
    description:
      'Broadcast ONE Agent message (not a user message) to several conversations at once. ' +
      '`targets` is an array of exact session ids or unique 8-character id prefixes (a JSON-encoded array string is also accepted), or the string "all" / "running". ' +
      'Targets that are not loaded are woken first (like dsh_wake_session) and then delivered; archived conversations are skipped. ' +
      'Per-target results are returned; secrets in the text cancel the whole call. ' +
      'Max 20 targets; at most one broadcast per caller per 30 seconds. Off by default it never sends to the caller itself.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        targets: {
          description: 'Array of session ids / 8-char id prefixes (a JSON-encoded array string is also accepted), or "all" (every live session in this workspace, archived ones excluded) / "running" (only sessions with a turn in flight).',
          oneOf: [
            { type: 'array', items: { type: 'string' } },
            { type: 'string' },
          ],
        },
        text: { type: 'string', description: 'Plain text, max 500 chars. No secrets.' },
        mode: {
          type: 'string', enum: ['steer', 'turn'],
          description: 'steer = read before the next step (default, for dispatch); turn = queued after the current turn.',
        },
        kind: { type: 'string', enum: [...KINDS], description: 'Default notice.' },
        includeSelf: { type: 'boolean', description: 'Also send to the caller session (default false).' },
      },
      required: ['targets', 'text'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args, exec) {
      const sender = senderOf(exec);
      const kind = String(args?.kind ?? 'notice');
      const mode = args?.mode === 'turn' ? 'turn' : 'steer';
      const includeSelf = args?.includeSelf === true;
      const text = String(args?.text ?? '').trim();

      // 1) 正文校验（kind / 长度 / 密钥）——先做，命中就一条都不发
      const check = validateSend({ kind, body: text, hop: 0 });
      if (!check.ok) {
        audit({ ev: 'reject', reason: check.error, from: sender, to: 'broadcast', body: text.slice(0, 80) });
        return { ok: false, text: check.error };
      }

      // 2) 解析目标
      const ids = liveIds();
      const archived = readArchivedIds();
      let rawList;
      let excludedArchived = 0;
      if (typeof args?.targets === 'string') {
        const key = args.targets.trim().toLowerCase();
        if (key === 'all' || key === 'running') {
          // 2026-11-12 用户要求："all" 不把已归档的会话算进去（也不占 20 个名额）
          const base = key === 'all' ? ids.slice() : liveRunningIds();
          const kept = base.filter((id) => !archived.has(id));
          excludedArchived = base.length - kept.length;
          rawList = kept;
        } else if (args.targets.trim().startsWith('[')) {
          // 2026-11-12：某些调用方会把数组序列化成 JSON 字符串（实测工具参数被 stringify），
          // 这里兼容一下，否则永远走不到数组分支。
          try {
            const parsed = JSON.parse(args.targets);
            if (!Array.isArray(parsed)) return { ok: false, text: 'targets 必须是数组，或字符串 "all" / "running"' };
            rawList = parsed;
          } catch {
            return { ok: false, text: 'targets 是字符串但不是合法 JSON 数组' };
          }
        } else return { ok: false, text: 'targets 只接受数组、"all" 或 "running"' };
      } else if (Array.isArray(args?.targets)) {
        rawList = args.targets;
      } else {
        return { ok: false, text: 'targets 必须是数组，或字符串 "all" / "running"' };
      }

      const resolved = resolveBroadcastTargets(ids, rawList, { sender, includeSelf });
      if (!resolved.ok) {
        audit({ ev: 'reject', reason: resolved.error, from: sender, to: 'broadcast', body: text.slice(0, 80) });
        return { ok: false, text: resolved.error };
      }
      const plan = resolved.targets;
      if (plan.length === 0) {
        return { ok: false, text: '没有可发送的目标（自己默认被排除；要发给自己请 includeSelf=true）' };
      }

      // 3) 限流：同一调用者 30 秒内最多 1 次（放在目标确认之后，无效调用不烧配额）
      const rl = checkBroadcastRate(sender);
      if (!rl.ok) {
        audit({ ev: 'reject', reason: rl.error, from: sender, to: 'broadcast' });
        return { ok: false, text: rl.error };
      }

      // 4) 逐个投递（未加载先唤醒）+ 每个目标一行审计
      const group = randomUUID();
      const envelope = `【Agent 消息·${kind}】from ${sender}\n${text}`;
      const results = [];
      for (const item of plan) {
        if (!item.sessionId) {
          audit({
            ev: 'send', id: randomUUID(), from: sender, to: item.target, kind, hop: 0,
            ok: false, error: item.error, body: text, broadcastGroup: group,
          });
          results.push({ target: item.target, ok: false, error: item.error });
          continue;
        }
        if (archived.has(item.sessionId)) {
          audit({
            ev: 'send', id: randomUUID(), from: sender, to: item.sessionId, kind, hop: 0,
            ok: false, skipped: 'archived', error: null, body: text, broadcastGroup: group,
          });
          results.push({ target: item.sessionId, ok: false, skipped: 'archived' });
          continue;
        }
        const sent = await deliverWithWake(item.sessionId, envelope, sender, mode);
        // B 步：发给某 Worker 成功 ⇒ 记 pendingAck，等它下一回合 report_ack 消账

        audit({
          ev: 'send', id: randomUUID(), from: sender, to: item.sessionId, kind, hop: 0,
          ok: sent.ok, error: sent.error ?? null, via: sent.via ?? null, body: text, broadcastGroup: group,
        });
        results.push({
          target: item.sessionId,
          ok: sent.ok,
          via: sent.ok ? sent.via : null,
          mode: sent.ok ? (sent.mode || null) : null,
          error: sent.ok ? null : sent.error,
        });
      }

      const wakeOk = results.filter((r) => r.ok && r.via === 'wake').length;
      const liveOk = results.filter((r) => r.ok && r.via === 'live').length;
      const skipped = results.filter((r) => r.skipped === 'archived').length + excludedArchived;
      const failed = results.filter((r) => !r.ok && !r.skipped).length;
      const succeeded = liveOk + wakeOk;
      const lines = results.map((r) => {
        if (r.skipped === 'archived') return `○ ${r.target} 已归档，跳过`;
        if (!r.ok) return `✗ ${r.target} ${r.error}`;
        return r.via === 'wake'
          ? `✓ ${r.target} 唤醒后投递（${r.mode}）`
          : `✓ ${r.target} 已投递（${r.mode}）`;
      });
      const summary = `群发完成：成功 ${succeeded}（唤醒后 ${wakeOk}），跳过归档 ${skipped}，失败 ${failed}`
        + `（group ${group.slice(0, 8)}）\n${lines.join('\n')}`;
      return {
        ok: succeeded > 0,
        group,
        total: results.length + excludedArchived,
        succeeded,
        wokeSucceeded: wakeOk,
        skippedArchived: skipped,
        failed,
        results,
        text: summary,
      };
    },
  };

  // ── 指令发送 / 回话（问话与派活共用一个入口）────────────────────────

  /**
   * 把 worker 的回话立刻（异步 Agent 消息）通知发起者。
   * returnOK / returnQuestion 都走这里；没有待回话的链时只是无害的空操作。
   */
  function noteInboundFromBus(toId) {
    // 消息已成功送进目标会话 = 它在等的答复到了。watchSession 顺带保证 turn/end 可被续派器看到。
    try { watchSession(toId); } catch { /* ignore */ }
    try { contScheduler.noteInbound(toId); } catch { /* ignore */ }
  }

  const notifyReply = async (from, label, body) => {
    const entry = chain.takeReply(from);
    if (!entry) return { ok: true, notified: false, text: `已收到（${label}）；当前没有待回话的发起者` };
    const envelope = `【Agent 消息·reply】from ${from}（回话·${label}）${body ? `\n${body}` : ''}`;
    const sent = await deliverWithWake(entry.from, envelope, from, 'steer');
    audit({
      ev: 'reply', via: label, from, to: entry.from, ok: sent.ok,
      error: sent.ok ? null : sent.error, body,
    });
    if (sent.ok && label === 'question') {
      // 问 PM 了：从这一刻起续派器必须阻塞，直到收到答复；不能因超时把问题当没问过。
      try { contScheduler.noteAwaiting(from, { to: entry.from, question: body }); } catch { /* ignore */ }
    }
    return sent.ok
      ? { ok: true, notified: true, to: entry.from, text: `已把${label}回话立刻通知 ${entry.from}` }
      : { ok: false, notified: false, to: entry.from, text: sent.error };
  };

  /**
   * 派活 / 问话共用：一次调用发给 N 个接收者，群发也只算 1 次调用。
   * 发完立即返回（不 await 任何回话、不设任何定时器）；worker 的回话之后异步通知。
   */
  const defCommandSend = {
    name: 'cmd_send',
    description:
      'Send ONE instruction or question to one or more Agents in a single call (the same interface for both; a group send costs 1 tool call). ' +
      'Returns IMMEDIATELY after delivery — it does not wait for replies. ' +
      'When the worker replies (returnOK, returnQuestion, or plain output) the bus immediately notifies you with an asynchronous Agent message. ' +
      'Never include secrets.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        targets: {
          description: 'Array of session ids / 8-char id prefixes (a JSON-encoded array string is accepted), or "all" / "running".',
          oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
        },
        text: { type: 'string', description: 'Instruction text, max 500 chars. No secrets.' },
      },
      required: ['targets', 'text'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args, exec) {
      const sender = senderOf(exec);
      const text = String(args?.text ?? '').trim();
      const check = validateSend({ kind: 'request', body: text, hop: 0 });
      if (!check.ok) {
        audit({ ev: 'reject', reason: check.error, from: sender, to: 'command', body: text.slice(0, 80) });
        return { ok: false, text: check.error };
      }
      const rawList = parseTargets(args?.targets);
      if (!rawList.ok) return { ok: false, text: rawList.error };
      const resolved = resolveBroadcastTargets(liveIds(), rawList.list, { sender });
      if (!resolved.ok) return { ok: false, text: resolved.error };
      const plan = resolved.targets.filter((t) => t.sessionId);
      if (plan.length === 0) return { ok: false, text: '没有可发送的目标（自己默认被排除）' };

      const id = randomUUID();
      const delivery = [];
      for (const item of plan) {
        watchSession(item.sessionId);
        const token = chain.open({ from: sender, to: item.sessionId, hop: 0 });
        const envelope = `【指令】from ${sender}\n${text}`;
        const sent = await deliverWithWake(item.sessionId, envelope, sender, 'steer');
        if (sent.ok) { chain.markPushed(token); } else chain.settle(token);
        delivery.push({ target: item.sessionId, ok: sent.ok, via: sent.ok ? sent.via : null, error: sent.ok ? null : sent.error, token });
        audit({
          ev: 'command', id, from: sender, to: item.sessionId, ok: sent.ok,
          error: sent.ok ? null : sent.error, body: text,
        });
      }

      const lines = delivery.map((d) => (d.ok ? `✓ ${d.target} 已送达` : `✗ ${d.target} ${d.error}`));
      // 立即返回：不等回话，也没有任何后台定时器。回话到了会另发一条异步 Agent 消息。
      return {
        ok: delivery.some((d) => d.ok),
        id,
        delivery: delivery.map(({ token: _t, ...rest }) => rest),
        text: `指令已发出（发完即回，不等待回话；回话会异步通知你）\n${lines.join('\n')}`,
      };
    },
  };

  /** worker 回话：OK（零参数、不带文字）。 */
  const defReturnOK = {
    name: 'returnOK',
    description:
      'Reply OK to the latest cmd_send instruction/question (zero arguments, no text). ' +
      'The bus immediately notifies the originator with an asynchronous Agent message.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(_args, exec) {
      const actor = senderOf(exec);
      if (!actor || actor === 'unknown') return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      return await notifyReply(actor, 'OK', '');
    },
  };

  /** worker 回话：带回一个问题 / 一段文字（message）。 */
  const defReturnQuestion = {
    name: 'returnQuestion',
    description:
      'Reply to the latest cmd_send instruction/question with a question or message (max 500 chars). ' +
      'The bus immediately notifies the originator with an asynchronous Agent message. Never include secrets.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        message: { type: 'string', description: 'The question / message to send back to the originator (max 500 chars).' },
        text: { type: 'string', description: 'Alias of message.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args, exec) {
      const actor = senderOf(exec);
      if (!actor || actor === 'unknown') return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const message = String(args?.message ?? args?.text ?? '').trim();
      const check = validateSend({ kind: 'reply', body: message, hop: 1 });
      if (!check.ok) return { ok: false, text: check.error };
      return await notifyReply(actor, 'question', message);
    },
  };

  /**
   * 指令回复：接收者把结果交回来。
   *
   * 两种形态对应手稿里的两类接收者：`via='ok'` 时 text 必须为空（OK 接口不能传文字，
   * 传了就拒，避免"确认收到了"和"我干了什么"混在一起）；`via='chain'` 时才允许带文字。
   */
  const defCommandReply = {
    name: 'cmd_reply',
    description:
      'Reply to an instruction (指令发送). via="ok" acknowledges with NO text (the OK interface cannot carry words); ' +
      'via="chain" sends text back to the sender. Reply text is delivered as an Agent message, never a user message.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        to: { type: 'string', description: 'Sender session id (session-<uuid> or bare uuid).' },
        via: { type: 'string', enum: ['ok', 'chain'], description: 'ok = acknowledgement, no text. chain = send text back.' },
        text: { type: 'string', description: 'Reply text. Required for via="chain", forbidden for via="ok".' },
        replyTo: { type: 'string', description: 'Optional instruction id this reply answers, so the sender can attribute it.' },
      },
      required: ['to', 'via'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args, exec) {
      const sender = senderOf(exec);
      const via = args?.via === 'chain' ? 'chain' : 'ok';
      const text = String(args?.text ?? '').trim();
      if (via === 'ok' && text !== '') {
        audit({ ev: 'reject', reason: 'ok-interface-cannot-carry-text', from: sender, to: args?.to });
        return { ok: false, text: 'OK 接口不能带文字：带话请用 via="chain"' };
      }
      if (via === 'chain') {
        const check = validateSend({ kind: 'reply', body: text, hop: 1 });
        if (!check.ok) return { ok: false, text: check.error };
      }
      const target = resolveTarget(liveIds(), args?.to);
      if (!target.ok) return { ok: false, text: target.error };

      const envelope = via === 'chain'
        ? `【指令回复·有链】from ${sender}\n${text}`
        : `【指令回复·通过】from ${sender}`;
      const sent = await deliverWithWake(target.sessionId, envelope, sender, 'steer');
      audit({ ev: 'command-reply', from: sender, to: target.sessionId, via, ok: sent.ok, body: text });
      return sent.ok
        ? { ok: true, text: `已把${via === 'chain' ? '有链回复' : '通过回执'}交回 ${target.sessionId}` }
        : { ok: false, text: sent.error };
    },
  };

  /** 解析指令目标：数组、JSON 字符串数组、"all" / "running" 三种写法。 */
  function parseTargets(raw) {
    if (Array.isArray(raw)) return { ok: true, list: raw };
    if (typeof raw === 'string') {
      const key = raw.trim().toLowerCase();
      if (key === 'all') return { ok: true, list: liveIds().filter((id) => !readArchivedIds().has(id)) };
      if (key === 'running') return { ok: true, list: liveRunningIds().filter((id) => !readArchivedIds().has(id)) };
      if (raw.trim().startsWith('[')) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return { ok: true, list: parsed };
        } catch { return { ok: false, error: 'targets 是字符串但不是合法 JSON 数组' }; }
        return { ok: false, error: 'targets 必须是数组，或字符串 "all" / "running"' };
      }
    }
    return { ok: false, error: 'targets 必须是数组，或字符串 "all" / "running"' };
  }

  // ── 自动续派（保活）──────────────────────────────────────────────────
  // 只在 worker 的 turn/end 后给它绑定的「非终止态」任务排期；等待 PM 答复（returnQuestion）时永远阻塞。
  // 状态落在 DSH_HOME 下（跨重启保留），不复用 os.tmpdir 的审计目录。
  const contRaw = config && typeof config.continuation === 'object' ? config.continuation : (config && config.continuation === false ? { enabled: false } : {});
  const contOpts = resolveContinuationOptions(contRaw);
  const contStateFile = (contRaw && contRaw.stateFile) || path.join(dshHome(), 'dsh-agent-bus', 'continuation.json');
  const contTasksFile = (contRaw && contRaw.tasksFile) || path.join(dshHome(), 'dsh-task-manage', 'tasks.json');
  let contState = { version: 1, workers: {} };
  try {
    const j = JSON.parse(fs.readFileSync(contStateFile, 'utf8'));
    if (j && j.workers && typeof j.workers === 'object') contState = { version: 1, workers: j.workers };
  } catch { /* 没有/坏了就从空状态开始 */ }
  const saveContState = (st) => {
    try {
      fs.mkdirSync(path.dirname(contStateFile), { recursive: true });
      const tmp = `${contStateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, workers: (st && st.workers) || {} }), 'utf8');
      fs.renameSync(tmp, contStateFile);
    } catch { /* 落盘失败不能弄坏会话 */ }
  };
  const readTaskCards = () => {
    try {
      const j = JSON.parse(fs.readFileSync(contTasksFile, 'utf8'));
      return j && j.tasks && typeof j.tasks === 'object' ? j.tasks : {};
    } catch { return {}; }
  };
  /** 没加载 → 不算在跑（可由 resolveAgent 冷唤醒）；status 取不到按老运行时视为在跑，宁可等。 */
  const isAgentRunningNow = (id) => {
    try {
      const agents = ctx.get ? ctx.get('agents') : undefined;
      const a = agents && typeof agents.get === 'function' ? agents.get(id) : undefined;
      if (!a) return false;
      return a.status === undefined || a.status === 'running';
    } catch { return false; }
  };
  const taskLine = (t) => {
    const st = t.status || {};
    const short = (v) => String(v || '').replace(/^not_started$/, '未开始').replace(/^running$/, '运行中').replace(/^completed$/, '完成');
    return `- ${t.name || t.id || '任务'}（${t.id || ''}） ${short(st.exploring)}/${short(st.coding)}/${short(st.testing)}`;
  };
  const ownerOfTasks = (tasks) => {
    for (const t of tasks) {
      const cand = (t && (t.owner || (t.roles && t.roles.manager))) || '';
      if (cand) return String(cand);
    }
    return '';
  };
  const continuationWake = async (workerId, tasks) => {
    watchSession(workerId);
    const owner = ownerOfTasks(tasks);
    const token = owner && owner !== workerId ? chain.open({ from: owner, to: workerId, hop: 0 }) : null;
    const lines = tasks.slice(0, 5).map(taskLine);
    if (tasks.length > 5) lines.push(`…另有 ${tasks.length - 5} 张任务`);
    const text = `【系统·自动续派】你的任务还没完成，请继续推进：\n${lines.join('\n')}\n完成后用 task_round 推进并回报；需要 PM 决定时用 returnQuestion 提问并等待答复。`;
    const sent = await deliverWithWake(workerId, text, owner || 'session-task-manage', 'steer');
    if (sent.ok) { if (token) chain.markPushed(token); watchSession(workerId); }
    else if (token) chain.settle(token);
    audit({
      ev: 'continuation-wake', to: workerId, ok: Boolean(sent.ok), error: sent.ok ? null : sent.error,
      via: sent.via ?? null, tasks: tasks.map((t) => t.id || t.name),
    });
    return Boolean(sent.ok);
  };
  const continuationGiveUp = (workerId, tasks, info) => {
    const owner = ownerOfTasks(tasks);
    const ids = tasks.map((t) => t.id || t.name).join('、').slice(0, 160);
    audit({ ev: 'continuation-giveup', worker: workerId, attempts: (info && info.attempts) || 0, tasks: tasks.map((t) => t.id || t.name) });
    if (owner && owner !== workerId) {
      void deliverWithWake(owner,
        `【系统·自动续派暂停】${workerId} 连续 ${(info && info.attempts) || 0} 次唤醒没有进展（任务：${ids}）。已停自动续派；任务状态变化并再有轮末后会重新开始，也可人工唤醒。`,
        'session-task-manage', 'steer');
    }
  };
  const contScheduler = new ContinuationScheduler({
    continuation: contRaw,
    state: contState,
    readTasks: readTaskCards,
    wake: continuationWake,
    isRunning: isAgentRunningNow,
    onGiveUp: continuationGiveUp,
    persist: saveContState,
  });
  let contTimer = null;
  let contPollTimer = null;
  let contTicking = false;
  const runContTick = async () => {
    if (contTicking) return;
    contTicking = true;
    try {
      const res = await contScheduler.tick(Date.now());
      if (res.length) audit({ ev: 'continuation-tick', results: res });
    } catch (e) {
      audit({ ev: 'continuation-error', error: e && e.message ? e.message : String(e) });
    } finally {
      contTicking = false;
      armContTimer();
    }
  };
  const armContTimer = () => {
    if (contTimer) { clearTimeout(contTimer); contTimer = null; }
    if (!contOpts.enabled) return;
    const due = contScheduler.nextDueAt();
    if (due == null) return;
    const wait = Math.max(0, due - Date.now());
    contTimer = setTimeout(() => { contTimer = null; void runContTick(); }, Math.min(wait, 2147483647));
    if (typeof contTimer.unref === 'function') contTimer.unref();
  };
  if (contOpts.enabled) {
    try { for (const id of liveIds()) watchSession(id); } catch { /* watcher 只是加速，轮询兜底 */ }
    armContTimer();
    contPollTimer = setInterval(() => {
      try { for (const id of liveIds()) watchSession(id); } catch { /* ignore */ }
      void runContTick();
    }, contOpts.pollMs);
    if (typeof contPollTimer.unref === 'function') contPollTimer.unref();
    ctx.effect(() => () => {
      if (contTimer) clearTimeout(contTimer);
      if (contPollTimer) clearInterval(contPollTimer);
      contTimer = null; contPollTimer = null;
    }, 'dsh-agent-bus: continuation');
  }

  ctx.effect(() => ctx.tools.register(defSend), 'dsh-agent-bus: agent_send');
  ctx.effect(() => ctx.tools.register(defBroadcast), 'dsh-agent-bus: agent_broadcast');
  ctx.effect(() => ctx.tools.register(defInbox), 'dsh-agent-bus: agent_inbox');
  ctx.effect(() => ctx.tools.register(defReportAck), 'dsh-agent-bus: report_ack');
  ctx.effect(() => ctx.tools.register(defCommandSend), 'dsh-agent-bus: 指令发送');
  ctx.effect(() => ctx.tools.register(defCommandReply), 'dsh-agent-bus: 指令回复');
  ctx.effect(() => ctx.tools.register(defReturnOK), 'dsh-agent-bus: returnOK');
  ctx.effect(() => ctx.tools.register(defReturnQuestion), 'dsh-agent-bus: returnQuestion');
}

// ---------------------------------------------------------------------------
// 会话清单（只读）
// ---------------------------------------------------------------------------
// 目的：发消息前能看见"有谁、叫什么"，而不是只有一个 uuid。
// 数据源：DSH_HOME/sessions/<工作区目录>/<session-id>/session.v4.jsonl.zstd
//         + storages/workspace.json（工作区名与成员关系）
//         + 会话日志里的 session/title 事件（对话名，最后一条胜出）
// 全部只读；不写、不删、不改任何会话文件。


function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
function sessionsRoot() {
  return path.join(dshHome(), 'sessions');
}
function workspaceJson() {
  return path.join(dshHome(), 'storages', 'workspace.json');
}

/**
 * 已归档的会话 id 集合。
 *
 * 权威来源：`%DSH_HOME%\storages\workspace.json` 的 `global.archivedSessionIds`
 * （DSH 把"归档"记在这里，工作区各自的 sessionIds 只表示成员关系）。
 * 读不到就当没有归档——不能因为读失败把群发弄崩。
 */
export function readArchivedIds(file = workspaceJson()) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = j && j.global && Array.isArray(j.global.archivedSessionIds) ? j.global.archivedSessionIds : [];
    return new Set(list.map(String));
  } catch { return new Set(); }
}

/**
 * 解一条会话日志的全部事件。
 *
 * 会话日志是**追加写入**的，所以磁盘上是多段独立 zstd 帧，不是单帧。
 * 标准解码器（同步与流式都一样）只认第一帧，多帧会报 "Unknown frame descriptor"，
 * 于是只能解出那条头部。做法：按 magic 逐帧定位，各自解压后合并。
 * 帧长未知不影响——从帧头开始解，解码器读完自己那一帧就停。
 */

function senderOf(exec) {
  try { if (exec?.agent?.id) return String(exec.agent.id); } catch {}
  try { if (exec?.sessionId) return String(exec.sessionId); } catch {}
  return 'unknown';
}
