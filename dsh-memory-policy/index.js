/**
 * dsh-memory-policy —— 记忆管理 V1.6「按身份定三档策略」
 * ===========================================================================
 * 中心思想（用户手稿 V1.2 起，V1.6 丙页确认）：**由身份确定方案**。
 *
 * 手稿原话：「`dsh-memory` 中项目、墓碑、库三层压缩既不适合 Worker 这种耗材，
 *          也不适合 Manager 不干活的」。
 *
 * 所以这里不是"三层"，是**三档**——每档对"这块上下文该怎么处理"给出完全不同的答案：
 *
 *   身份          档位        到达阈值时做什么
 *   ------------  ----------  ------------------------------------------------------
 *   manager       compress    正常压缩：块 → 墓碑（一行索引）+ 库；受墓碑上限约束
 *   approver      compress    同 manager
 *   worker        discard     记忆价值为负：**过程直接丢**，只留"事实 + 经验"两条卡
 *   tester        discard     同 worker
 *   未知/其它     compress    回落 manager 档，不崩
 *
 * 为什么 worker 档不压缩：Worker 是耗材，它这轮干了什么对下一轮没有复用价值；
 * 真正值钱的是"结论"（事实）和"下次别踩"（经验）。压缩过程等于把垃圾存起来还付存储费。
 *
 * ── 块重载（甲页）──────────────────────────────────────────────────────
 * 块被换出后可以随时 `memory_recall` 读回，读回的内容**排在上下文末端**（不插回原位，
 * 因为原位已经变成墓碑了）。块上记 `recalledAt`：
 *   · 下次整理时若该块仍被引用（`recallCount > 0` 且在本次整理周期内被读过），
 *     **移回原位替代墓碑**——原位恢复成全块；
 *   · 否则（这轮没人打捞）清掉，墓碑也一并消失。
 * 这就是手稿说的"二级有损压缩"：删掉的是位置，不是内容本身。
 *
 * ── 墓碑收纳（甲页 + V1.2）─────────────────────────────────────────────
 * 墓碑超过 `tombstoneLimit` 条时收纳一次：老条目折成一条
 * 「更早查询，请调用 memory_query」，新条目保留。
 * `memory_query` **默认分页**（10 条/页），只返回索引 + 一行摘要，正文按 id 用
 * `memory_recall` 按需取——查询接口永远倒不出全部墓碑正文。
 *
 * 身份来源：只读 dsh-admin-gate 的 sessionSettings.get(agentId,'identity')，**不自存身份**。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

export const name = '@local/dsh-memory-policy';
export const inject = { tools: { required: true } };

export const DEFAULT_CONFIG = {
  pageSize: 10,           // 查询默认每页条数
  tombstoneLimit: 20,     // 墓碑上限，超了就收纳一次
  summaryKeep: 3,         // worker 摘要时保留的自选段落数（兼容旧配置）
  recallMaxTokens: 400,   // 单次 recall 最多带回多少 token，超了拒绝
  pinnedKeep: true,       // pinned 块永不换出
};

const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const DIR = path.join(HOME, 'memory-policy');
const TOMB_FILE = path.join(DIR, 'tombstones.jsonl');
const BODY_DIR = path.join(DIR, 'bodies');
const BLOCK_FILE = path.join(DIR, 'blocks.jsonl');

function ensureDirs() {
  fs.mkdirSync(DIR, { recursive: true });
  fs.mkdirSync(BODY_DIR, { recursive: true });
}

/** 估算 token：中日韩 1 字 1 token，其它 4 字符 1 token。 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || !text) return 0;
  let cjk = 0; let other = 0;
  for (const ch of text) {
    if (/[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) cjk += 1; else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}

// ────────────────────────────────────────────────────── 身份 → 三档策略

/**
 * 三档策略表。键是身份，值是这一档到达阈值时的处理方式。
 *
 * 只认这四个身份——其它一切（拼错、大小写异常、空、未提供）都回落 manager 档，
 * 因为"多留一点"比"丢错东西"更安全，而 worker 档是**故意激进**的，不能误判进去。
 */
export const IDENTITY_TIER = {
  manager: 'compress',
  approver: 'compress',
  worker: 'discard',
  tester: 'discard',
};

/** 身份 → 档位（'compress' | 'discard'）。未知身份回落 'compress'。 */
export function policyFor(identity) {
  const id = String(identity || '').trim().toLowerCase();
  return IDENTITY_TIER[id] || 'compress';
}

/** 这一档叫什么，给状态页和工具回执用。 */
export function tierOf(identity) {
  return policyFor(identity) === 'discard' ? 'worker' : 'manager';
}

/** 到阈值时的动作：compress / discard。 */
export function decideAtThreshold(identity) {
  return policyFor(identity) === 'discard' ? 'discard' : 'compress';
}

// ────────────────────────────────────────────────────── worker 档：只留两条

/**
 * worker / tester 到阈值时的处理：**过程全丢**，只留"事实 + 经验"两条。
 *
 * 不叫"摘要"也不叫"压缩"——名字上就区分开，免得以后有人把它接回压缩路径。
 * 卡结构复用 dsh-task-memory 的 `keyFacts`（事实）与 `lessons`（经验），
 * 但**不引用它的代码**（那个包是独立插件，跨包 import 会把两个包绑死）。
 *
 * @param {Array} blocks    本轮所有上下文块
 * @param {object} pick     { fact, lesson } —— 由调用方（或 AI）给的两条内容
 * @returns {{kept: object[], dropped: number, fact: string, lesson: string}}
 */
export function discardProcessForWorker(blocks, pick = {}) {
  const list = Array.isArray(blocks) ? blocks : [];
  const fact = String((pick && pick.fact) || '').trim().slice(0, 120);
  const lesson = String((pick && pick.lesson) || '').trim().slice(0, 120);
  const kept = [];
  if (fact) kept.push({ kind: 'card', field: 'keyFacts', text: fact });
  if (lesson) kept.push({ kind: 'card', field: 'lessons', text: lesson });
  return { kept, dropped: list.length, fact, lesson };
}

/** 兼容旧调用名：worker 摘要（v1.2 的 summarize 路径）。保留以便平滑升级。 */
export function summarizeForWorker(blocks, { keep = 3 } = {}) {
  const list = Array.isArray(blocks) ? blocks : [];
  const picked = list.slice(0, Math.max(0, keep));
  const rest = list.slice(picked.length);
  const restText = rest.map((b) => String((b && b.text) || '')).join(' ').slice(0, 80);
  return {
    kept: picked.map((b) => String((b && b.text) || '')),
    summary: rest.length === 0 ? '' : `其余 ${rest.length} 段已压缩：${restText}${restText.length >= 80 ? '…' : ''}`,
    dropped: rest.length,
  };
}

// ────────────────────────────────────────────────────── 块：换出 / 重载 / 回原位

/** 块的来源分类。 */
export function classifySource(block) {
  const src = String((block && (block.source || block.origin)) || '').toLowerCase();
  const kind = String((block && block.kind) || '').toLowerCase();
  if (kind === 'vote' || src === 'vote' || src.includes('approval') || src.includes('poll')) return 'vote';
  if (src.includes('agent-bus') || src.includes('agent_bus') || src === 'agent-message') return 'agent-bus';
  if (src.includes('userinput') || src.includes('user-input') || src === 'user') return 'userinput';
  return 'normal';
}

/** 整段会话是否只有投票（轮询 / 权限插件拉起的）。 */
export function isVoteOnlySession(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) return false;
  return blocks.every((b) => classifySource(b) === 'vote');
}

/** 单块归一：投票 → `xxx投票`；agent-bus / userinput → 不进墓碑。 */
export function normalizeBlock(block) {
  const src = classifySource(block);
  if (src === 'vote') return { ...block, text: 'xxx投票', source: 'vote', tombstone: false, collapsed: true };
  if (src === 'agent-bus' || src === 'userinput') return { ...block, tombstone: false };
  return { ...block, tombstone: true };
}

/** 整段会话归一：只有投票的会话直接替换成一条 `xxx投票`。 */
export function normalizeSession(blocks) {
  if (isVoteOnlySession(blocks)) return [{ kind: 'vote-summary', source: 'vote', text: 'xxx投票', tombstone: false, collapsed: true }];
  return (Array.isArray(blocks) ? blocks : []).map(normalizeBlock);
}

/** 块是否被钉住：pinned 块永不换出（哪怕到阈值）。 */
export function isPinned(block) {
  return Boolean(block && (block.pinned === true || block.pin === true));
}

/**
 * 把一组块换出成"墓碑 + 可重载体"。
 *
 * 每个块保留它的 `index`（原位），墓碑放在原位；正文写进 bodies，等 recall 取回。
 * pinned 的块原样留下，不换出——这是用户要求的"pinned 不换出"。
 */
export function evictBlocks(blocks, { limit = DEFAULT_CONFIG.tombstoneLimit } = {}) {
  const list = Array.isArray(blocks) ? blocks : [];
  const kept = [];
  const tombs = [];
  list.forEach((b, i) => {
    const block = { ...b, index: b.index === undefined ? i : b.index };
    if (isPinned(block)) { kept.push(block); return; }
    const text = String(block.text || '');
    const entry = tombstoneEntry({ ...block, id: block.id || `blk-${i}` });
    entry.index = block.index;
    entry.recalled = 0;
    entry.bodySaved = true;
    saveBody(entry.id, text);
    kept.push({ ...entry, placeholder: true });
    tombs.push(entry);
  });
  return { blocks: kept, tombstones: condenseTombstones(tombs, limit) };
}

/** recall：把一块正文读回来，并累计召回次数。 */
export function recallBlock(id) {
  const list = loadBlocks();
  const hit = list.find((e) => e.id === id);
  if (!hit) return null;
  hit.recalled = Number(hit.recalled || 0) + 1;
  hit.recalledAt = new Date().toISOString();
  saveBlocks(list);
  return { id, index: hit.index, text: loadBody(id) || '', recalled: hit.recalled };
}

/**
 * 下次整理：把"仍被引用"的块移回原位，替代墓碑；没被引用的清掉。
 *
 * "仍被引用" = recalled > 0（这一轮被 recall 过）。回原位指的是回到 value.index。
 * 返回新的块序列（被清掉的块不在其中，被恢复的是整块正文而不是墓碑）。
 */
export function reorganizeBlocks(tombstones, bodies = {}) {
  const list = Array.isArray(tombstones) ? tombstones : [];
  const out = [];
  const restored = [];
  const dropped = [];
  for (const t of list) {
    if (t && t.condensed) { out.push(t); continue; }
    const recalled = Number(t.recalled || 0) > 0;
    if (!recalled) { dropped.push(t.id); continue; }
    const text = bodies[t.id] !== undefined ? bodies[t.id] : (loadBody(t.id) || '');
    out.push({ id: t.id, index: t.index, text, restoredFrom: 'tombstone' });
    restored.push({ id: t.id, index: t.index });
  }
  out.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return { blocks: out, restored, dropped };
}

// ────────────────────────────────────────────────────── 墓碑

export function tombstoneEntry(block) {
  const text = String((block && block.text) || '');
  return {
    id: (block && block.id) || 'tomb-' + Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 6),
    type: classifySource(block),
    tokens: estimateTokens(text),
    oneLine: text.replace(/\s+/g, ' ').slice(0, 60),
    at: new Date().toISOString(),
  };
}

/** 墓碑快满时收纳一次：老条目折成一条"更早查询"，新条目保留。 */
export function condenseTombstones(entries, limit = DEFAULT_CONFIG.tombstoneLimit) {
  const list = Array.isArray(entries) ? entries : [];
  const cap = Number(limit) > 0 ? Number(limit) : DEFAULT_CONFIG.tombstoneLimit;
  if (list.length <= cap) return list;
  const keep = Math.max(1, Math.floor(cap / 2));
  const old = list.slice(0, list.length - keep);
  const fresh = list.slice(-keep);
  const covered = old.reduce((n, e) => n + 1 + (Number(e.covered) || 0), 0);
  return [{
    id: 'tomb-condensed',
    type: 'condensed',
    tokens: 0,
    oneLine: '更早查询，请调用 memory_query（分页，正文用 memory_recall 按 id 取）',
    at: new Date().toISOString(),
    condensed: true,
    covered,
  }, ...fresh];
}

// ────────────────────────────────────────────────────── 分页查询

/** 分页：默认 10 条，最多 50；只返回索引（不含正文）。 */
export function paginate(list, page = 1, size = DEFAULT_CONFIG.pageSize) {
  const arr = Array.isArray(list) ? list : [];
  const sz = Math.max(1, Math.min(50, Number(size) || DEFAULT_CONFIG.pageSize));
  const p = Math.max(1, Number(page) || 1);
  const start = (p - 1) * sz;
  const items = arr.slice(start, start + sz);
  return { page: p, size: sz, total: arr.length, hasMore: start + sz < arr.length, items };
}

// ────────────────────────────────────────────────────── 落盘

export function ensureStore() { ensureDirs(); }

export function saveTombstones(entries) {
  ensureDirs();
  const text = (entries || []).map((e) => JSON.stringify(e)).join('\n');
  fs.writeFileSync(TOMB_FILE, text + (text ? '\n' : ''), 'utf8');
}

export function loadTombstones() {
  try {
    return fs.readFileSync(TOMB_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}

export function saveBlocks(entries) {
  ensureDirs();
  const text = (entries || []).map((e) => JSON.stringify(e)).join('\n');
  fs.writeFileSync(BLOCK_FILE, text + (text ? '\n' : ''), 'utf8');
}

export function loadBlocks() {
  try {
    return fs.readFileSync(BLOCK_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}

export function saveBody(id, text) {
  ensureDirs();
  fs.writeFileSync(path.join(BODY_DIR, `${id}.txt`), String(text || ''), 'utf8');
}

export function loadBody(id) {
  try { return fs.readFileSync(path.join(BODY_DIR, `${id}.txt`), 'utf8'); } catch { return null; }
}

// ────────────────────────────────────────────────────── 插件

function textOf(v) { return [{ type: 'text', text: v && v.text ? v.text : JSON.stringify(v) }]; }

export function applyLegacy(ctx, config) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) };
  const log = (m) => { try { ctx.logger?.info?.(`[memory-policy] ${m}`); } catch { /* ignore */ } };
  ensureDirs();

  /** 身份只从 dsh-admin-gate 的 sessionSettings 读，不自存。 */
  const identityOf = (agentId) => {
    try {
      const svc = ctx.get?.('sessionSettings');
      if (!svc || typeof svc.get !== 'function') return 'unknown';
      return String(svc.get(String(agentId || ''), 'identity', 'unknown') || 'unknown');
    } catch { return 'unknown'; }
  };

  const defStatus = {
    name: 'memory_status',
    description: 'Show which memory tier this session falls under (manager = compress, worker = discard), plus tombstone usage.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute(_args, exec) {
      const agentId = String((exec && exec.agent && exec.agent.id) || '');
      const identity = identityOf(agentId);
      const tier = tierOf(identity);
      const tombs = loadTombstones();
      const blocks = loadBlocks();
      return {
        ok: true, identity, tier, action: decideAtThreshold(identity),
        tombstones: tombs.length, limit: cfg.tombstoneLimit, blocks: blocks.length,
        text: `身份=${identity} 档=${tier} 阈值动作=${decideAtThreshold(identity)}；`
          + `墓碑 ${tombs.length}/${cfg.tombstoneLimit} 条，可重载块 ${blocks.length} 个（查询分页 ${cfg.pageSize}/页）`,
      };
    },
  };

  const defQuery = {
    name: 'memory_query',
    description: 'Page through tombstone indexes. Returns index entries only (default 10 per page); fetch a body with memory_recall.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        page: { type: 'number', description: 'Page number, default 1.' },
        size: { type: 'number', description: 'Page size, default 10, max 50.' },
      },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute(args) {
      const r = paginate(loadTombstones(), args && args.page, (args && args.size) || cfg.pageSize);
      const lines = [`第 ${r.page} 页（${r.items.length}/${r.total}${r.hasMore ? '，还有更多' : ''}）：`];
      for (const it of r.items) lines.push(`- ${it.id} [${it.type}] ${it.tokens}t ${it.oneLine}`);
      if (!r.items.length) lines.push('- （空）');
      return { ok: true, ...r, text: lines.join('\n') };
    },
  };

  const defRecall = {
    name: 'memory_recall',
    description: 'Read one evicted block body by id, and mark it as used so the next reorganize puts it back in its original place. Bodies over recallMaxTokens are refused.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { id: { type: 'string', description: 'Block id from memory_query.' } },
      required: ['id'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute(args) {
      const id = String((args && args.id) || '').trim();
      const got = recallBlock(id);
      const body = got ? got.text : loadBody(id);
      if (body === null) return { ok: false, text: `没有这条墓碑正文：${id}` };
      const tokens = estimateTokens(body);
      if (tokens > cfg.recallMaxTokens) {
        return {
          ok: false, id, tokens, limit: cfg.recallMaxTokens,
          text: `正文 ${tokens} token 超过单次预算 ${cfg.recallMaxTokens}，拒绝回填；请分段读或先收纳`,
        };
      }
      return { ok: true, id, body, tokens, index: got ? got.index : undefined, text: body };
    },
  };

  for (const def of [defStatus, defQuery, defRecall]) {
    ctx.effect(() => ctx.tools.register(def), `dsh-memory-policy: ${def.name}`);
  }
  log('tools registered: memory_status, memory_query, memory_recall');
}

/**
 * 事件循环修复（2026-12-23）：墓碑/块全文件读写与逐字符 token 估算全部放入
 * 持久 worker。主线程只保存工具描述并 await RPC，不再同步读盘或整文件重写。
 */
function createPolicyWorker(config) {
  let worker = null;
  let seq = 0;
  const pending = new Map();
  const failAll = (err) => {
    const error = err instanceof Error ? err : new Error(String(err || 'memory-policy worker stopped'));
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };
  function ensure() {
    if (worker) return worker;
    worker = new Worker(new URL('./lib/policy-worker.js', import.meta.url), {
      workerData: { config: config || {} },
    });
    worker.on('message', (msg) => {
      const p = pending.get(msg && msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    worker.on('error', (err) => { failAll(err); worker = null; });
    worker.on('exit', (code) => { failAll(new Error(`memory-policy worker exited ${code}`)); worker = null; });
    return worker;
  }
  return {
    call(name, args, exec) {
      const target = ensure();
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { target.postMessage({ id, name, args, agentId: String(exec?.agent?.id || '') }); }
        catch (err) { pending.delete(id); reject(err); }
      });
    },
    dispose() {
      const w = worker;
      worker = null;
      failAll(new Error('memory-policy worker disposed'));
      return w ? w.terminate() : Promise.resolve();
    },
  };
}

export function apply(ctx, config) {
  // 仅在主线程收集工具描述；旧实现里的同步建目录只发生这一次。execute 被下面替换。
  const defs = [];
  applyLegacy({
    tools: { register(def) { defs.push(def); return () => {}; } },
    effect(fn) { return fn(); },
    logger: { info() {} },
  }, config);
  const runtime = createPolicyWorker(config);
  for (const def of defs) {
    const wrapped = {
      ...def,
      async execute(args, exec) {
        return runtime.call(def.name, args || {}, exec);
      },
    };
    ctx.effect(() => ctx.tools.register(wrapped), `dsh-memory-policy: ${def.name}`);
  }
  ctx.effect(() => () => runtime.dispose(), 'dsh-memory-policy: blocking io worker');
}
