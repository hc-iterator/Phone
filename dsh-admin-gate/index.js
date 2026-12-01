/**
 * dsh-admin-gate v0.1 —— 管理员权限闸门（第一期）
 * ================================================================
 * 本期只做三件事（其余权限项留位，见 PERMISSIONS 的 reserved）：
 *   1. 状态层：%DSH_HOME%\pm\state.json（原子写 tmp→rename）+ audit.jsonl（append-only）
 *   2. 表驱动权限项：admin.query / admin.grant 两项开关
 *   3. 三个工具：pm_who（所有人可调）/ pm_grant / pm_revoke（用户或管理员）
 *
 * 设计文档：DeepSeekCode/docs/管理员权限插件设计.md
 *
 * 关键约定：
 *  - 调用者身份只认 exec.agent.id，不接受自报；
 *  - 「用户」= 该会话最近一条 user/message 的 source.kind === 'user'；
 *  - 读-改-写全部走 withLock 串行，写盘先审计后状态；
 *  - 任何写操作都留审计（谁 / 何时 / 依据 / 结果）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as gate from './lib/gate.js';
// 供路由插件调用：危险分类是纯函数，直接从 lib 重导出。
export { classifyOp } from './lib/gate.js';
import * as scriptGate from './lib/script-gate.js';

export const name = '@local/dsh-admin-gate';
// 显式依赖：tools 必需；webServer/settings/subagents 可选（缺了打降级日志，不静默吞）
export const inject = {
  tools: { required: true },
  webServer: { required: false },
  settings: { required: false },
  subagents: { required: false },
};

// ── 常量 ────────────────────────────────────────────────────────────────

/** PicoMode：授权者。只有用户能撤销它。 */
const AUTHORIZER = 'session-b1774d91-62e0-47e0-aa6a-b98c406ad7f1';

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
// ── 插件页配置（Config schema）─────────────────────────────────────────────
// 工作区插件不在 dsh 的 node_modules 里，裸包名 @deepseek-ai/schemastery 解析不到，
// 所以按 dsh 安装位置用绝对 file:// 动态导入；解析失败就退化成"没有 schema"（插件照常运行）。
const __schema = await (async () => {
  const appData = process.env.APPDATA || '';
  if (!appData) return null;
  const file = appData + '/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/schemastery/lib/index.mjs';
  try { return (await import('file:///' + file.replace(/\\/g, '/'))).default; } catch { return null; }
})();
export const Config = __schema ? __schema.object({
  legacyGateTools: __schema.boolean().default(false)
    .description('是否注册旧的 gate_* 工具（gate_request/gate_decide/gate_status 等）。关着时危险操作仍由工具执行前的拦截挡下，只是不再暴露这些工具。'),
  enforce: __schema.boolean().default(true)
    .description('是否启用 tools/pre-execute 拦截（危险操作/子代理白名单/单步上限/并行排队）。设为 false 时保留身份注入与会话设置，但不再拦截任何工具调用。'),
}) : undefined;
const PM_DIR = path.join(DSH_HOME, 'pm');
const STATE_FILE = path.join(PM_DIR, 'state.json');
const AUDIT_FILE = path.join(PM_DIR, 'audit.jsonl');
const RECENT_MAX = 200;
/** 插件自己的诊断日志（%TEMP%），apply 与路由注册的结果都写这里。 */
const LOG_FILE = path.join(os.tmpdir(), 'dsh-admin-gate.log');
function log(message) {
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`, 'utf8'); } catch { /* 日志失败不影响主流程 */ }
}
/** 判定「用户在场」的时间窗：最近一次真人发言若在 30 分钟内，则本会话可视为用户。 */
const HUMAN_WINDOW_MS = 30 * 60 * 1000;

// ── 状态层 ──────────────────────────────────────────────────────────────

function emptyState() {
  return {
    version: 1,
    updatedAt: null,
    admins: [],          // [{ sessionId, title, grantedBy, grantedAt, basis, bootstrap? }]
    permissions: {},     // { 'admin.query': true, ... }
    auditSeq: 0,
    auditRecent: [],     // 与 audit.jsonl 同构，保留最近 RECENT_MAX 条
    restart: null,       // ⑤⑥ 期再用
    bootstrapUsed: false, // 一次性初始化是否已用掉
  };
}

function ensureDir() {
  try { fs.mkdirSync(PM_DIR, { recursive: true }); } catch { /* 写盘时会暴露 */ }
}

function readState() {
  ensureDir();
  let raw;
  try { raw = fs.readFileSync(STATE_FILE, 'utf8'); } catch { return emptyState(); }
  try {
    const parsed = JSON.parse(raw);
    return {
      ...emptyState(),
      ...parsed,
      admins: Array.isArray(parsed.admins) ? parsed.admins : [],
      permissions: parsed.permissions && typeof parsed.permissions === 'object' ? parsed.permissions : {},
      auditRecent: Array.isArray(parsed.auditRecent) ? parsed.auditRecent : [],
    };
  } catch {
    // 损坏 → 留证，不覆盖；按空状态启动
    const broken = `${STATE_FILE}.broken-${Date.now()}`;
    try { fs.renameSync(STATE_FILE, broken); } catch { /* ignore */ }
    return { ...emptyState(), corruptAt: broken };
  }
}

function writeState(next) {
  ensureDir();
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, STATE_FILE);
}

function appendAudit(record) {
  try {
    ensureDir();
    fs.appendFileSync(AUDIT_FILE, `${JSON.stringify(record)}\n`, 'utf8');
  } catch { /* 审计失败不阻塞主流程 */ }
}

let lockChain = Promise.resolve();

/** 进程内单飞锁：所有读-改-写排队。 */
function withLock(task) {
  const run = lockChain.then(task, task);
  lockChain = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * 一次带审计的原子变更。
 * @param mutator (state) => { state?, audit }
 */
function commit(mutator) {
  return withLock(() => {
    const st = readState();
    const out = mutator(st) || {};
    const next = out.state || st;
    const seq = (Number(next.auditSeq) || 0) + 1;
    const audit = { seq, at: new Date().toISOString(), ...(out.audit || {}) };
    next.auditSeq = seq;
    next.auditRecent = [...(next.auditRecent || []), audit].slice(-RECENT_MAX);
    next.updatedAt = audit.at;
    appendAudit(audit);
    writeState(next);
    return { state: next, audit, reply: out.reply };
  });
}

// ── 身份判定 ────────────────────────────────────────────────────────────

/** 该会话最近一条 user/message 是谁发的。 */
function humanEvidence(ctx, sessionId) {
  try {
    const sessions = ctx.get ? ctx.get('sessions') : undefined;
    const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined;
    if (!session) return { known: false, human: false, kind: undefined };
    let events = [];
    try {
      if (typeof session.ownEvents === 'function') events = session.ownEvents() || [];
      else if (typeof session.snapshotEvents === 'function') events = session.snapshotEvents() || [];
    } catch { events = []; }
    // 从新往旧找第一条真人（source.kind === 'user'）发言；agent-message 不算。
    // 只看"最近一条消息"会把「真人刚说完、agent 消息随后到」误判成机器人，故按时间窗判定。
    let lastKind;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i];
      if (!e || e.type !== 'user/message') continue;
      const kind = e.data && e.data.source ? e.data.source.kind : undefined;
      if (lastKind === undefined) lastKind = kind;
      if (kind === 'user') {
        const at = Number(e.time) || 0;
        const fresh = at === 0 ? true : Date.now() - at <= HUMAN_WINDOW_MS;
        return { known: true, human: fresh, kind: lastKind, at };
      }
    }
    return { known: true, human: false, kind: lastKind };
  } catch {
    return { known: false, human: false, kind: undefined };
  }
}

function resolveRole(ctx, state, sessionId) {
  const isAdmin = (state.admins || []).some((a) => a && a.sessionId === sessionId);
  const ev = humanEvidence(ctx, sessionId);
  const isHuman = ev.human === true;
  return {
    sessionId,
    isAdmin,
    isHuman,
    kind: isAdmin ? (isHuman ? 'user+admin' : 'admin') : (isHuman ? 'user' : 'agent'),
  };
}

function scopeAllows(scopes, role) {
  if (scopes.includes('all')) return true;
  if (scopes.includes('user') && role.isHuman) return true;
  if (scopes.includes('admin') && role.isAdmin) return true;
  return false;
}

function permissionEnabled(state, id, fallback) {
  const v = (state.permissions || {})[id];
  return typeof v === 'boolean' ? v : fallback;
}

// ── 权限项表（表驱动：加一项 = 加一行） ─────────────────────────────────

const renderText = (v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }];

const output = (schema) => ({ schema: schema || { type: 'object', additionalProperties: true }, render: (_a, v) => renderText(v) });

/**
 * 一次性初始化（bootstrap）：否则第一个管理员永远任命不出来。
 * 条件：从未用过 bootstrap、当前管理员为空、且**只能授予调用者自己**。
 * 一旦用过（state.bootstrapUsed）或已有管理员，立刻失效。
 */
function bootstrapApplies(state, toolName, actor, args) {
  if (toolName !== 'pm_grant') return false;
  if (state.bootstrapUsed === true) return false;
  if ((state.admins || []).length > 0) return false;
  const target = normalizeSessionId(args && args.sessionId);
  return target !== null && target === actor;
}

/** 通用执行包装：开关 → 身份 → 处理器。 */
function tool(perm, overrides) {
  return {
    name: overrides.name,
    description: overrides.description,
    parameters: overrides.parameters,
    output: output(),
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const state = readState();
      if (!permissionEnabled(state, perm.id, perm.defaultEnabled)) {
        return { ok: false, permission: perm.id, text: `权限项 ${perm.id} 已关闭（可在 state.json 的 permissions 中开启）` };
      }
      const role = resolveRole(exec && exec.ctx ? exec.ctx : {}, state, actor);
      const bootstrap = bootstrapApplies(state, overrides.name, actor, args || {});
      if (!bootstrap && !scopeAllows(perm.scopes, role)) {
        return {
          ok: false,
          permission: perm.id,
          text: `无权限：${perm.id} 需要 ${perm.scopes.join(' 或 ')} 身份，调用者 ${actor} 当前是 ${role.kind}`,
        };
      }
      return overrides.run({ args: args || {}, actor, role, state, bootstrap });
    },
  };
}

const PERMISSIONS = [
  {
    id: 'admin.query',
    title: '查询当前管理员',
    scopes: ['all'],
    defaultEnabled: true,
    tools: [
      {
        name: 'pm_who',
        description: 'List the current administrators and permission switches. Callable by any agent (read-only).',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        async run({ actor, role, state }) {
          const admins = state.admins || [];
          const lines = admins.length
            ? admins.map((a) => `- ${a.sessionId}${a.title ? '（' + a.title + '）' : ''}${a.bootstrap ? '（bootstrap 初始化）' : ''} 由 ${a.basis || '?'} 于 ${a.grantedAt || '?'} 任命`).join('\n')
            : '（暂无管理员）';
          return {
            ok: true,
            admins,
            permissions: state.permissions || {},
            caller: { sessionId: actor, role: role.kind },
            text: `当前管理员 ${admins.length} 人：\n${lines}\n调用者：${actor}（${role.kind}）`,
          };
        },
      },
    ],
  },
  {
    id: 'admin.grant',
    title: '任命 / 撤销管理员',
    scopes: ['user', 'admin'],
    defaultEnabled: true,
    tools: [
      {
        name: 'pm_grant',
        description: 'Grant administrator to one session. Callable by the user or an existing administrator; writes an audit record.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sessionId: { type: 'string', description: 'Target session id (session-<uuid> or bare uuid).' },
            title: { type: 'string', description: 'Optional human-readable label.' },
          },
          required: ['sessionId'],
        },
        async run({ args, actor, role, bootstrap }) {
          const target = normalizeSessionId(args.sessionId);
          if (!target) return { ok: false, text: 'sessionId 不合法（需要 session-<uuid> 或裸 uuid）' };
          const basis = bootstrap ? 'bootstrap' : (role.isHuman ? 'user' : `admin:${actor}`);
          return grantAdmin({ actor, basis, target, title: args.title, bootstrap });
        },
      },
      {
        name: 'pm_revoke',
        description: 'Revoke administrator from one session. Callable by the user or an existing administrator; PicoMode can only be revoked by the user.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sessionId: { type: 'string', description: 'Target session id.' },
          },
          required: ['sessionId'],
        },
        async run({ args, actor, role }) {
          const target = normalizeSessionId(args.sessionId);
          if (!target) return { ok: false, text: 'sessionId 不合法' };
          if (target === AUTHORIZER && !role.isHuman) {
            return { ok: false, text: 'PicoMode 只能由用户撤销，管理员之间不能互撤它' };
          }
          const basis = role.isHuman ? 'user' : `admin:${actor}`;
          return revokeAdmin({ actor, basis, target });
        },
      },
    ],
  },
];

// ── 操作核心（工具与 GUI 共用同一份逻辑，不写两套） ──────────────────────

/** 权限项清单：已实现 + 预留（预留项默认关，UI 只读展示）。 */
const PERMISSION_LIST = [
  ...PERMISSIONS.map((p) => ({ id: p.id, title: p.title, defaultEnabled: p.defaultEnabled, implemented: true })),
  { id: 'session.pause', title: '暂停同工作目录会话', defaultEnabled: false, implemented: false },
  { id: 'session.create', title: '新建对话', defaultEnabled: false, implemented: false },
  { id: 'model.set', title: '改思考等级 / 模型', defaultEnabled: false, implemented: false },
  { id: 'dsh.restart', title: '重启 DSH', defaultEnabled: false, implemented: false },
];

async function grantAdmin({ actor, basis, target, title, bootstrap = false }) {
  const result = await commit((st) => {
    const exists = (st.admins || []).find((a) => a && a.sessionId === target);
    if (exists) {
      return {
        state: st,
        audit: { actor, permission: 'admin.grant', action: 'grant', target, basis, decision: 'allow', result: 'noop', detail: { reason: 'already-admin' } },
        reply: { already: true },
      };
    }
    const admin = { sessionId: target, title: String(title || ''), grantedBy: actor, grantedAt: new Date().toISOString(), basis, ...(bootstrap ? { bootstrap: true } : {}) };
    return {
      state: { ...st, admins: [...(st.admins || []), admin], bootstrapUsed: true },
      audit: { actor, permission: 'admin.grant', action: 'grant', target, basis, decision: 'allow', result: 'ok', detail: { title: admin.title } },
      reply: { already: false },
    };
  });
  const already = !!(result.reply && result.reply.already);
  return {
    ok: true,
    granted: !already,
    admins: result.state.admins,
    seq: result.audit.seq,
    text: already
      ? `${target} 早就是管理员，未重复添加（审计 seq=${result.audit.seq}）`
      : `已任命 ${target} 为管理员（依据 ${basis}，审计 seq=${result.audit.seq}）`,
  };
}

async function revokeAdmin({ actor, basis, target }) {
  const result = await commit((st) => {
    const exists = (st.admins || []).some((a) => a && a.sessionId === target);
    if (!exists) {
      return {
        state: st,
        audit: { actor, permission: 'admin.grant', action: 'revoke', target, basis, decision: 'allow', result: 'rejected:not-admin' },
      };
    }
    return {
      state: { ...st, admins: (st.admins || []).filter((a) => a && a.sessionId !== target) },
      audit: { actor, permission: 'admin.grant', action: 'revoke', target, basis, decision: 'allow', result: 'ok' },
    };
  });
  const removed = result.audit.result === 'ok';
  return {
    ok: removed,
    revoked: removed,
    admins: result.state.admins,
    seq: result.audit.seq,
    text: removed
      ? `已撤销 ${target} 的管理员（依据 ${basis}，审计 seq=${result.audit.seq}）`
      : `${target} 不是管理员，未做改动（审计 seq=${result.audit.seq}）`,
  };
}

async function setPermission({ actor, id, on }) {
  if (!PERMISSION_LIST.some((p) => p.id === id)) return { ok: false, error: 'unknown-permission' };
  const result = await commit((st) => ({
    state: { ...st, permissions: { ...(st.permissions || {}), [id]: on === true } },
    audit: { actor, permission: id, action: 'permission', target: id, basis: 'user', decision: on === true ? 'allow' : 'deny', result: 'ok' },
  }));
  return { ok: true, permissions: result.state.permissions, seq: result.audit.seq };
}

/** GUI 读取的快照。 */
function stateView() {
  const st = readState();
  const permissions = {};
  for (const p of PERMISSION_LIST) permissions[p.id] = permissionEnabled(st, p.id, p.defaultEnabled);
  return {
    admins: st.admins || [],
    permissions,
    audit: (st.auditRecent || []).slice(-10),
    bootstrapUsed: st.bootstrapUsed === true,
  };
}

// ── GUI 的 HTTP 桥（客户端没有 host.call，用同源 fetch） ─────────────────

function jsonReply(res, code, value) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(value));
}

function readRequestBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 1_000_000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

/**
 * 面板请求按「用户本人」处理：浏览器里的点击就是用户的操作。
 * 动作仍走 grantAdmin / revokeAdmin / setPermission 这一份逻辑，审计照写。
 *
 * 路径挂在插件自己的前缀下（/.dsh-admin-gate/…）：/api 是 DSH 保留的 RPC 前缀，
 * 插件路由注册在 /api 下不会被命中（2026-11-11 独立实例实测 404）。
 */
// ── 会话级设置（身份 / 单步工具上限 / 子代理）──────────────────────────────
// 存 %DSH_HOME%\session-settings\<sessionId>.json，一个会话一个文件。
const SESSION_SETTINGS_DIR = path.join(DSH_HOME, 'session-settings');

const SESSION_DEFAULTS = {
  identity: 'worker',                 // manager | worker | other
  identityPrompt: '',                 // 身份提示词，注入该会话的系统提示
  maxToolCallsPerStep: 0,             // 0 = 不限制
  subagentModels: [],                 // 允许子代理使用的 route，如 "hapiopen-gpt/gpt-6-astra"
  maxSubagents: 3,
};

function sessionSettingsFile(sessionId) {
  return path.join(SESSION_SETTINGS_DIR, `${sessionId}.json`);
}

/** 新会话默认值：存 _defaults.json，缺省回落到代码默认。 */
function sessionDefaultsFile() {
  return path.join(SESSION_SETTINGS_DIR, '_defaults.json');
}
function readSessionDefaults() {
  try {
    const raw = fs.readFileSync(sessionDefaultsFile(), 'utf8');
    const parsed = JSON.parse(raw);
    return { ...SESSION_DEFAULTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { ...SESSION_DEFAULTS };
  }
}
function writeSessionDefaults(patch) {
  const next = { ...readSessionDefaults(), ...(patch || {}) };
  fs.mkdirSync(SESSION_SETTINGS_DIR, { recursive: true });
  fs.writeFileSync(sessionDefaultsFile(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function readSessionOverrides(sessionId) {
  try {
    const raw = fs.readFileSync(sessionSettingsFile(sessionId), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readSessionSettings(sessionId) {
  try {
    const raw = fs.readFileSync(sessionSettingsFile(sessionId), 'utf8');
    const parsed = JSON.parse(raw);
    return { ...readSessionDefaults(), ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { ...readSessionDefaults() };
  }
}

function writeSessionSettings(sessionId, patch, clearKeys) {
  // 会话文件里**只存用户显式改过的键**。这里刻意不从 readSessionSettings（默认值+覆盖）
  // 起步：那样每次保存都会把当时的值固化成会话值，"未覆盖就跟随全局"立刻断掉。
  const next = { ...readSessionOverrides(sessionId), ...(patch || {}) };
  if (Array.isArray(clearKeys)) for (const key of clearKeys) delete next[key];
  fs.mkdirSync(SESSION_SETTINGS_DIR, { recursive: true });
  fs.writeFileSync(sessionSettingsFile(sessionId), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/**
 * 身份提示词的**启动快照**：sessionId → 身份文本。
 *
 * 用户明确要求"仅在 DSH 启动时检查一次"：apply() 里把 session-settings 目录扫一遍算好，
 * 之后 agent 每一步装配都只读这一份 Map，**绝不读盘**。所以改了提示词必须重启 DSH 才生效。
 */
const BOOT_IDENTITY = new Map();

/** 由一份会话设置算出身份文本；空提示词返回 ''（表示不注入）。 */
function identityTextFromSettings(st) {
  const prompt = st && typeof st.identityPrompt === 'string' ? st.identityPrompt : '';
  if (prompt === '') return '';
  return `【会话设置·身份：${st.identity || 'worker'}】\n${prompt}`;
}

/** 扫 session-settings 目录，为每个会话算出身份文本（只在启动时调一次）。 */
function buildIdentitySnapshot() {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync(SESSION_SETTINGS_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_'));
  } catch {
    return out;   // 目录不存在 = 还没人存过会话设置
  }
  for (const name of names) {
    const sid = name.replace(/\.json$/, '');
    try {
      const text = identityTextFromSettings(readSessionSettings(sid));
      if (text !== '') out.set(sid, text);
    } catch { /* 单个文件坏了不影响其它会话 */ }
  }
  return out;
}

/** 终端会话级覆盖"只提示一次"的去重表（避免每次工具调用刷屏）。 */
const terminalOverrideNotes = new Set();

/** 记一条"这个覆盖只是提示、不是真的改参数"的日志（每个 会话+键+值 一次）。 */
function noteTerminalOverride(agentId, key, value) {
  const tag = `${agentId}|${key}|${value}`;
  if (terminalOverrideNotes.has(tag)) return;
  terminalOverrideNotes.add(tag);
  log(`terminal ${key} override is advisory here: session=${agentId} value=${value} (tools/pre-execute cannot rewrite args)`);
}

const IDENTITIES = ['manager', 'worker', 'other'];
/** 由 apply 注入的运行期上下文（HTTP 处理器是模块级函数，拿不到 ctx）。 */
let activeCtx = null;

/** 校验并归一化会话设置；非法值返回 {ok:false,error}。 */
function validateSessionSettings(patch) {
  const p = patch || {};
  const out = {};
  if (p.identity !== undefined) {
    if (!IDENTITIES.includes(p.identity)) return { ok: false, error: `identity 只能是 ${IDENTITIES.join('/')}` };
    out.identity = p.identity;
  }
  if (p.identityPrompt !== undefined) {
    const s = String(p.identityPrompt ?? '');
    if (s.length > 4000) return { ok: false, error: '身份提示词超过 4000 字上限' };
    out.identityPrompt = s;
  }
  if (p.maxToolCallsPerStep !== undefined) {
    const n = Number(p.maxToolCallsPerStep);
    if (!Number.isFinite(n) || n < 0 || n > 1000) return { ok: false, error: '单步工具上限需在 0–1000' };
    out.maxToolCallsPerStep = Math.floor(n);
  }
  if (p.maxSubagents !== undefined) {
    const n = Number(p.maxSubagents);
    if (!Number.isFinite(n) || n < 1 || n > 10) return { ok: false, error: '子代理并发上限需在 1–10' };
    out.maxSubagents = Math.floor(n);
  }
  if (p.subagentModels !== undefined) {
    if (!Array.isArray(p.subagentModels) || p.subagentModels.some((x) => typeof x !== 'string' || !x.includes('/'))) {
      return { ok: false, error: 'subagentModels 必须是 "provider/model" 字符串数组' };
    }
    if (p.subagentModels.length > 32) return { ok: false, error: 'subagentModels 最多 32 条' };
    out.subagentModels = p.subagentModels;
  }
  return { ok: true, value: out };
}

async function handleHttpRequest(req, res) {
  const actor = 'gui:user';
  const url = new URL(req.url || '/.dsh-admin-gate/state', 'http://127.0.0.1');
  const action = (url.pathname.replace(/^\/\.dsh-admin-gate\/?/, '').replace(/\/+$/, '') || 'state');
  try {
    const pathOnly = url.pathname;
    const act0 = (pathOnly.replace(/^\/\.dsh-admin-gate\/?/, '').replace(/\/+$/, '') || 'state');

    // 归档会话 id 列表（只读）：客户端据此隐藏"会话设置"菜单项。
    // 数据源是 %DSH_HOME%\storages\workspace.json 的 global.archivedSessionIds ——
    // 官方 store 在客户端没有暴露归档 selector，所以由宿主这里读文件、经 HTTP 给前端。
    if (req.method === 'GET' && act0 === 'archived') {
      let ids = [];
      let source = 'none';
      try {
        const file = path.join(DSH_HOME, 'storages', 'workspace.json');
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        const list = doc && doc.global && doc.global.archivedSessionIds;
        if (Array.isArray(list)) {
          ids = list.filter((x) => typeof x === 'string');
          source = 'workspace.json';
        }
      } catch (err) {
        log(`archived list read failed: ${err && err.message ? err.message : String(err)}`);
      }
      jsonReply(res, 200, { ok: true, source, archived: ids });
      return;
    }
    // 会话级设置：读
    if (req.method === 'GET' && act0 === 'session-settings') {
      const sid = normalizeSessionId(url.searchParams.get('id') || '');
      if (!sid) { jsonReply(res, 400, { ok: false, error: 'bad-session-id' }); return; }
      // settings = **只含用户覆盖的键**（前端据此判断"这一行是否覆盖"）；
      // effective = 覆盖 + 默认值的合并结果，仅供对账/调试。
      jsonReply(res, 200, { ok: true, sessionId: sid, settings: readSessionOverrides(sid), effective: readSessionSettings(sid), defaults: readSessionDefaults(), overrides: readSessionOverrides(sid) });
      return;
    }
    // 全局设置快照：读 DSH 真实 settings 服务，读不到返回 null（前端显示未知，不硬编码）
    if (req.method === 'GET' && act0 === 'session-settings.global') {
      let snapshot = null;
      try {
        const ctx0 = typeof activeCtx !== 'undefined' ? activeCtx : undefined;
        const settingsSvc = ctx0 && typeof ctx0.get === 'function' ? ctx0.get('settings') : undefined;
        if (settingsSvc && typeof settingsSvc.describe === 'function') {
          const described = await settingsSvc.describe();
          snapshot = JSON.parse(JSON.stringify(described === undefined ? null : described));
        } else if (settingsSvc && typeof settingsSvc.get === 'function') {
          snapshot = settingsSvc.get();
        }
      } catch (err) {
        log(`global settings read failed: ${err && err.message}`);
      }
      jsonReply(res, 200, { ok: true, global: snapshot });
      return;
    }
    // 会话级设置：把当前值存成"新会话默认值"
    if (req.method === 'POST' && act0 === 'session-settings.defaults') {
      const body0 = await readRequestBody(req);
      const v0 = validateSessionSettings(body0.settings);
      if (!v0.ok) { jsonReply(res, 400, { ok: false, error: v0.error }); return; }
      const saved0 = writeSessionDefaults(v0.value);
      jsonReply(res, 200, { ok: true, defaults: saved0 });
      return;
    }
    // 会话级设置：可用模型清单（供多选）
    if (req.method === 'GET' && act0 === 'session-settings.models') {
      const llm = activeCtx && activeCtx.get ? activeCtx.get('llm') : undefined;
      const routes = [];
      if (llm && typeof llm.listProviders === 'function') {
        for (const prov of llm.listProviders()) {
          try {
            for (const m of await llm.listModels(prov.id)) routes.push({ provider: prov.id, model: m.id, label: `${prov.id}/${m.id}` });
          } catch { /* 单个 provider 失败跳过 */ }
        }
      }
      jsonReply(res, 200, { ok: true, routes });
      return;
    }

    if (req.method === 'GET' && action === 'state') {
      jsonReply(res, 200, { ok: true, ...stateView() });
      return;
    }
    if (req.method !== 'POST') { jsonReply(res, 405, { ok: false, error: 'method-not-allowed' }); return; }

    const body = await readRequestBody(req);
    const act = body.action || action;

    if (act === 'session-settings.set') {
      const sid = normalizeSessionId(body.sessionId);
      if (!sid) { jsonReply(res, 400, { ok: false, error: 'bad-session-id' }); return; }
      const v = validateSessionSettings(body.settings);
      if (!v.ok) { jsonReply(res, 400, { ok: false, error: v.error }); return; }
      const saved = writeSessionSettings(sid, v.value, Array.isArray(body.clearKeys) ? body.clearKeys : []);
      jsonReply(res, 200, { ok: true, sessionId: sid, settings: saved });
      return;
    }

    if (act === 'grant' || act === 'revoke') {
      const target = normalizeSessionId(body.sessionId);
      if (!target) { jsonReply(res, 400, { ok: false, error: 'bad-session-id' }); return; }
      const r = act === 'grant'
        ? await grantAdmin({ actor, basis: 'user', target, title: body.title })
        : await revokeAdmin({ actor, basis: 'user', target });
      jsonReply(res, 200, { ...r, state: stateView() });
      return;
    }
    if (act === 'permission') {
      const r = await setPermission({ actor, id: String(body.id || ''), on: body.on === true });
      jsonReply(res, r.ok ? 200 : 400, { ...r, state: stateView() });
      return;
    }
    jsonReply(res, 400, { ok: false, error: 'unknown-action' });
  } catch (err) {
    jsonReply(res, 500, { ok: false, error: String(err && err.message ? err.message : err) });
  }
}

// ── 工具函数 ────────────────────────────────────────────────────────────

function normalizeSessionId(input) {
  const raw = String(input || '').trim();
  if (/^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return raw.toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return `session-${raw.toLowerCase()}`;
  return null;
}

// ── 插件主体 ────────────────────────────────────────────────────────────

export function apply(ctx, config) {
  // legacyGateTools=false（默认）时不再注册 7 个 gate_* 工具；改成 true 可恢复。
  const legacyGateTools = !!(config && config.legacyGateTools === true);
  // enforce=false：保留身份注入/会话设置，但停掉全部 tools/pre-execute 拦截。
  const enforceHooks = !(config && config.enforce === false);
  ensureDir();
  log('apply: enter');

  const registered = [];
  for (const perm of PERMISSIONS) {
    for (const t of perm.tools) {
      const def = tool(perm, t);
      ctx.effect(() => ctx.tools.register(def), `dsh-admin-gate: ${t.name}`);
      registered.push(t.name);
    }
  }
  log(`apply: tools registered = ${registered.join(',')}`);

  // ── 危险操作闸门（P1）────────────────────────────────────────────
  const approverOf = (st) => (st && st.approver) || gate.DEFAULT_APPROVER;
  /** 2026-11-19：监督人（PicoMode）。只有否决权与受通知权。 */
  const SUPERVISOR = 'session-b1774d91-62e0-47e0-aa6a-b98c406ad7f1';

  const relay = (ctxArg, toId, body, senderId) => {
    try {
      const agents = ctxArg.get ? ctxArg.get('agents') : undefined;
      let agent = agents && typeof agents.get === 'function' ? agents.get(toId) : undefined;
      if (!agent && agents && typeof agents.list === 'function') {
        const bare = String(toId).replace(/^session-/, '');
        agent = (agents.list() || []).find((a) => a && String(a.id).replace(/^session-/, '') === bare);
      }
      const msg = {
        id: `pm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        role: 'user',
        content: [{ type: 'text', text: body }],
        source: { kind: 'agent-message', form: 'relay', senderSessionId: senderId },
      };
      if (agent && typeof agent.followup === 'function') { agent.followup(msg); return true; }
      const sc = ctxArg.get ? ctxArg.get('sessionController') : undefined;
      if (sc && typeof sc.resolveAgent === 'function') {
        Promise.resolve(sc.resolveAgent(toId)).then((r) => {
          const a = r && r.agent;
          if (a && typeof a.followup === 'function') a.followup(msg);
        }).catch(() => {});
        return true;
      }
    } catch { /* 投递失败不回滚请求，状态可查 */ }
    return false;
  };

  const gateToolDef = (name, description, parameters, run) => ({
    name,
    description,
    parameters,
    output: output(),
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      if (!actor) return { ok: false, text: '拿不到调用者会话 id' };
      const st = readState();
      const ctxArg = exec && exec.ctx ? exec.ctx : { get: () => undefined };
      const role = resolveRole(ctxArg, st, actor);
      role.isApprover = actor === approverOf(st);
      return run({ args: args || {}, actor, role, state: st, ctxArg });
    },
  });

  const defRequest = gateToolDef(
    'gate_request',
    'Request approval for one dangerous operation. Writes the ledger and notifies the approver; the returned id is used as gate_ok:<id>.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { type: 'string', description: 'Operation name, e.g. shell.destructive / dsh.restart / admin.grant.' },
        reason: { type: 'string', description: 'Why this is needed (audited).' },
        target: { type: 'string', description: 'Optional target (session id, path, host).' },
        diff: { type: 'string', description: 'Optional diff text; only its sha256 and first 200 bytes are stored.' },
        timeoutMinutes: { type: 'number', description: 'Shorter timeout, 1-10 minutes (cannot extend).' },
      },
      required: ['op', 'reason'],
    },
    async ({ args, actor, role, state, ctxArg }) => {
      const op = String(args.op || '').trim();
      if (!op) return { ok: false, text: 'op 不能为空' };
      const approver = approverOf(state);

      if (role.isHuman) {
        const r = gate.request({ actor, op, reason: args.reason, target: args.target, diff: args.diff, timeoutMinutes: args.timeoutMinutes, approver });
        if (r.ok && r.id) gate.decide({ id: r.id, decision: 'approve', decider: 'user', reason: '用户直接放行' });
        return { ok: true, id: r.id, status: 'approved', text: `用户直接放行（${op}）` };
      }

      if (!approver) return { ok: false, status: 'denied', text: '没有可用的审批人，直接拒绝' };

      const r = gate.request({ actor, op, reason: args.reason, target: args.target, diff: args.diff, timeoutMinutes: args.timeoutMinutes, approver });
      if (!r.ok) return { ok: false, status: r.status, text: r.text };
      if (!r.deduped) {
        relay(ctxArg, approver, `【危险操作待批】${op}\n发起：${actor}\n理由：${args.reason}\nid：${r.id}\n批准：gate_decide({id:"${r.id}",decision:"approve"})；拒绝用 deny。超时 ${gate.normalizeTimeout(args.timeoutMinutes)} 分钟默认拒绝。`, actor);
      }
      return { ok: true, id: r.id, status: r.status, expiresAt: r.expiresAt, text: r.text };
    },
  );

  const defDecide = gateToolDef(
    'gate_decide',
    'Approve or deny one pending dangerous-operation request. Only the configured approver or the user may decide.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Pending request id.' },
        decision: { type: 'string', enum: ['approve', 'deny'], description: 'approve or deny.' },
        reason: { type: 'string', description: 'Optional reason (audited).' },
      },
      required: ['id', 'decision'],
    },
    async ({ args, actor, role, state, ctxArg }) => {
      const id = String(args.id || '');
      const decision = String(args.decision || '');
      if (decision !== 'approve' && decision !== 'deny') return { ok: false, text: 'decision 只能是 approve 或 deny' };
      if (!role.isHuman && !role.isApprover) {
        return { ok: false, text: `无权限：只有权限管理员（${approverOf(state)}）或用户能审批` };
      }
      const pending = gate.readPending()[id];
      if (!pending) return { ok: false, text: `没有这个请求：${id}` };
      // 2026-11-19（用户批准）：审批员可以批自己的请求，台账记 selfApproval 留痕。
      const r = gate.decide({ id, decision, decider: role.isHuman ? 'user' : actor, reason: args.reason });
      // 受通知权：每次落定都通知监督人（PicoMode）
      if (r.ok) {
        try {
          relay(ctxArg, SUPERVISOR,
            `【闸门决定】${id} ${pending.op} → ${r.status}\n执行者：${pending.actor}\n裁决者：${role.isHuman ? 'user' : actor}${pending.actor === actor ? '（自批）' : ''}\n理由：${args.reason || '（无）'}`,
            actor);
        } catch { /* 通知失败不影响裁决 */ }
      }
      return { ok: r.ok, status: r.status, text: r.text };
    },
  );

  const defStatus = gateToolDef(
    'gate_status',
    'Show one pending request (or all pending plus the last 10 ledger lines).',
    {
      type: 'object',
      additionalProperties: false,
      properties: { id: { type: 'string', description: 'Optional request id.' } },
    },
    async ({ args }) => {
      if (args.id) {
        const e = gate.statusOf(String(args.id));
        return e
          ? { ok: true, request: e, text: `${e.id} ${e.op} status=${e.status} expiresAt=${e.expiresAt}` }
          : { ok: false, text: `没有这个请求：${args.id}` };
      }
      const pending = gate.statusOf();
      const tail = gate.readLedgerTail(10);
      return { ok: true, pending, ledger: tail, text: `待批 ${pending.length} 条；台账最近 ${tail.length} 行` };
    },
  );

  // ── 脚本级越权审批（gate_script）：审脚本不审命令 ────────────────
  const defScriptRequest = gateToolDef(
    'gate_script_request',
    'Request approval to run one whole PowerShell script once. Registers its path and sha256; approval is a one-shot token.',
    {
      type: 'object', additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'Script path (must live under %DSH_HOME%\\gate\\scripts).' },
        purpose: { type: 'string', description: 'Why this script is needed (audited).' },
      },
      required: ['path', 'purpose'],
    },
    async ({ args, actor, state, ctxArg }) => {
      const r = scriptGate.requestScript({ actor, scriptPath: args.path, purpose: args.purpose });
      if (!r.ok) return { ok: false, status: r.status, text: r.text };
      const approver = approverOf(state);
      if (approver) {
        relay(ctxArg, approver, `【脚本待批】\n路径：${args.path}\n哈希：${String(r.sha || '').slice(0, 19)}…\n用途：${args.purpose}\nid：${r.id}\n批准：gate_script_decide({id:"${r.id}",decision:"approve"})`, actor);
      }
      return { ok: true, id: r.id, sha: r.sha, text: r.text };
    },
  );

  const defScriptDecide = gateToolDef(
    'gate_script_decide',
    'Approve or deny one pending script request. Only the configured approver or the user may decide.',
    {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'deny'] },
        reason: { type: 'string' },
      },
      required: ['id', 'decision'],
    },
    async ({ args, actor, role, state }) => {
      if (!role.isHuman && !role.isApprover) return { ok: false, text: `无权限：只有权限管理员（${approverOf(state)}）或用户能审批` };
      const r = scriptGate.decideScript({ id: String(args.id || ''), decision: String(args.decision || ''), decider: role.isHuman ? 'user' : actor });
      return { ok: r.ok, status: r.status, text: r.text };
    },
  );

  const defScriptRun = gateToolDef(
    'gate_script_run',
    'Run one approved script once (host-side, one shot). Rejects when not approved, already used, or the file changed after approval.',
    {
      type: 'object', additionalProperties: false,
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    async ({ args, actor }) => {
      const r = await scriptGate.runScript({ id: String(args.id || ''), actor });
      return r;
    },
  );

  // 2026-11-19（用户批准）：一票否决工具，只给监督人与用户。
  const defVeto = gateToolDef(
    'gate_veto',
    'One-shot veto over an approved-but-not-yet-executed request. Only the supervisor (PicoMode) or the user may veto; an already-executed grant cannot be undone.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Request id to veto.' },
        reason: { type: 'string', description: 'Why (audited).' },
      },
      required: ['id'],
    },
    async ({ args, actor, role, ctxArg }) => {
      const id = String(args.id || '');
      if (!id) return { ok: false, text: 'id 不能为空' };
      if (!role.isHuman && actor !== SUPERVISOR) {
        return { ok: false, text: '无权限：只有监督人（PicoMode）或用户能行使否决权' };
      }
      let r = gate.veto({ id, decider: role.isHuman ? 'user' : actor, reason: args.reason });
      // 脚本类请求走脚本台账（gate_veto 也要能对上）
      if (!r.ok && (r.status === 'unknown' || /没有这个请求/.test(r.text || ''))) {
        r = scriptGate.vetoScript({ id, decider: role.isHuman ? 'user' : actor, reason: args.reason });
      }
      if (r.ok) {
        try {
          relay(ctxArg, SUPERVISOR,
            `【闸门否决】${id} 已被 ${role.isHuman ? 'user' : actor} 否决\n理由：${args.reason || '（无）'}\n该 gate_ok 立即失效。`,
            actor);
        } catch { /* 通知失败不影响否决 */ }
      }
      return { ok: r.ok, status: r.status, text: r.text };
    },
  );

  for (const def of (legacyGateTools ? [defRequest, defDecide, defStatus, defScriptRequest, defScriptDecide, defScriptRun, defVeto] : [])) {
    ctx.effect(() => ctx.tools.register(def), `dsh-admin-gate: ${def.name}`);
  }
  log('apply: gate tools registered = gate_request,gate_decide,gate_status');

  // 工具执行前硬拦：危险操作没有有效 gate_ok 就拒绝
  try {
    ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
      if (!enforceHooks) return next();
      const op = gate.classifyOp(exec && exec.name, exec && exec.arguments);
      if (!op) return next();
      const agentId = String((exec && exec.agent && exec.agent.id) || '');

      const token = gate.extractToken(exec && exec.arguments);
      const verdict = gate.authorizationFor({ agentId, op, token });
      if (!verdict.ok) return { kind: 'deny', reason: verdict.reason };
      gate.consume(verdict.id);
      return next();
    }), 'dsh-admin-gate: pre-execute gate');
    log('apply: pre-execute gate installed');
  } catch (err) {
    log(`apply: pre-execute gate THREW ${err && err.message ? err.message : String(err)}`);
  }

  // 超时默认拒绝：每 30 秒扫一次
  // ── 会话级设置：生效逻辑 ────────────────────────────────────────
  activeCtx = ctx;
  // ── 会话设置：启动快照 + 服务 ─────────────────────────────────────
  // 用户明确要求"仅在 DSH 启动时检查一次"：这里扫一遍 session-settings，算出每个会话的身份文本；
  // 之后 identity 的每一步装配只读 BOOT_IDENTITY，不再读盘。改设置后必须重启 DSH 才生效。
  try {
    BOOT_IDENTITY.clear();
    for (const [sid, text] of buildIdentitySnapshot()) BOOT_IDENTITY.set(sid, text);
    log(`identity snapshot: ${BOOT_IDENTITY.size} sessions`);
  } catch (err) {
    log(`identity snapshot failed: ${err && err.message ? err.message : String(err)}`);
  }
  // 服务契约固定：get(agentId, key, fallback)。它不缓存——调用方是"一次工具调用/一次请求"级别，
  // 现读文件代价可忽略，也让其它包（web-search 等）总能拿到最新值。
  const sessionSettingsService = {
    resolve(agentId) { return readSessionSettings(String(agentId || '')); },
    get(agentId, key, fallback) {
      const v = readSessionSettings(String(agentId || ''))[key];
      return v === undefined ? fallback : v;
    },
  };
  try {
    if (typeof ctx.provide === 'function') {
      ctx.provide('sessionSettings');
      ctx.sessionSettings = sessionSettingsService;
    } else if (typeof ctx.set === 'function') {
      ctx.set('sessionSettings', sessionSettingsService);
    } else {
      log('apply: 无法注册 sessionSettings（ctx.provide/ctx.set 均不可用）');
    }
    log('apply: sessionSettings service registered');
  } catch (err) { log(`apply: sessionSettings register THREW ${err && err.message}`); }

  // 并行工具调用排队（每会话）
  const running = new Map(); // agentId → count
  const waiters = []; // { agentId, resolve }
  function slotFree(agentId, limit) {
    return (running.get(agentId) || 0) < limit;
  }
  function takeSlot(agentId) { running.set(agentId, (running.get(agentId) || 0) + 1); }
  function releaseSlot(agentId) {
    const n = (running.get(agentId) || 1) - 1;
    if (n <= 0) running.delete(agentId); else running.set(agentId, n);
    for (let i = 0; i < waiters.length; i++) {
      if (slotFree(waiters[i].agentId, waiters[i].limit)) { const w = waiters.splice(i, 1)[0]; w.resolve(); return; }
    }
  }
  async function acquireSlot(agentId, limit) {
    if (slotFree(agentId, limit)) { takeSlot(agentId); return; }
    const started = Date.now();
    await new Promise((resolve) => { waiters.push({ agentId, limit, resolve }); });
    if (Date.now() - started > 5000) log(`排队超过 5s：${agentId} 等待并行槽位`);
    takeSlot(agentId);
  }

  // 生效逻辑：终端超时/输出上限、并行数、子智能体限制
  try {
    ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
      try {
        if (!enforceHooks) return next();
      const agentId = String((exec && exec.agent && exec.agent.id) || '');
      const name = String((exec && exec.name) || '');
      const st = agentId ? readSessionSettings(agentId) : {};
      const args = (exec && exec.arguments) || {};

      // 终端超时/输出上限：**不改参数**。
      // `tools/pre-execute` 是 waterfall，返回值只有 allow/deny/cancel/ask，没有"返回改写后的参数"这条路；
      // `exec.arguments` 在契约里就是 readonly，实测还是冻结对象 —— 原地赋值会抛
      // "Cannot assign to read only property 'timeoutMs'"，而且直接冒给模型。
      // 所以这里只把会话级上限记一条日志（每个「会话+键+值」只记一次），并通过 sessionSettings
      // 服务暴露出去，由终端工具自己读取（见 docs/补丁-官方包-会话设置.md）。
      const isTerminal = /^(pwsh|powershell|bash|sh|terminal|shell)$/i.test(name);
      if (isTerminal) {
        if (st.terminalTimeoutMs !== undefined) noteTerminalOverride(agentId, 'timeoutMs', st.terminalTimeoutMs);
        if (st.terminalMaxOutputBytes !== undefined) noteTerminalOverride(agentId, 'maxOutputBytes', st.terminalMaxOutputBytes);
      }

      // 子智能体：模型白名单 / 并发 / 递归深度
      if (/^subagent(_fork)?$/i.test(name)) {
        const allow = st.subagentModels;
        if (Array.isArray(allow) && allow.length > 0) {
          const want = String((args && (args.model || args.provider)) || '');
          if (want && !allow.some((a) => String(a).includes(want))) {
            return { kind: 'deny', reason: `子代理模型不在白名单：${want}` };
          }
        }
        if (st.subagentMaxParallel !== undefined && st.subagentMaxParallel > 0) {
          const used = running.get(agentId) || 0;
          if (used >= st.subagentMaxParallel) return { kind: 'deny', reason: `子代理并发已达上限 ${st.subagentMaxParallel}` };
        }
        if (st.subagentMaxDepth !== undefined && typeof args.depth === 'number' && args.depth >= st.subagentMaxDepth) {
          return { kind: 'deny', reason: `子代理递归深度超限 ${st.subagentMaxDepth}` };
        }
      }

      // 并行工具调用数：排队等待而非拒绝
      const limit = Number(st.toolParallelism) > 0 ? Number(st.toolParallelism) : 0;
      if (!agentId || !limit) return next();
      await acquireSlot(agentId, limit);
      try {
        return await next();
      } finally {
        releaseSlot(agentId);
      }
      } catch (err) {
        // 这个钩子的任何异常都不许冒给模型：记一行日志、放行调用。
        // 之前正因为原地改只读参数抛 TypeError，模型看到的是
        // "Cannot assign to read only property 'timeoutMs'"，等于把工具用挂了。
        log(`pre-execute hook failed (ignored, call allowed): ${err && err.message ? err.message : String(err)}`);
        return next();
      }
    }), 'dsh-admin-gate: session settings enforcement');
    log('apply: session settings enforcement installed');
  } catch (err) { log(`apply: enforcement hook THREW ${err && err.message}`); }

  const toolCounters = new Map(); // sessionId → 本步已调用工具数

  try {
    ctx.effect(() => ctx.on('agent/pre-step', (payload, next) => {
      try {
        const id = payload && payload.agent && payload.agent.id;
        if (id) toolCounters.set(String(id), 0);
      } catch { /* ignore */ }
      return next();
    }), 'dsh-admin-gate: reset step tool counter');
  } catch (err) { log(`apply: pre-step hook THREW ${err && err.message}`); }

  // 身份提示词：agent 创建时注册一次，text 只从**启动快照**取（用户要求：仅启动时检查一次）。
  // 所以改了会话设置里的身份提示词，必须重启 DSH 才生效——界面上也这么写。
  try {
    ctx.effect(() => ctx.on('agent/created', (payload) => {
      try {
        const agent = payload && payload.agent;
        if (!agent || !agent.id) return;
        const agentId = String(agent.id);
        const sp = agent.ctx && typeof agent.ctx.get === 'function' ? agent.ctx.get('systemPrompt') : undefined;
        if (!sp || typeof sp.context !== 'function') return;
        const dispose = sp.context({
          name: 'session-identity',
          order: 10,
          // 空字符串 = 本步不注入身份；契约要求每次返回 string，不能返回 undefined。
          text: () => BOOT_IDENTITY.get(agentId) ?? '',
        });
        if (typeof dispose === 'function') ctx.effect?.(() => dispose, 'dsh-admin-gate: session identity');
        log(`identity context registered for ${agentId} (boot snapshot, ${BOOT_IDENTITY.has(agentId) ? 'has' : 'no'} text)`);
      } catch (err) { log(`identity context registration failed: ${err && err.message}`); }
    }), 'dsh-admin-gate: identity injection');
  } catch (err) { log(`apply: agent-created hook THREW ${err && err.message}`); }

  // 单步工具上限 + 子代理模型/并发限制
  try {
    ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
      try {
        if (!enforceHooks) return next();
        const agentId = String((exec && exec.agent && exec.agent.id) || '');
        if (!agentId) return next();
        const st = readSessionSettings(agentId);
        const name = String((exec && exec.name) || '');

        if (st.maxToolCallsPerStep > 0) {
          const used = (toolCounters.get(agentId) || 0) + 1;
          toolCounters.set(agentId, used);
          if (used > st.maxToolCallsPerStep) {
            return { kind: 'deny', reason: `已达本次上限：会话设置规定单步最多 ${st.maxToolCallsPerStep} 次工具调用` };
          }
        }

        if ((name === 'subagent' || name === 'subagent_fork') && Array.isArray(st.subagentModels) && st.subagentModels.length) {
          const a = exec.arguments || {};
          const route = a.provider && a.model ? `${a.provider}/${a.model}` : '';
          if (route && !st.subagentModels.includes(route)) {
            return { kind: 'deny', reason: `子代理模型 ${route} 不在本会话允许列表（会话设置）` };
          }
        }

        if (name === 'subagent' && st.maxSubagents > 0) {
          const subs = ctx.get ? ctx.get('subagents') : undefined;
          if (subs && typeof subs.listChildren === 'function') {
            const kids = await Promise.resolve(subs.listChildren(agentId)).catch(() => []);
            const active = (Array.isArray(kids) ? kids : []).filter((k) => k && (k.running === true || k.status === 'running')).length;
            if (active >= st.maxSubagents) {
              return { kind: 'deny', reason: `子代理并发已达上限 ${st.maxSubagents}（会话设置）` };
            }
          }
        }
      } catch (err) {
        log(`session-settings enforce THREW ${err && err.message}`);
      }
      return next();
    }), 'dsh-admin-gate: session settings enforcement');
    log('apply: session-settings enforcement installed');
  } catch (err) { log(`apply: enforcement hook THREW ${err && err.message}`); }

  try {
    const timer = setInterval(() => { try { gate.sweepExpired(); } catch { /* ignore */ } }, 30_000);
    if (timer.unref) timer.unref();
    ctx.effect(() => () => clearInterval(timer), 'dsh-admin-gate: gate sweeper');
    log('apply: gate sweeper started');
  } catch (err) {
    log(`apply: sweeper THREW ${err && err.message ? err.message : String(err)}`);
  }

  // GUI 的数据/动作入口（浏览器同源 fetch）
  // 可选依赖缺失时明确降级（不静默吞）
  if (!(ctx.get && ctx.get('settings'))) log('inject 缺失: settings，已降级');
  if (!(ctx.get && ctx.get('subagents'))) log('inject 缺失: subagents，已降级');

  const webServer = ctx.get ? ctx.get('webServer') : undefined;
  if (!webServer || typeof webServer.register !== 'function') {
    log('apply: webServer 不存在或不可用 -> 路由未注册（工具仍可用）');
  } else {
    try {
      ctx.effect(() => {
        const dispose = webServer.register({ kind: 'prefix', path: '/.dsh-admin-gate', handler: handleHttpRequest });
        log(`apply: route registered -> /.dsh-admin-gate, disposer=${typeof dispose}`);
        return typeof dispose === 'function' ? dispose : () => {};
      }, 'dsh-admin-gate: gui route');
    } catch (err) {
      log(`apply: route register THREW ${err && err.message ? err.message : String(err)}`);
    }
  }
}

/** 供自测/外部复用（不依赖 ctx）。 */
export const _internals = { PERMISSIONS, readState, writeState, PM_DIR, STATE_FILE, AUDIT_FILE, normalizeSessionId, AUTHORIZER };

// 供自测使用（不参与运行期逻辑）
export const _test = { validateSessionSettings, readSessionSettings, writeSessionSettings, readSessionOverrides, readSessionDefaults, writeSessionDefaults, BOOT_IDENTITY, buildIdentitySnapshot, identityTextFromSettings, SESSION_DEFAULTS, IDENTITIES };









