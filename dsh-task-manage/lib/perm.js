/**
 * dsh-task-manage · 权限表（纯逻辑，无 IO / 无 Cordis，可直接在 PC 上测）
 * =====================================================================
 * 依据：docs/任务接口-设计稿.md（v3，2026-12-04）
 *   · 五个工具、`action` 第一参数；
 *   · 组级权限 + 少量动作级覆盖；
 *   · **Worker 看不到 task_manage / task_worker / task_repo，以及 task_board.delete**
 *     —— 被越权调用时只回「action 不合法」，真实原因写审计。
 *
 * 这一层只回答一个问题：**谁能对哪张卡做哪个动作**。
 * 不注册工具、不落盘、不读文件；审计由调用方挂 sink 决定去处。
 */

// ── 动作清单（一处定义，别处分组/权限都从这里派生）────────────────────

export const TOOL_ACTIONS = {
  task_manage: ['create', 'list', 'find', 'state', 'stop', 'cancel', 'rename', 'budget'],
  task_worker: ['create', 'spawn', 'move', 'list', 'find', 'state', 'stop', 'cancel'],
  task_round: ['state', 'next', 'ahead', 'back'],
  task_board: ['create', 'list', 'find', 'delete'],
  task_repo: ['list', 'checkpoint', 'rewind', 'log'],
  // 2026-12-15 接线（用户拍板）：rounds.js → 新工具 task_rounds；workspace.js → task_workspace
  task_rounds: ['new', 'find', 'delete', 'state', 'ahead', 'back', 'rollback'],
  task_workspace: ['init', 'clean', 'find', 'delete', 'push'],
};

/** 组默认放行身份（动作级覆盖见 ACTION_POLICY） */
const GROUP_POLICY = {
  task_manage: ['pm', 'approver'], // 简表：仅 PM / Approver
  task_worker: ['pm', 'approver'], // 简表：仅 PM / Approver
  task_round: ['member'],          // 逐动作覆盖
  task_board: ['member'],          // 逐动作覆盖
  task_repo: ['pm'],               // 仅 PM
  task_rounds: ['member'],         // 逐动作覆盖（ahead/back 由 rounds.js 另行分域）
  task_workspace: ['pm'],          // 手稿 P02：★ = PM only
};

/** 动作级覆盖；没写的动作沿用组默认 */
const ACTION_POLICY = {
  'task_round.state': { allow: ['member'] },
  'task_round.next': { allow: ['pm', 'tester', 'worker'] },
  'task_round.ahead': { allow: ['pm'] },
  'task_round.back': { allow: ['member'] },
  'task_board.delete': { allow: ['pm'], hiddenFromWorker: true },
  // ── rounds 新工具（手稿 P02：round★ delete 仅 PM；pio ahead/back 按域）──
  'task_rounds.new': { allow: ['member'] },
  'task_rounds.find': { allow: ['member'] },
  'task_rounds.state': { allow: ['member'] },
  'task_rounds.ahead': { allow: ['pm', 'worker', 'tester'] },
  'task_rounds.back': { allow: ['member'] },
  'task_rounds.rollback': { allow: ['pm'] },
  'task_rounds.delete': { allow: ['pm'] },
  // ── workspace（手稿 P02：init★/clean★/delete★/push★ = PM；find★☆ = PM + Tester）──
  'task_workspace.find': { allow: ['pm', 'tester'] },
};

/** 非管理员整组看不到的工具（调用一律「action 不合法」） */
const HIDDEN_GROUPS = new Set(['task_manage', 'task_worker', 'task_repo']);

/** 假话原文：越权时只许看到这一句 */
export const FAKE_DENY = 'action 不合法';

const ROLE_LABEL = {
  pm: '项目经理',
  approver: '权限管理员',
  tester: 'Tester',
  worker: 'Worker',
  member: '项目成员',
};

// ── 动作解析 ────────────────────────────────────────────────────────────

/**
 * 拆 `tool.action`（也容忍 `tool:action` / `tool/action`）。
 * @returns {{tool:string, name:string}|null}
 */
export function splitAction(action) {
  const raw = String(action ?? '').trim();
  const m = raw.match(/^([a-z_]+)[.:/]([a-z_]+)$/i);
  if (!m) return null;
  const tool = m[1].toLowerCase();
  const name = m[2].toLowerCase();
  if (!TOOL_ACTIONS[tool] || !TOOL_ACTIONS[tool].includes(name)) return null;
  return { tool, name };
}

/** 全部合法动作（`tool.action`），给测试/自检用 */
export const ALL_ACTIONS = Object.freeze(
  Object.entries(TOOL_ACTIONS).flatMap(([tool, names]) => names.map((n) => `${tool}.${n}`)),
);

/** 扁平权限表：动作 → { allow, hiddenFromWorker }（只读，供调用方展示/测试） */
export const PERMISSION_TABLE = Object.freeze(
  Object.fromEntries(ALL_ACTIONS.map((key) => {
    const tool = key.slice(0, key.indexOf('.'));
    const override = ACTION_POLICY[key] || {};
    return [key, Object.freeze({
      allow: Object.freeze([...(override.allow || GROUP_POLICY[tool])]),
      hiddenFromWorker: override.hiddenFromWorker === true,
    })];
  })),
);

// ── 身份判定 ────────────────────────────────────────────────────────────

/**
 * 从 actor + task 推身份。纯函数，不信任 actor 自称的 isPM 之外的东西：
 * PM 身份只认 task.owner / task.roles.manager；Approver 只认 globalRoles。
 *
 * @param {{sessionId?:string,id?:string,globalRoles?:string[],isApprover?:boolean}} actor
 * @param {object|null} task
 */
/** actor 可能是字符串（'m1'）或对象（{sessionId} / {id}）；统一取出 id。 */
export function actorIdOf(actor) {
  if (typeof actor === 'string') return actor.trim();
  return String((actor && (actor.sessionId || actor.id)) || '');
}

export function identityOf(actor, task) {
  const id = actorIdOf(actor);
  const roles = (task && task.roles) || {};
  const owner = String((task && task.owner) || '');
  const managerRole = String(roles.manager || '');
  const testerRole = String(roles.tester || '');
  const bound = String((task && task.boundSession) || '');
  const members = Array.isArray(task && task.members) ? task.members.map(String) : [];

  const isOwner = !!id && id === owner;
  const isManagerRole = !!id && id === managerRole;
  const isTester = !!id && id === testerRole;
  const isBoundWorker = !!id && id === bound;
  const isListedMember = members.includes(id);
  const isMember = isOwner || isManagerRole || isTester || isBoundWorker || isListedMember;

  const globalRoles = actor && typeof actor === 'object' && Array.isArray(actor.globalRoles) ? actor.globalRoles : [];
  const isApprover = (actor && typeof actor === 'object' && actor.isApprover === true) || globalRoles.includes('approver');
  const isPM = isOwner || isManagerRole;

  return {
    id, isOwner, isManagerRole, isPM, isTester, isBoundWorker, isListedMember, isMember, isApprover,
    isStaff: isPM || isApprover,          // 可信人员：PM / 权限管理员
    isOutsider: !isMember && !isApprover, // 项目外的人
  };
}

/** 身份 → 角色标签（pm / approver / tester / worker / member） */
export function roleTags(ident) {
  const tags = new Set();
  if (ident.isPM) tags.add('pm');
  if (ident.isApprover) tags.add('approver');
  if (ident.isTester) tags.add('tester');
  if (ident.isMember) tags.add('worker'); // 项目成员含 owner/manager/tester/bound/members，均视为 worker 侧
  if (ident.isMember || ident.isApprover) tags.add('member'); // approver 可读状态/留言，但不是 manager
  return tags;
}

// ── 审计入口 ────────────────────────────────────────────────────────────

let auditSink = null;

/**
 * 挂审计出口（例如写 %TEMP% 的 jsonl）。
 * 传 null 取消。返回旧 sink。
 */
export function setAuditSink(fn) {
  const prev = auditSink;
  auditSink = typeof fn === 'function' ? fn : null;
  return prev;
}

/** 造一条审计记录（纯函数，不发送）。 */
export function denialRecord(ident, action, real, extra = {}) {
  return {
    at: new Date().toISOString(),
    actor: ident.id || '',
    action: String(action ?? ''),
    real,
    ...extra,
  };
}

/** 送审计；sink 抛错也吞掉（审计不能反过来弄坏鉴权）。 */
function emitAudit(record) {
  try {
    if (auditSink) auditSink(record);
  } catch { /* ignore */ }
  return record;
}

// ── 主入口 ──────────────────────────────────────────────────────────────

/**
 * 鉴权。
 *
 * @param {object} actor  { sessionId | id, globalRoles?, isApprover? }
 * @param {string} action `task_manage.create` / `task_round.ahead` …
 * @param {object|null} task 目标卡（取 owner / roles / members / boundSession）
 * @returns {{ok:true, action:string, identity:object}
 *          |{ok:false, error:string, fake:boolean, audit:object}}
 */
export function can(actor, action, task) {
  const ident = identityOf(actor, task);
  const tags = roleTags(ident);
  const parsed = splitAction(action);

  // 1) 不认识的动作：统一回「action 不合法」，审计记"不在权限表里"
  if (!parsed) {
    const record = emitAudit(denialRecord(ident, action, '未知动作：不在权限表里', { fake: true }));
    return { ok: false, error: FAKE_DENY, fake: true, audit: record };
  }

  const key = `${parsed.tool}.${parsed.name}`;
  const policy = PERMISSION_TABLE[key];

  // 2) 项目外的人：任何动作都回假话（2026-12-05 返工：外人不得探知任何接口存在）
  if (ident.isOutsider) {
    const record = emitAudit(denialRecord(
      ident, key,
      `外人：actor 不在 owner / roles / members / boundSession 里，无权访问 ${key}`,
      { fake: true, outsider: true },
    ));
    return { ok: false, error: FAKE_DENY, fake: true, audit: record };
  }

  // 3) 非管理员看不到的组 / 动作：成员（含未绑卡）、Worker、Tester 一律回假话
  const hidden = policy.hiddenFromWorker || HIDDEN_GROUPS.has(parsed.tool);
  if (hidden && !ident.isStaff) {
    const who = ident.isTester ? 'Tester' : ident.isBoundWorker ? 'Worker' : '项目成员';
    const record = emitAudit(denialRecord(
      ident, key,
      `越权：${key} 对${who}不可见（应仅由 ${policy.allow.map((r) => ROLE_LABEL[r] || r).join('/')} 调用）`,
      { fake: true, hidden: true },
    ));
    return { ok: false, error: FAKE_DENY, fake: true, audit: record };
  }

  // 4) 正常判定
  const allowed = policy.allow.some((r) => tags.has(r));
  if (allowed) return { ok: true, action: key, identity: ident };

  const need = policy.allow.map((r) => ROLE_LABEL[r] || r).join(' / ');
  const have = [...tags].map((r) => ROLE_LABEL[r] || r).join(' / ') || '无项目角色';
  const real = `权限不足：${key} 仅限 ${need}（当前：${have}）`;
  const record = emitAudit(denialRecord(ident, key, real, { fake: false }));
  return { ok: false, error: real, fake: false, audit: record };
}

/** 便捷版：不通过就抛错（抛的是与 can 相同的文案，绝不含真实原因）。 */
export function assertCan(actor, action, task) {
  const r = can(actor, action, task);
  if (!r.ok) {
    const err = new Error(r.error);
    err.code = 'DENIED';
    err.fake = r.fake;
    throw err;
  }
  return r;
}


