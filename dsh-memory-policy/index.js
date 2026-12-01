/**
 * dsh-memory-policy —— 记忆管理 V1.2「按身份定策略」
 * ===========================================================================
 * 中心思想（用户手稿）：**由身份确定方案**。
 *
 *   身份         策略       到达阈值时
 *   ----------  ---------  ------------------------------------------------
 *   manager      compress   正常压缩：项目 + 墓碑 + 序，墓碑带一行索引
 *   approver     compress   同 manager
 *   worker       summarize  记忆价值可能为负：触发一次摘要，只留自选段落；
 *   tester       summarize  没有好经验的直接丢弃
 *   其它/未知    compress   回落默认，不崩
 *
 * 会话级豁免：
 *   - 整段会话只有"轮询插件 / 权限插件"拉起的投票 → 下一轮把内容替换成 `xxx投票`；
 *   - 带 agent_bus / userinput 的块**不进墓碑**（原样保留）。
 *
 * 墓碑收纳：快满时收纳一次，改写成「更早查询，请调用 memory_query」；
 * 查询接口**分页**（默认 10 条），只给索引 + 一行摘要，正文用 memory_recall 按 id 取。
 *
 * 身份来源：只读 dsh-admin-gate 的 sessionSettings.get(agentId,'identity')，**不自存身份**。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = '@local/dsh-memory-policy';
export const inject = { tools: { required: true } };

export const DEFAULT_CONFIG = {
  pageSize: 10,        // 查询默认每页条数
  tombstoneLimit: 20,  // 墓碑上限，超了就收纳一次
  summaryKeep: 3,      // worker 摘要时保留的自选段落数
};

const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const DIR = path.join(HOME, 'memory-policy');
const TOMB_FILE = path.join(DIR, 'tombstones.jsonl');
const BODY_DIR = path.join(DIR, 'bodies');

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

// ────────────────────────────────────────────────────── 身份 → 策略

const IDENTITY_POLICY = {
  manager: 'compress',
  approver: 'compress',
  worker: 'summarize',
  tester: 'summarize',
};

/** 身份 → 策略。未知/缺失/越权身份一律回落 compress（不崩）。 */
export function policyFor(identity) {
  const id = String(identity || '').trim().toLowerCase();
  return IDENTITY_POLICY[id] || 'compress';
}

/** 到阈值时的动作：compress / summarize / discard。 */
export function decideAtThreshold(identity, { hasGoodExperience = true } = {}) {
  const policy = policyFor(identity);
  if (policy === 'compress') return 'compress';
  return hasGoodExperience ? 'summarize' : 'discard';
}

/** worker 摘要结果：保留自选段落，其余压成一小段。 */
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

// ────────────────────────────────────────────────────── 会话级豁免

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
  return [{
    id: 'tomb-condensed',
    type: 'condensed',
    tokens: 0,
    oneLine: `更早的 ${old.length} 条墓碑已收纳：请调用 memory_query 分页查询，正文用 memory_recall 按 id 取`,
    at: new Date().toISOString(),
    condensed: true,
    covered: old.length,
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

export function saveBody(id, text) {
  ensureDirs();
  fs.writeFileSync(path.join(BODY_DIR, `${id}.txt`), String(text || ''), 'utf8');
}

export function loadBody(id) {
  try { return fs.readFileSync(path.join(BODY_DIR, `${id}.txt`), 'utf8'); } catch { return null; }
}

// ────────────────────────────────────────────────────── 插件

function textOf(v) { return [{ type: 'text', text: v && v.text ? v.text : JSON.stringify(v) }]; }

export function apply(ctx, config) {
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
    description: 'Show the memory policy this session falls under, plus how many tombstones are stored.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute(_args, exec) {
      const agentId = String((exec && exec.agent && exec.agent.id) || '');
      const identity = identityOf(agentId);
      const policy = policyFor(identity);
      const tombs = loadTombstones();
      return {
        ok: true, identity, policy, tombstones: tombs.length, limit: cfg.tombstoneLimit,
        text: `身份=${identity} 策略=${policy}；墓碑 ${tombs.length}/${cfg.tombstoneLimit} 条（查询分页 ${cfg.pageSize}/页）`,
      };
    },
  };

  const defQuery = {
    name: 'memory_query',
    description: 'Page through tombstone indexes. Returns index entries only; fetch a body with memory_recall.',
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
    description: 'Read one tombstone body by id.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { id: { type: 'string', description: 'Tombstone id from memory_query.' } },
      required: ['id'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) },
    async execute(args) {
      const id = String((args && args.id) || '').trim();
      const body = loadBody(id);
      if (body === null) return { ok: false, text: `没有这条墓碑正文：${id}` };
      return { ok: true, id, body, text: body };
    },
  };

  for (const def of [defStatus, defQuery, defRecall]) {
    ctx.effect(() => ctx.tools.register(def), `dsh-memory-policy: ${def.name}`);
  }
  log('tools registered: memory_status, memory_query, memory_recall');
}
