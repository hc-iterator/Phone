/**
 * dsh-task-memory —— 任务级记忆压缩（A 阶段）
 * ===========================================================================
 * 核心想法（用户定的构想）：**任务本身就是压缩边界**。AI 自己开任务、关任务，
 * 关任务那一刻把过程压成一张「保留卡」，过程原文写外部日志、上下文里只留卡 + 指针。
 *
 * 三层保留卡（缺一不可）：
 *   1. 事实性结果 result      —— 最终命令/配置/路径/版本/验证结果
 *   2. 失败教训   lessons     —— 现象 → 原因 → 修复 → 下次先查什么
 *   3. 关键事实   keyFacts    —— 自写代码/配置/决策/约束
 * 外加：未决问题 openQuestions + **外部原文指针 pointers**（否则无法复现、无法交接）。
 *
 * 分层：L0 微型 / L1 子任务 / L2 大任务 / L3 项目。
 *   父任务只保存**子卡 id + 指针**，绝不重复子任务细节（避免"摘要的摘要"递归失真）。
 *
 * 存储：
 *   %DSH_HOME%\task-memory\tasks\<id>.json    保留卡
 *   %DSH_HOME%\task-memory\raw\<id>.jsonl     过程原文（工具调用序列）
 *   %DSH_HOME%\task-memory\index.json         墓碑一行索引（不是占位符）
 *
 * A 阶段不做：自动换出（60/70/80%）、召回预算/冷却/LRU 的完整实现、KV cache 分区。
 * 这里只做：任务边界、卡、指针、recall、注入、门控、pin（换出时的保护）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';

export const name = '@local/dsh-task-memory';
export const inject = ['tools'];

// ── 插件页配置（Config schema）：镜像 DEFAULT_CONFIG，键与默认值逐项一致 ──────
// 工作区插件不在 dsh 的 node_modules 里，裸包名 @deepseek-ai/schemastery 解析不到，
// 所以按 dsh 安装位置用绝对 file:// 动态导入；解析失败就退化成"没有 schema"（插件照常运行）。
const __schema = await (async () => {
  const appData = process.env.APPDATA || '';
  if (!appData) return null;
  const file = appData + '/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/schemastery/lib/index.mjs';
  try { return (await import('file:///' + file.replace(/\\/g, '/'))).default; } catch { return null; }
})();
export const Config = __schema ? __schema.object({
  requireActiveTask: __schema.boolean().default(false)
    .description('任务门控：打开后没开任务就不许调用非 task_* 的工具。'),
  maxClosedCards: __schema.number().default(5)
    .description('注入上下文里最多带几张已关闭的任务卡。'),
  cardMaxTokens: __schema.number().default(200)
    .description('单张任务卡的 token 上限（估算值），超出的部分会被裁掉。'),
  exemptTtlSec: __schema.number().default(60)
    .description('单次豁免的有效期（秒）：到期即作废，不能续期。'),
  recallMaxTokens: __schema.number().default(400)
    .description('单次回填（task_recall）最多带回多少 token；超预算会被拒绝，需要缩小 rawLimit 分段读。'),
  recallCooldownSec: __schema.number().default(60)
    .description('同一块多少秒内不许重复读回，防止反复回填把上下文刷爆。'),
  contextBudgetTokens: __schema.number().default(200000)
    .description('估算上下文占用比例用的预算（token）。拿不到 token-meter 时，按本进程累计 tokens 除以它，得到 60%/70%/80% 触发。'),
  rawDigestChars: __schema.number().default(200)
    .description('原文日志里每条参数摘要保留的字符上限。'),
}) : undefined;

export const DEFAULT_CONFIG = {
  // 门控默认**关**：打开后没开任务就不许调非 task_* 工具。
  requireActiveTask: false,
  // 注入里最多带几张已关闭卡
  maxClosedCards: 5,
  // 一条卡最多多少 token（估算）
  cardMaxTokens: 200,
  // 单次豁免的有效期（秒），到期即作废，不能续期
  exemptTtlSec: 60,
  // 单次回填（task_recall）最多带回多少 token；超了直接拒绝
  recallMaxTokens: 400,
  // 同一块多久内不许重复读回（秒）
  recallCooldownSec: 60,
  // 估算占用比例用的预算；拿不到 token-meter 时按累计 tokens / 这个值
  contextBudgetTokens: 200000,
  // 原文日志每条参数摘要的字符上限
  rawDigestChars: 200,
};

const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const ROOT = path.join(HOME, 'task-memory');
const TASK_DIR = path.join(ROOT, 'tasks');
const RAW_DIR = path.join(ROOT, 'raw');
const INDEX_FILE = path.join(ROOT, 'index.json');

export const LEVELS = ['L0', 'L1', 'L2', 'L3'];
/** 每层的卡预算（token 估算）；L3 也封顶 200，卡比过程还大就没意义。 */
const LEVEL_BUDGET = { L0: 120, L1: 160, L2: 200, L3: 200 };

// ────────────────────────────────────────────────────────────── 基础工具

/** 粗略 token 估算：中日韩字符按 1 token/字，其它按 4 字符/token。 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if ((c >= 0x3000 && c <= 0x303f) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}

/** 把 levels 的各种写法（'l2' / 2 / 'L2'）归一，非法返回 null。 */
export function normalizeLevel(level) {
  if (level === undefined || level === null || level === '') return 'L1';
  const s = String(level).toUpperCase().replace(/^LEVEL/, 'L');
  const v = s.startsWith('L') ? s : 'L' + s;
  return LEVELS.includes(v) ? v : null;
}

/** lessons 允许字符串数组，也允许 { symptom, cause, fix, nextCheck }。 */
export function normalizeLessons(lessons) {
  if (!Array.isArray(lessons)) return [];
  const out = [];
  for (const item of lessons) {
    if (typeof item === 'string') {
      const s = item.trim();
      if (s) out.push(s);
    } else if (item && typeof item === 'object') {
      const parts = [
        item.symptom ? String(item.symptom).trim() : '',
        item.cause ? '原因：' + String(item.cause).trim() : '',
        item.fix ? '修复：' + String(item.fix).trim() : '',
        item.nextCheck ? '下次先查：' + String(item.nextCheck).trim() : '',
      ].filter(Boolean);
      if (parts.length) out.push(parts.join(' → '));
    }
  }
  return out;
}

function asStringList(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) {
    return value.split('\n').map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function ensureDirs() {
  fs.mkdirSync(TASK_DIR, { recursive: true });
  fs.mkdirSync(RAW_DIR, { recursive: true });
}

// ────────────────────────────────────────────────────────────── 卡

/** 卡片正文（用于 token 估算与最终落盘）。 */
export function cardText(card) {
  if (!card || !card.card) return '';
  const c = card.card;
  return [
    card.goal,
    c.result,
    ...(c.lessons || []),
    ...(c.keyFacts || []),
    ...(c.openQuestions || []),
  ].filter(Boolean).join('\n');
}

export function cardTokens(card) {
  return estimateTokens(cardText(card));
}

/**
 * 按预算裁剪卡片。
 * 顺序：先砍未决问题 → 再压缩教训到一行 → 最后截断结果。
 * **keyFacts 永远不动**（它是"关键性事实"，属于永不换出的那类）。
 */
export function enforceBudget(card, maxTokens) {
  const limit = Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 200;
  let out = JSON.parse(JSON.stringify(card));
  let changed = false;
  const over = () => cardTokens(out) > limit;

  while (over() && out.card.openQuestions.length > 1) { out.card.openQuestions.pop(); changed = true; }
  if (over() && out.card.openQuestions.length === 1) { out.card.openQuestions = []; changed = true; }

  let guard = 0;
  while (over() && out.card.lessons.length > 0 && guard < 64) {
    guard += 1;
    changed = true;
    const longest = out.card.lessons.reduce((a, b) => (a.length >= b.length ? a : b), '');
    const idx = out.card.lessons.indexOf(longest);
    if (longest.length <= 40) { out.card.lessons.splice(idx, 1); continue; }
    out.card.lessons[idx] = longest.slice(0, Math.max(40, Math.floor(longest.length / 2))) + '…';
  }

  guard = 0;
  while (over() && out.card.result.length > 20 && guard < 64) {
    guard += 1;
    changed = true;
    out.card.result = out.card.result.slice(0, Math.max(20, Math.floor(out.card.result.length * 0.7))) + '…';
  }

  out.tokens = { card: cardTokens(out) };
  // truncated = "裁过"，不是"裁完还超"：裁完一定 ≤ 预算。
  out.truncated = changed;
  return out;
}

/** 一张卡的一行摘要（墓碑用；不含换行）。 */
export function oneLine(card) {
  const c = (card && card.card) || {};
  const head = String(c.result || card.goal || '').replace(/\s+/g, ' ').trim();
  const cut = head.length > 60 ? head.slice(0, 60) + '…' : head;
  return `${card.id} [${card.level}] ${cardTokens(card)}t ${cut}`;
}

// ────────────────────────────────────────────────────────────── 存储

export function taskFile(id) { return path.join(TASK_DIR, `${id}.json`); }
export function rawFile(id) { return path.join(RAW_DIR, `${id}.jsonl`); }

export function saveCard(card) {
  ensureDirs();
  writeAtomic(taskFile(card.id), JSON.stringify(card, null, 2));
  CARD_CACHE.delete(path.basename(taskFile(card.id)));
  return card;
}

export function loadCard(id) {
  if (!id) return null;
  return readJson(taskFile(String(id)), null);
}

export function appendRaw(id, entry) {
  if (!id || !entry) return;
  ensureDirs();
  fs.appendFileSync(rawFile(id), JSON.stringify(entry) + '\n', 'utf8');
}

export function readRaw(id, limit = 20) {
  try {
    const lines = fs.readFileSync(rawFile(id), 'utf8').split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, limit)).map((l) => readJsonLine(l));
  } catch { return []; }
}

function readJsonLine(line) {
  try { return JSON.parse(line); } catch { return { raw: line }; }
}

export function rawCount(id) {
  try { return fs.readFileSync(rawFile(id), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; }
}

export function loadIndex() {
  const v = readJson(INDEX_FILE, []);
  return Array.isArray(v) ? v : [];
}

export function saveIndex(entries) {
  ensureDirs();
  writeAtomic(INDEX_FILE, JSON.stringify(entries, null, 2));
}

/** 墓碑：一条**一行**索引（id + 类型 + token 数 + 摘要 + 指针）。 */
export function upsertIndex(card) {
  const entries = loadIndex().filter((e) => e.id !== card.id);
  entries.push({
    id: card.id,
    kind: 'task-card',
    level: card.level,
    status: card.status,
    tokens: cardTokens(card),
    summary: oneLine(card),
    pointer: path.relative(HOME, taskFile(card.id)).split(path.sep).join('/'),
    openedAt: card.openedAt,
    closedAt: card.closedAt,
    pinned: card.pinned === true,
  });
  saveIndex(entries);
  return entries;
}

export function removeFromIndex(id) {
  const entries = loadIndex().filter((e) => e.id !== id);
  saveIndex(entries);
  return entries;
}

/** 扫盘：某个会话里还开着的任务（取最深的一个，即最后打开的）。 */
// 每张卡按 mtime+size 缓存解析结果：原先每次 pre-execute / prompt 都要把全部卡
// readFileSync+JSON.parse 一遍。目录仍扫，但未变的文件不再读内容。
const CARD_CACHE = new Map(); // fileName -> { mtimeMs, size, card }
function readAllCards() {
  let names = [];
  try { names = fs.readdirSync(TASK_DIR).filter((n) => n.endsWith('.json')); } catch { return []; }
  const alive = new Set(names);
  for (const k of CARD_CACHE.keys()) if (!alive.has(k)) CARD_CACHE.delete(k);
  const cards = [];
  for (const n of names) {
    const file = path.join(TASK_DIR, n);
    let st;
    try { st = fs.statSync(file); } catch { CARD_CACHE.delete(n); continue; }
    const hit = CARD_CACHE.get(n);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      if (hit.card) cards.push(hit.card);
      continue;
    }
    const card = readJson(file, null);
    CARD_CACHE.set(n, { mtimeMs: st.mtimeMs, size: st.size, card });
    if (card) cards.push(card);
  }
  return cards;
}

export function findOpenTask(sessionId) {
  const cards = readAllCards();
  const open = [];
  for (const card of cards) {
    if (!card || card.status !== 'open') continue;
    if (sessionId && card.sessionId !== sessionId) continue;
    open.push(card);
  }
  if (open.length === 0) return null;
  open.sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)));
  return open[open.length - 1];
}

export function listCards({ limit = 10 } = {}) {
  const cards = readAllCards();
  cards.sort((a, b) => String(b.closedAt || b.openedAt).localeCompare(String(a.closedAt || a.openedAt)));
  return cards.slice(0, Math.max(1, limit));
}

// ────────────────────────────────────────────────────────────── 注入

/** 哪些卡会被渲染：活跃任务 + 最近 N 张关闭卡；**pinned 的不会被挤掉**。 */
export function selectRendered(openTask, closedCards, maxClosedCards = 5) {
  const pinned = closedCards.filter((c) => c.pinned === true);
  const rest = closedCards.filter((c) => c.pinned !== true);
  const keepRest = Math.max(0, maxClosedCards - pinned.length);
  const chosen = pinned.concat(rest.slice(0, keepRest));
  chosen.sort((a, b) => String(b.closedAt || '').localeCompare(String(a.closedAt || '')));
  return { open: openTask, closed: chosen, dropped: closedCards.length - chosen.length };
}

/** 渲染给系统提示的文本。头部是固定字符串（前缀稳定），只随卡变化而变化。 */
export function renderBlock({ openTask, closedCards, keyFacts = [], maxClosedCards = 5 }) {
  // 换出的卡只留墓碑索引；未换出的卡保留一行摘要。**任何情况下都不渲染过程原文。**
  const live = closedCards.filter((c) => c.evicted !== true);
  const tombs = closedCards.filter((c) => c.evicted === true);
  const { closed, dropped } = selectRendered(openTask, live, maxClosedCards);
  const lines = ['## 任务记忆（task-memory）'];
  if (openTask) {
    lines.push(`- 活跃任务：${openTask.id} [${openTask.level}] ${String(openTask.goal || '').slice(0, 60)}`);
    lines.push('  - 收口时用 task_close 写保留卡（结果/教训/关键事实/未决）；过程会自动留在 raw 日志里。');
  } else {
    lines.push('- 活跃任务：无（任务边界是压缩单元：开始一段工作时先 task_open）');
  }
  if (closed.length) {
    lines.push(`- 已关闭（${closed.length}${dropped > 0 ? '/' + (closed.length + dropped) : ''}）：`);
    for (const c of closed) lines.push(`  - ${oneLine(c)}${c.pinned ? ' 📌' : ''} → task_recall("${c.id}")`);
  }
  if (tombs.length) {
    lines.push(`- 墓碑（过程已换出，共 ${tombs.length} 条，只留索引）：`);
    for (const t of tombs) {
      const tomb = tombstoneOf(t);
      lines.push(`  - [${tomb.type}] ${tomb.blockId} ${tomb.tokens}t ${tomb.oneLine} → ${tomb.pointer}（task_recall 读回）`);
    }
  }
  if (keyFacts.length) {
    lines.push('- 关键事实：');
    for (const f of keyFacts.slice(0, 5)) lines.push(`  - ${f}`);
  }
  return lines.join('\n');
}

// ────────────────────────────────────────────────────── 换出 / 回填 / 触发
//
// 状态机：
//   closed(卡在) ──触发 60%──▶ candidate（只在日志里标记，不动上下文）
//                        └─触发 70%──▶ evicted（写墓碑，上下文只剩索引）
//                        └─触发 80%──▶ force：所有未 pin 的卡全部换出
//   evicted ⇄ recall（带预算 400t / 冷却 60s；pinned 永不换出）
//
// 占用比例：优先问 token-meter（若将来暴露服务），拿不到就用本进程累计 tokens 估算。

export const TRIGGER_THRESHOLDS = { candidate: 0.6, evict: 0.7, force: 0.8 };

/** 按占用比例给一个触发级别。 */
export function triggerLevel(ratio, thresholds = TRIGGER_THRESHOLDS) {
  const r = Number(ratio);
  if (!Number.isFinite(r) || r <= 0) return 'none';
  if (r >= thresholds.force) return 'force';
  if (r >= thresholds.evict) return 'evict';
  if (r >= thresholds.candidate) return 'candidate';
  return 'none';
}

/** 墓碑记录：块 ID / 类型 / token 数 / 一行索引 / 原文指针。 */
export function tombstoneOf(card) {
  return {
    id: card.id,
    kind: 'tombstone',
    blockId: card.id,
    type: 'process',
    tokens: cardTokens(card),
    level: card.level,
    oneLine: oneLine(card),
    pointer: 'task-memory/raw/' + card.id + '.jsonl',
  };
}

/** 把一张卡标记为已换出（过程移出工作集），并写墓碑索引。返回墓碑记录。 */
export function evictCard(card, { now = Date.now() } = {}) {
  if (card.pinned === true) return null;
  card.evicted = true;
  card.evictedAt = new Date(now).toISOString();
  saveCard(card);
  const tomb = tombstoneOf(card);
  const entries = loadIndex().filter((e) => e.id !== card.id);
  entries.push({ ...tomb, pointer: tomb.pointer, openedAt: card.openedAt, closedAt: card.closedAt, pinned: false });
  saveIndex(entries);
  return tomb;
}

/** 按比例执行换出：返回 { level, evicted: [id…] }。 */
export function applyEvictionRatio(ratio, { limit = 50, now = Date.now() } = {}) {
  const level = triggerLevel(ratio);
  if (level !== 'evict' && level !== 'force') return { level, evicted: [] };
  const cards = listCards({ limit }).filter((c) => c.status === 'closed' && c.evicted !== true && c.pinned !== true);
  // 70%：只换出「超出渲染窗口」的那些（最旧的先走）；80%：全部换出。
  const victims = level === 'force' ? cards : cards.slice(Math.max(0, cards.length - 3));
  const evicted = [];
  for (const c of victims) {
    const t = evictCard(c, { now });
    if (t) evicted.push(t.id);
  }
  return { level, evicted };
}

// 回填：预算 + 冷却
const RECALL_STATE = new Map();       // id → 上次读回的毫秒时间戳
export function resetRecallState() { RECALL_STATE.clear(); }

export function recallCooldownRemain(id, { cooldownSec = 60, now = Date.now() } = {}) {
  const last = RECALL_STATE.get(String(id));
  if (!last) return 0;
  const remain = cooldownSec * 1000 - (now - last);
  return remain > 0 ? Math.ceil(remain / 1000) : 0;
}

/** 拼出读回文本（卡 + 可选原文），不做预算判断。 */
export function recallTextFor(id, rawLimit = 0, rawOut = null) {
  const card = loadCard(id);
  if (!card) return null;
  const lines = [
    `${card.id} [${card.level}] ${card.status}${card.evicted ? '/evicted' : ''} ${cardTokens(card)}t`,
    `目标：${card.goal}`,
    card.card.result ? `结果：${card.card.result}` : '结果：（空）',
    card.card.lessons.length ? '教训：\n' + card.card.lessons.map((x) => '  - ' + x).join('\n') : '教训：无',
    card.card.keyFacts.length ? '关键事实：\n' + card.card.keyFacts.map((x) => '  - ' + x).join('\n') : '关键事实：无',
    card.card.openQuestions.length ? '未决：\n' + card.card.openQuestions.map((x) => '  - ' + x).join('\n') : '未决：无',
    card.card.pointers.length ? '指针：' + card.card.pointers.map((p) => p.path + (p.lines ? `（${p.lines} 行）` : '')).join(', ') : '指针：无',
  ];
  const n = Math.min(50, Math.max(0, Number(rawLimit) || 0));
  if (n > 0) {
    const raw = readRaw(id, n);
    if (rawOut && typeof rawOut === 'object') rawOut.raw = raw;
    lines.push(`原文最后 ${raw.length} 条：`);
    for (const r of raw) lines.push('  ' + JSON.stringify(r).slice(0, 160));
  }
  return lines.join('\n');
}

/** 带预算与冷却的读回。超预算/冷却中/没有卡都返回 {ok:false, reason}。 */
export function recallWithBudget(id, { rawLimit = 0, maxTokens = 400, cooldownSec = 60, now = Date.now() } = {}) {
  const key = String(id || '').trim();
  if (!key) return { ok: false, reason: 'id 不能为空' };
  const cd = recallCooldownRemain(key, { cooldownSec, now });
  if (cd > 0) return { ok: false, reason: `该块冷却中，还剩 ${cd}s（同一块 ${cooldownSec}s 内不重复读回）` };
  const rawOut = {};
  const text = recallTextFor(key, rawLimit, rawOut);
  if (text === null) return { ok: false, reason: `没有这张卡：${key}` };
  const tokens = estimateTokens(text);
  if (tokens > maxTokens) {
    return { ok: false, reason: `超出单次回填预算（${tokens}t > ${maxTokens}t）：把 rawLimit 调小，或分几次读` };
  }
  RECALL_STATE.set(key, now);
  return { ok: true, text, tokens, card: loadCard(key), raw: rawOut.raw || [] };
}

// 占用比例：token-meter 没暴露服务，就用本进程累计 tokens 估。
const USAGE = { tokens: 0 };
export function noteUsage(tokens) { USAGE.tokens += Math.max(0, Number(tokens) || 0); }
export function resetUsage() { USAGE.tokens = 0; }
export function usageRatio(budgetTokens = 200000) {
  const b = Number(budgetTokens) > 0 ? Number(budgetTokens) : 200000;
  return Math.min(1, USAGE.tokens / b);
}

// ────────────────────────────────────────────────────────────── 门控

/** 危险操作清单（装卸插件/起停进程/重启/删数据）：豁免一律无效，必须走官方审批。 */
export const DANGEROUS_TOOLS = new Set([
  'plugin_manager', 'plugin_load', 'plugin_unload',
  'dsh_restart', 'dsh_restart_commit',
  'gui_launch', 'gui_close',
  'session_trash', 'session_gc_apply', 'blank_reaper',
]);

const DANGEROUS_COMMAND = /\b(rm\s+-rf|rm\s+-fr|Remove-Item\b[^\n]*-Recurse|rd\s+\/s|del\s+\/f|del\s+\/q|mkfs|format\s+[a-zA-Z]:|shutdown|Stop-Process)\b/i;

/**
 * 判定一次调用是否属于"危险操作"，返回命中的类别（字符串），否则 null。
 * 只看工具名与参数，不做任何副作用。
 */
export function classifyDangerous(toolName, args, { home = HOME } = {}) {
  const n = String(toolName || '');
  if (DANGEROUS_TOOLS.has(n)) return 'dangerous-tool:' + n;

  const a = (args && typeof args === 'object') ? args : {};
  if (n === 'pwsh' || n === 'bash' || n === 'powershell' || n === 'sh') {
    const cmd = String(a.command || a.script || '');
    if (DANGEROUS_COMMAND.test(cmd)) return 'dangerous-command';
  }
  const fp = a.file_path || a.path || a.target;
  if ((n === 'write' || n === 'edit' || n === 'multiedit' || n === 'apply_patch') && typeof fp === 'string' && fp) {
    const norm = path.resolve(fp);
    if (home && (norm === home || norm.startsWith(home + path.sep))) return 'write-outside-workspace:DSH_HOME';
    const cwd = process.cwd();
    if (!norm.startsWith(cwd + path.sep) && norm !== cwd) return 'write-outside-workspace';
  }
  return null;
}

// ────────────────────────────────────────────────────────────── 单次豁免

/**
 * 豁免状态机（严格）：
 *
 *   grant（未消费、未过期）──首次命中同一会话+同一工具──▶ consumed（终态，不能再用）
 *        └──超过 TTL──▶ expired（终态）
 *        └──命中危险操作──▶ 拒绝（不改状态，另记一条 deny 台账）
 *
 * 一次一用 = 每次消费都是一个新 id；不能续期、不能批量、不能跨会话。
 * id 只在本进程内存里（TTL 默认 60 秒，重启即失效），但**台账永久落盘**。
 */
const EXEMPTIONS = new Map();   // id → record

export function resetExemptions() { EXEMPTIONS.clear(); }

export function createExemption({ reason, toolName = null, sessionId, ttlSec = 60, now = Date.now() }) {
  const r = String(reason || '').trim();
  if (!r) return { ok: false, error: 'reason 不能为空：写清为什么要豁免' };
  const ttl = Number(ttlSec) > 0 ? Number(ttlSec) : 60;
  const id = 'ex-' + now.toString(36) + '-' + randomUUID().slice(0, 6);
  const record = {
    id, sessionId: String(sessionId || ''), reason: r,
    toolName: toolName ? String(toolName) : null,
    createdAt: now, expiresAt: now + ttl * 1000,
    consumedAt: null, consumedTool: null,
  };
  EXEMPTIONS.set(id, record);
  return { ok: true, record };
}

/** 找出可用的豁免：同会话、未消费、未过期、工具名匹配（没限定工具则任意工具）。 */
export function pickExemption({ sessionId, toolName, now = Date.now() }) {
  for (const rec of EXEMPTIONS.values()) {
    if (rec.consumedAt !== null) continue;
    if (now >= rec.expiresAt) continue;
    if (rec.sessionId !== String(sessionId || '')) continue;
    if (rec.toolName !== null && rec.toolName !== String(toolName)) continue;
    return rec;
  }
  return null;
}

/** 消费（一次性）：标记后即终态。 */
export function consumeExemption(record, { toolName, now = Date.now() }) {
  if (!record || record.consumedAt !== null) return null;
  record.consumedAt = now;
  record.consumedTool = String(toolName || '');
  return record;
}

/** 当前会话还没用掉的豁免（含剩余秒数），给 taskmem_list 用。 */
export function liveExemptions(sessionId, now = Date.now()) {
  const out = [];
  for (const rec of EXEMPTIONS.values()) {
    if (rec.consumedAt !== null) continue;
    if (rec.sessionId !== String(sessionId || '')) continue;
    const remainMs = rec.expiresAt - now;
    if (remainMs <= 0) continue;
    out.push({ id: rec.id, toolName: rec.toolName, reason: rec.reason, remainSec: Math.floor(remainMs / 1000) });
  }
  return out.sort((a, b) => b.remainSec - a.remainSec);
}

export const EXEMPTION_LEDGER = path.join(ROOT, 'exemptions.jsonl');

/** 台账：只追加，永不改写。字段固定 {at, sessionId, id, reason, toolName, consumedAt, consumedTool}。 */
export function appendLedger(row) {
  ensureDirs();
  const line = JSON.stringify({
    at: row.at || new Date().toISOString(),
    kind: row.kind || 'grant',
    sessionId: row.sessionId || '',
    id: row.id || '',
    reason: row.reason || '',
    toolName: row.toolName === undefined ? null : row.toolName,
    consumedAt: row.consumedAt === undefined ? null : row.consumedAt,
    consumedTool: row.consumedTool === undefined ? null : row.consumedTool,
  });
  fs.appendFileSync(EXEMPTION_LEDGER, line + '\n', 'utf8');
  return line;
}

export function readLedger() {
  try {
    return fs.readFileSync(EXEMPTION_LEDGER, 'utf8').split('\n').filter(Boolean).map((l) => readJsonLine(l));
  } catch { return []; }
}

/** 门控判定：返回拒绝理由字符串，或 null 表示放行。 */
export function gateDeny(config, hasActive, toolName) {
  if (!config || config.requireActiveTask !== true) return null;
  const n = String(toolName || '');
  if (n.startsWith('task_')) return null;
  if (hasActive) return null;
  return '当前没有活跃任务：先 task_open，或 task_exempt 申请单次豁免。';
}

// ────────────────────────────────────────────────────────────── 工具

function text(value) { return [{ type: 'text', text: value }]; }

function buildTools(cfg, log) {
  const defOpen = {
    name: 'task_open',
    description: 'Open a task boundary. Work until task_close is compressed into one retention card, while the raw process goes to an external log.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        goal: { type: 'string', description: 'One line: what this task must achieve.' },
        level: {
          type: 'string', enum: LEVELS,
          description: 'L0 single build/log check, L1 subtask, L2 large task, L3 project. Defaults to L1.',
        },
        scope: { type: 'string', description: 'Optional: files, modules or services this task covers.' },
      },
      required: ['goal'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => text(v && v.text ? v.text : JSON.stringify(v)) },
    async execute(args, exec) {
      const goal = String((args && args.goal) || '').trim();
      if (!goal) return { ok: false, text: 'goal 不能为空' };
      const level = normalizeLevel(args && args.level);
      if (!level) return { ok: false, text: 'level 只能是 L0/L1/L2/L3' };
      const sessionId = String((exec && exec.agent && exec.agent.id) || '');
      const parent = findOpenTask(sessionId);
      const id = 'tm-' + Date.now().toString(36) + '-' + randomUUID().slice(0, 6);
      const card = {
        id, kind: 'task-card', level, goal,
        scope: args && args.scope ? String(args.scope) : '',
        sessionId,
        parentId: parent ? parent.id : null,
        childIds: [],
        status: 'open',
        openedAt: new Date().toISOString(),
        closedAt: null,
        card: { result: '', lessons: [], keyFacts: [], openQuestions: [], pointers: [] },
        tokens: { card: 0 },
        pinned: false,
      };
      ensureDirs();
      saveCard(card);
      if (parent) {
        // 父任务只记"有个子任务"这个事实，不复制子任务内容。
        parent.childIds = Array.isArray(parent.childIds) ? parent.childIds : [];
        if (!parent.childIds.includes(id)) parent.childIds.push(id);
        saveCard(parent);
      }
      log(`task_open ${id} ${level} session=${sessionId} parent=${card.parentId || '-'}`);
      return {
        ok: true, id, level, parentId: card.parentId, goal,
        text: `已开任务 ${id}（${level}${card.parentId ? '，父任务 ' + card.parentId : ''}）\n目标：${goal}\n收口时用 task_close；过程会写 raw/${id}.jsonl。`,
      };
    },
  };

  const defClose = {
    name: 'task_close',
    description: 'Close the active task and write its retention card: factual result, failure lessons, key facts and open questions. The card replaces the process in context.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        result: { type: 'string', description: 'Factual outcome: final command, config, path, version and what actually verified it.' },
        lessons: {
          type: 'array', items: { type: 'string' },
          description: 'One line per failure: symptom → cause → fix → what to check first next time.',
        },
        keyFacts: {
          type: 'array', items: { type: 'string' },
          description: 'Code/config/decision/constraint written or relied on here. These are pinned and never trimmed.',
        },
        openQuestions: {
          type: 'array', items: { type: 'string' },
          description: 'Unresolved items the next task must pick up.',
        },
      },
      required: ['result'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => text(v && v.text ? v.text : JSON.stringify(v)) },
    async execute(args, exec) {
      const sessionId = String((exec && exec.agent && exec.agent.id) || '');
      const openTask = findOpenTask(sessionId);
      if (!openTask) return { ok: false, text: '没有活跃任务可关闭（先 task_open）' };
      const result = String((args && args.result) || '').trim();
      if (!result) return { ok: false, text: 'result 不能为空：卡里必须有事实性结果' };
      const level = openTask.level;
      const budget = Math.min(LEVEL_BUDGET[level] || 200, Number(cfg.cardMaxTokens) || 200);
      const filled = {
        ...openTask,
        status: 'closed',
        closedAt: new Date().toISOString(),
        card: {
          result,
          lessons: normalizeLessons(args && args.lessons),
          keyFacts: asStringList(args && args.keyFacts),
          openQuestions: asStringList(args && args.openQuestions),
          pointers: [{
            kind: 'raw',
            path: 'task-memory/raw/' + openTask.id + '.jsonl',
            lines: rawCount(openTask.id),
          }],
        },
      };
      const trimmed = enforceBudget(filled, budget);
      trimmed.childIds = openTask.childIds || [];
      saveCard(trimmed);
      upsertIndex(trimmed);
      // 换出：卡一落盘，过程就离开工作集（上下文只留卡 + 墓碑索引）。
      const tomb = evictCard(trimmed);
      // 自动触发：60% 只记候选，70% 换出，80% 强制换出。
      const trigger = applyEvictionRatio(usageRatio(cfg.contextBudgetTokens));
      log(`task_close ${trimmed.id} ${level} tokens=${trimmed.tokens.card} truncated=${trimmed.truncated === true} tomb=${tomb ? 'yes' : 'no'} trigger=${trigger.level}`);
      return {
        ok: true, id: trimmed.id, level, tokens: trimmed.tokens, truncated: trimmed.truncated === true,
        pointer: trimmed.card.pointers[0].path, evicted: tomb !== null, trigger: trigger.level,
        text: [
          `已关闭 ${trimmed.id}（${level}），卡 ${trimmed.tokens.card}t${trimmed.truncated ? '（超预算已裁）' : ''}`,
          `结果：${trimmed.card.result.slice(0, 120)}`,
          trimmed.card.lessons.length ? `教训 ${trimmed.card.lessons.length} 条` : '',
          trimmed.card.keyFacts.length ? `关键事实 ${trimmed.card.keyFacts.length} 条（已 pin）` : '',
          trimmed.card.openQuestions.length ? `未决 ${trimmed.card.openQuestions.length} 条` : '',
          `原文：${trimmed.card.pointers[0].path}（${trimmed.card.pointers[0].lines} 行）· 读回用 task_recall("${trimmed.id}")`,
          tomb ? `已换出：过程移出工作集，只留墓碑（${tomb.blockId} ${tomb.tokens}t）；读回有 400t 预算、60s 冷却` : '（pinned，未换出）',
          trigger.level !== 'none' ? `上下文占用触发：${trigger.level}（本轮换出 ${trigger.evicted.length} 张）` : '',
        ].filter(Boolean).join('\n'),
      };
    },
  };

  const defList = {
    name: 'taskmem_list',
    description: 'List the active task and recent closed cards with their one-line index, token estimate and pointer.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { limit: { type: 'number', description: 'How many closed cards to show, default 5, max 20.' } },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => text(v && v.text ? v.text : JSON.stringify(v)) },
    async execute(args, exec) {
      const limit = Math.min(20, Math.max(1, Number((args && args.limit) || 5)));
      const sessionId = String((exec && exec.agent && exec.agent.id) || '');
      const openTask = findOpenTask(sessionId);
      const cards = listCards({ limit });
      const closed = cards.filter((c) => c.status === 'closed');
      const lines = [];
      lines.push(openTask ? `活跃：${openTask.id} [${openTask.level}] ${openTask.goal}` : '活跃：无');
      if (closed.length === 0) lines.push('没有已关闭的卡。');
      for (const c of closed) lines.push(`- ${oneLine(c)}${c.pinned ? ' 📌' : ''} → ${path.relative(HOME, taskFile(c.id)).split(path.sep).join('/')}`);
      // 未消费的豁免：带剩余秒数，方便判断"还来不来得及"。
      const exs = liveExemptions(sessionId, Date.now());
      if (exs.length) {
        lines.push('未消费的豁免：');
        for (const ex of exs) lines.push(`- ${ex.id} ${ex.toolName || '任意非危险工具'} 剩 ${ex.remainSec}s · ${ex.reason}`);
      } else {
        lines.push('未消费的豁免：无');
      }
      return { ok: true, active: openTask ? openTask.id : null, closed: closed.length, exemptions: exs, text: lines.join('\n') };
    },
  };

  const defRecall = {
    name: 'task_recall',
    description: 'Read one retention card back in full, optionally with its last raw log entries. Use it when a one-line index is not enough.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Task id from taskmem_list or a tombstone line.' },
        rawLimit: { type: 'number', description: 'How many raw log entries to include, default 0, max 50.' },
      },
      required: ['id'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => text(v && v.text ? v.text : JSON.stringify(v)) },
    async execute(args) {
      const id = String((args && args.id) || '').trim();
      const n = Math.min(50, Math.max(0, Number((args && args.rawLimit) || 0)));
      // 回填有预算（默认 400t）+ 冷却（默认 60s）：超了直接拒绝并说清怎么缩小。
      const got = recallWithBudget(id, {
        rawLimit: n,
        maxTokens: cfg.recallMaxTokens,
        cooldownSec: cfg.recallCooldownSec,
      });
      if (!got.ok) return { ok: false, text: got.reason };
      const raw = n > 0 ? (got.raw || []) : [];
      return { ok: true, id, card: got.card.card, tokens: got.tokens, raw, evicted: got.card.evicted === true, text: got.text };
    },
  };

  const defPin = {
    name: 'task_pin',
    description: 'Pin or unpin a closed card. Pinned cards always survive the context budget and are never evicted.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Card id.' },
        on: { type: 'boolean', description: 'true to pin (default), false to unpin.' },
      },
      required: ['id'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => text(v && v.text ? v.text : JSON.stringify(v)) },
    async execute(args) {
      const id = String((args && args.id) || '').trim();
      const card = loadCard(id);
      if (!card) return { ok: false, text: `没有这张卡：${id}` };
      card.pinned = args && args.on === false ? false : true;
      saveCard(card);
      upsertIndex(card);
      return { ok: true, id, pinned: card.pinned, text: `${id} ${card.pinned ? '已 pin（不会被换出）' : '已取消 pin'}` };
    },
  };

  const defExempt = {
    name: 'task_exempt',
    description: 'Ask for a single-use exemption from the task gate: the next matching call is allowed once, then the exemption is spent. It expires, cannot be renewed or shared across sessions, and never covers dangerous operations.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        reason: { type: 'string', description: 'Why this one call cannot wait for a task boundary.' },
        toolName: { type: 'string', description: 'Limit the exemption to this tool name; omit to allow the next non-dangerous call of any tool.' },
      },
      required: ['reason'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => text(v && v.text ? v.text : JSON.stringify(v)) },
    async execute(args, exec) {
      const sessionId = String((exec && exec.agent && exec.agent.id) || '');
      const created = createExemption({
        reason: args && args.reason,
        toolName: args && args.toolName ? String(args.toolName) : null,
        sessionId,
        ttlSec: cfg.exemptTtlSec,
      });
      if (!created.ok) return { ok: false, text: created.error };
      const rec = created.record;
      appendLedger({
        kind: 'grant', sessionId, id: rec.id, reason: rec.reason,
        toolName: rec.toolName, consumedAt: null, consumedTool: null,
      });
      const sec = Math.max(0, Math.floor((rec.expiresAt - Date.now()) / 1000));
      return {
        ok: true, id: rec.id, expiresAt: new Date(rec.expiresAt).toISOString(),
        scope: { sessionId, toolName: rec.toolName },
        text: `已发单次豁免 ${rec.id}：${rec.toolName ? '限工具 ' + rec.toolName : '任意非危险工具'}，${sec} 秒内有效，用一次即作废（不能续期）。`,
      };
    },
  };

  return [defOpen, defClose, defList, defRecall, defPin, defExempt];
}

// ────────────────────────────────────────────────────────────── 插件

export function applyLegacy(ctx, config) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) };
  const log = (msg) => {
    try { ctx.logger?.info?.(`[task-memory] ${msg}`); } catch { /* ignore */ }
  };
  ensureDirs();

  // 工具
  for (const def of buildTools(cfg, log)) {
    ctx.effect(() => ctx.tools.register(def), `dsh-task-memory: ${def.name}`);
  }
  log('tools registered: task_open, task_close, taskmem_list, task_recall, task_pin');

  // 过程原文 + 门控
  try {
    ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
      try {
        const agentId = String((exec && exec.agent && exec.agent.id) || '');
        const toolName = String((exec && exec.name) || '');
        const openTask = findOpenTask(agentId);
        const denied = gateDeny(cfg, openTask !== null, toolName);
        if (denied) {
          // 没有活跃任务：先看有没有可用的单次豁免（同会话 / 未消费 / 未过期 / 工具名匹配）。
          const danger = classifyDangerous(toolName, exec && exec.arguments, { home: HOME });
          const ex = pickExemption({ sessionId: agentId, toolName, now: Date.now() });
          if (ex && !danger) {
            // 一次一用：命中即消费，第二次必须重新申请。
            consumeExemption(ex, { toolName, now: Date.now() });
            appendLedger({
              kind: 'consume', sessionId: agentId, id: ex.id, reason: ex.reason,
              toolName: ex.toolName, consumedAt: new Date().toISOString(), consumedTool: toolName,
            });
            log(`exemption consumed ${ex.id} by ${toolName}`);
            return next();
          }
          if (ex && danger) {
            // 危险操作即使有豁免也拒绝：豁免不消费、留一条台账，引导走官方审批。
            appendLedger({
              kind: 'deny-dangerous', sessionId: agentId, id: ex.id, reason: ex.reason,
              toolName, consumedAt: null, consumedTool: null,
            });
            log(`exemption ${ex.id} refused for dangerous ${toolName} (${danger})`);
            return { kind: 'deny', reason: `危险操作（${danger}）不能豁免：请走官方审批流程（gate_request）。` };
          }
          if (danger) return { kind: 'deny', reason: `危险操作（${danger}）需要官方审批：请使用 gate_request。` };
          return { kind: 'deny', reason: denied };
        }
        // 用量估算：拿不到 token-meter 就按本进程累计 tokens 估占用比例。
        const rawArgs = JSON.stringify((exec && exec.arguments) || {});
        noteUsage(estimateTokens(rawArgs));
        if (openTask && !toolName.startsWith('task_')) {
          const digest = rawArgs.slice(0, cfg.rawDigestChars);
          appendRaw(openTask.id, { t: new Date().toISOString(), tool: toolName, args: digest });
        }
        // 自动触发：60% 记候选，70% 换出，80% 强制。
        const trig = applyEvictionRatio(usageRatio(cfg.contextBudgetTokens));
        if (trig.level === 'evict' || trig.level === 'force') log(`auto eviction: ${trig.level} (${trig.evicted.length} cards)`);
      } catch (err) {
        log('pre-execute error (ignored): ' + (err && err.message ? err.message : String(err)));
      }
      return next();
    }), 'dsh-task-memory: gate + raw log');
    log('pre-execute installed: requireActiveTask=' + cfg.requireActiveTask);
  } catch (err) {
    log('pre-execute install failed: ' + (err && err.message ? err.message : String(err)));
  }

  // 注进系统提示：per-agent 注册一次，text 是函数（每次装配求值），内容只随卡变化。
  try {
    ctx.effect(() => ctx.on('agent/created', (payload) => {
      try {
        const agent = payload && payload.agent;
        if (!agent || !agent.id) return;
        const agentId = String(agent.id);
        const sp = agent.ctx && typeof agent.ctx.get === 'function' ? agent.ctx.get('systemPrompt') : undefined;
        if (!sp || typeof sp.context !== 'function') return;
        let last = null;
        const dispose = sp.context({
          name: 'task-memory',
          // 放在靠后的位置：前面的内容保持稳定，不因为这个块变化而整段重写。
          order: 900,
          text: () => {
            try {
              const openTask = findOpenTask(agentId);
              const closed = listCards({ limit: 20 }).filter((c) => c.status === 'closed');
              const keyFacts = closed.flatMap((c) => c.card.keyFacts || []).slice(0, 5);
              const out = openTask || closed.length
                ? renderBlock({ openTask, closedCards: closed, keyFacts, maxClosedCards: cfg.maxClosedCards })
                : '';
              if (out !== last) {
                last = out;
                log(`context changed for ${agentId}: ${estimateTokens(out)}t open=${openTask ? openTask.id : 'none'} closed=${closed.length}`);
              }
              return out;
            } catch { return ''; }
          },
        });
        if (typeof dispose === 'function') ctx.effect?.(() => dispose, 'dsh-task-memory: context');
      } catch (err) {
        log('context register failed: ' + (err && err.message ? err.message : String(err)));
      }
    }), 'dsh-task-memory: agent context');
  } catch (err) {
    log('agent/created install failed: ' + (err && err.message ? err.message : String(err)));
  }
}

/**
 * 事件循环修复：任务卡扫描、逐字符 token 估算、raw 追加、换出写盘及所有
 * 可变内存状态（豁免/USAGE/冷却）都留在持久 worker。主线程的工具与
 * tools/pre-execute 只剩 await RPC；系统提示 text() 只返回内存缓存。
 * 旧的 applyLegacy 保留作唯一业务实现（同步导出继续供既有自测使用）。
 */
function createTaskWorker(config, log) {
  let worker = null;
  let seq = 0;
  const pending = new Map();
  const caches = new Map();

  const failAll = (err) => {
    const error = err instanceof Error ? err : new Error(String(err || 'task worker stopped'));
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };

  function ensure() {
    if (worker) return worker;
    worker = new Worker(new URL('./lib/task-worker.js', import.meta.url), { workerData: { config } });
    worker.on('message', (msg) => {
      const p = pending.get(msg && msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg);
    });
    worker.on('error', (err) => { failAll(err); worker = null; });
    worker.on('exit', (code) => { failAll(new Error(`task worker exited ${code}`)); worker = null; });
    return worker;
  }

  function call(op, payload = {}) {
    const target = ensure();
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { target.postMessage({ id, op, ...payload }); }
      catch (err) { pending.delete(id); reject(err); }
    });
  }

  function putText(agentId, msg) {
    if (!agentId || !msg || typeof msg.out !== 'string') return;
    const c = caches.get(agentId);
    if (c) c.text = msg.out;
  }

  function refresh(agentId) {
    const c = caches.get(agentId);
    if (!c || c.busy) return;
    c.busy = true;
    call('promptText', { agentId })
      .then((msg) => { if (caches.get(agentId) === c) c.text = msg.out || ''; })
      .catch((err) => log('prompt refresh failed: ' + (err && err.message ? err.message : String(err))))
      .finally(() => { c.busy = false; });
  }

  return {
    caches,
    call,
    putText,
    refresh,
    dispose() {
      const w = worker;
      worker = null;
      failAll(new Error('task worker disposed'));
      return w ? w.terminate() : Promise.resolve();
    },
  };
}

export function apply(ctx, config) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) };
  const log = (msg) => {
    try { ctx.logger?.info?.(`[task-memory] ${msg}`); } catch { /* ignore */ }
  };
  const runtime = createTaskWorker(cfg, log);

  for (const def of buildTools(cfg, log)) {
    const wrapped = {
      ...def,
      async execute(args, exec) {
        const agentId = String((exec && exec.agent && exec.agent.id) || '');
        const msg = await runtime.call('tool', { name: def.name, args: args || {}, agentId });
        runtime.putText(agentId, msg);
        return msg.result;
      },
    };
    ctx.effect(() => ctx.tools.register(wrapped), `dsh-task-memory: ${def.name}`);
  }

  ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
    const agentId = String((exec && exec.agent && exec.agent.id) || '');
    const toolName = String((exec && exec.name) || '');
    try {
      const msg = await runtime.call('preExecute', {
        agentId,
        exec: { agent: { id: agentId }, name: toolName, arguments: exec && exec.arguments },
      });
      runtime.putText(agentId, msg);
      if (msg.result && msg.result.__taskMemoryNext === true) return next();
      return msg.result;
    } catch (err) {
      log('pre-execute worker error (fail-open): ' + (err && err.message ? err.message : String(err)));
      return next();
    }
  }), 'dsh-task-memory: gate + raw log');

  ctx.effect(() => ctx.on('agent/created', (payload) => {
    try {
      const agent = payload && payload.agent;
      if (!agent || !agent.id) return;
      const agentId = String(agent.id);
      const sp = agent.ctx && typeof agent.ctx.get === 'function' ? agent.ctx.get('systemPrompt') : undefined;
      if (!sp || typeof sp.context !== 'function') return;
      const cache = { text: '', busy: false };
      runtime.caches.set(agentId, cache);
      runtime.call('agentCreated', { agentId })
        .then((msg) => { if (runtime.caches.get(agentId) === cache) cache.text = msg.out || ''; })
        .catch((err) => log('agent register failed: ' + (err && err.message ? err.message : String(err))));
      const dispose = sp.context({
        name: 'task-memory',
        order: 900,
        // systemPrompt.context 契约要求同步：只返回内存缓存，绝不读盘。
        text: () => {
          runtime.refresh(agentId);
          return cache.text;
        },
      });
      if (typeof dispose === 'function') ctx.effect?.(() => dispose, 'dsh-task-memory: context');
    } catch (err) {
      log('context register failed: ' + (err && err.message ? err.message : String(err)));
    }
  }), 'dsh-task-memory: agent context');

  ctx.effect(() => () => runtime.dispose(), 'dsh-task-memory: blocking io worker');
}
