/**
 * dsh-task-manage —— 任务卡 + 状态机（V1.6 核心，不做 UI）
 * =====================================================================
 * 依据：DeepSeekCode\docs\手稿\2026-12-02-记忆层级与插件完善\转写.md
 *   丙（任务流控 V1.6）/ 丁（任务卡字段表 + 状态机）
 *
 * 解决的问题（手稿原话）：Manager/Worker/Tester 之间"任务中心传递"没有载体，
 * Worker 汇报可信度低、AI 有惰性、检查流于形式。任务卡把"目标/分步/检验/紧迫度"
 * 变成**强制填写的项**，状态机把"什么时候该谁上场"变成**代码约束**，而不是提示词里的一句话。
 *
 * 本版只做核心：五个工具 + 状态机 + 门禁 + 字段校验。
 * 不做：UI、熔断的自动执行（只提供 fuseHits 给上层）、用户话 token 的真实映射（先占位）。
 *
 * 存储：%DSH_HOME%\dsh-task-manage\tasks.json（tmp→rename 原子写；坏文件改名留证）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { can as permCan, PERMISSION_TABLE } from './lib/perm.js';
import { next as roundNext, ahead as roundAhead, back as roundBack, statusLine as roundStatusLine } from './lib/round.js';
import { attachRepo, recordCommit, addCheckpoint, repoStatus, branchNameFor, rewind as repoRewind } from './lib/repo.js';

import {
  STAGES, PHASES, PHASE_CN,
  validateCreate, validatePatch, roleOf, canChangeStatus, transition, view, charLen, LIMITS,
  fuseMeta, allowedNextActions, previewGoal, matchesStatus, shouldKeepAlive, shouldNudgeNow, resolveKeepAlive, canCreateTask, ownerShort, canChangeOwner,
} from './lib/task.js';
import { attachHost as attachWorkerHost, isPaused as isWorkerPaused } from './lib/workers.js';
// 12-15 接线：三个 12-08 遗留模块（与 workers.js 同层，先把模块装进来；
// 工具层怎么接见同目录《接线待拍板.md》）
import * as roundsLib from './lib/rounds.js';
import * as workspaceLib from './lib/workspace.js';
import * as rateLib from './lib/rate.js';

export const name = '@local/dsh-task-manage';

/** rate.js 的插件级限速状态（apply 时创建；调用点待拍板） */
let RATE_STATE = null;
export const inject = { tools: { required: true } };

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const STATE_DIR = path.join(DSH_HOME, 'dsh-task-manage');
const STATE_FILE = path.join(STATE_DIR, 'tasks.json');
/** 维持台账（模块级：TOOLS 的 execute 与 apply 的定时器共用） */
// ── 身份提示词注入（2026-12-05 从 dsh-admin-gate 并入）────────────────────
// 用户定的语义：**启动快照** —— apply() 时把 session-settings 扫一遍算好身份文本，
// 之后 agent 装配只读这份 Map，绝不读盘；所以改了设置必须重启 DSH 才生效。
const IDENTITY_SETTINGS_DIR = path.join(DSH_HOME, 'session-settings');

/** 各身份的一句话默认文案（identityPrompt 为空时用） */
export const IDENTITY_DEFAULTS = {
  manager: '你是本项目管理员，负责派活、验收与协调。',
  approver: '你是权限管理员，负责审批越权与重启表决。',
  worker: '你是本项目 Worker，按任务卡推进并交付。',
  other: '你是本机助手，按用户当前指令行事。',
};

/** 读一个会话的设置文件；不存在/损坏都返回 null（不抛、不崩）。 */
export function readIdentitySettings(sessionId) {
  try {
    const raw = fs.readFileSync(path.join(IDENTITY_SETTINGS_DIR, `${String(sessionId || '')}.json`), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

/** 由设置算身份文本：identityPrompt 优先，否则按身份给默认句；没有身份设置 ⇒ '' */
export function identityTextFor(sessionId) {
  const st = readIdentitySettings(sessionId);
  if (!st) return '';
  const identity = String(st.identity || '').trim();
  const prompt = typeof st.identityPrompt === 'string' ? st.identityPrompt.trim() : '';
  const body = prompt || IDENTITY_DEFAULTS[identity] || '';
  if (!body) return '';
  return `【会话设置·身份：${identity || 'worker'}】\n${body}`;
}

/** 扫一遍 session-settings 建启动快照（只在 apply 时调一次） */
export function buildIdentitySnapshot() {
  const out = new Map();
  let names = [];
  try { names = fs.readdirSync(IDENTITY_SETTINGS_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_')); } catch { return out; }
  for (const name of names) {
    const sid = name.replace(/\.json$/, '');
    try {
      const text = identityTextFor(sid);
      if (text) out.set(sid, text);
    } catch { /* 单个文件坏了不影响其它 */ }
  }
  return out;
}

/** 启动快照：sessionId → 身份文本 */
export const BOOT_IDENTITY = new Map();

const keepalive = new Map();
/** apply() 注入的运行时上下文（工具 execute 在模块作用域，取不到 apply 的闭包） */
let activeCtx = null;

/** 状态文件读写（原子写 + 坏文件留证，与 session-trash 同一套规矩） */
export function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const tasks = raw && typeof raw.tasks === 'object' && raw.tasks ? raw.tasks : {};
    return { version: 1, tasks };
  } catch (e) {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const bad = `${STATE_FILE}.corrupt-${Date.now()}`;
        fs.renameSync(STATE_FILE, bad);
        console.error('[task-manage] 状态文件损坏，已备份到', bad, String((e && e.message) || e));
      }
    } catch { /* 留证失败不影响主流程 */ }
    return { version: 1, tasks: {} };
  }
}

export function save(state) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
    return { ok: true };
  } catch (e) {
    const error = String((e && e.message) || e);
    console.error('[task-manage] 写状态失败:', error);
    return { ok: false, error };
  }
}

/** 管理员名单（只读借用 dsh-admin-gate 的 pm/state.json） */
function adminList() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(DSH_HOME, 'pm', 'state.json'), 'utf8'));
    return (Array.isArray(parsed.admins) ? parsed.admins : []).map((a) => String((a && a.sessionId) || '')).filter(Boolean);
  } catch { return []; }
}

const render = (v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }];
const output = { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => render(v) };

function newTask(value, creator) {
  const now = new Date().toISOString();
  return {
    id: `task-${randomUUID().slice(0, 8)}`,
    name: value.name,
    goal: value.goal,
    steps: value.steps,
    checks: value.checks,
    urgency: value.urgency,
    fuse: value.fuse,                 // 隐藏键：任何视图都不外显
    status: { exploring: 'not_started', coding: 'not_started', testing: 'not_started' },
    board: [],
    userTokens: [],                   // V1.6 先占位
    owner: creator,                                  // 唯一归属（改它要走 task_update + 管理员）
    roles: { manager: creator, worker: null, tester: null },
    members: value.members,
    createdAt: now,
    updatedAt: now,
  };
}

function statusLine(status) {
  return STAGES.map((s) => `${s}=${PHASE_CN[status[s]] || status[s]}`).join('  ');
}

const EVENT_TEXT = {
  tester_wake: '已唤醒 Tester（coding 完成）',
  tester_pause: '已通知 Tester 暂停（coding 回退）',
  manager_notify: '已通知 Manager（testing 完成）',
};

const TOOLS = [
  {
    name: 'task_create',
    description: 'Create one task card (name 1-20 chars, goal 50-200 chars, steps/checks, urgency). The fuse field is hidden and never returned.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        name: { type: 'string', description: '任务名，1–20 字' },
        goal: { type: 'string', description: '目标，50–200 字（写不清就是没目标）' },
        steps: { type: 'array', items: { type: 'string' }, description: '分步工作流，每项 <200 字（Worker 可见）' },
        checks: { type: 'array', items: { type: 'string' }, description: '检验重点项，每项 <50 字' },
        urgency: { type: 'string', description: '紧迫程度，1–10 字（例：紧急 / 一般 / 低）' },
        fuse: { type: 'object', description: '隐藏熔断上限 {time, money, token}；不会回显' },
        members: { type: 'array', items: { type: 'string' }, description: '本项目成员会话 id（创建者自动是 manager）' },
      },
      required: ['name', 'goal'],
    },
    output,
    async execute(args, exec) {
      const creator = String((exec && exec.agent && exec.agent.id) || '');
      if (!creator) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      // 归属模型：只有管理员能建卡，建卡者即唯一 owner
      const admins = adminList();
      if (!canCreateTask(creator, admins)) return { ok: false, text: '只有管理员能创建任务卡（创建者即唯一 owner）' };
      const v = validateCreate(args || {});
      if (!v.ok) return { ok: false, code: v.code, text: v.error };

      const state = load();
      const task = newTask(v.value, creator);
      state.tasks[task.id] = task;
      const w = save(state);
      if (!w.ok) return { ok: false, text: `写盘失败：${w.error}` };

      /*
       * 改进 1（用户实测反馈，最重要的一条）：回执必须能证明"东西真的写进去了"。
       * 所以这里给一份字段完整性摘要：名称 / 目标字数 / 步骤条数 / 检查项条数 /
       * 紧急程度 / 成员数 / 熔断是否已设（**只给 fuse_set，不给数值**）。
       * 没有这份回执，后面状态机与 fuse 的验证全都失去基准。
       */
      const fm = fuseMeta(task);
      const summary = {
        name: task.name,
        goal_chars: charLen(task.goal),
        steps: task.steps.length,
        checks: task.checks.length,
        urgency: task.urgency,
        members: 1 + task.members.length,   // 创建者本人 + 显式成员
        fuse_set: fm.fuse_set,
        fuse_dims: fm.fuse_dims,
        status: { ...task.status },
      };
      return {
        ok: true,
        id: task.id,
        summary,
        allowed: allowedNextActions(task, 'manager'),
        task: view(task, 'manager'),
        text: [
          `已建任务 ${task.id}：${task.name}`,
          `字段：目标 ${summary.goal_chars} 字 / 步骤 ${summary.steps} 条 / 检查 ${summary.checks} 条 / 紧迫「${summary.urgency}」/ 成员 ${summary.members} 人`,
          `熔断：${summary.fuse_set ? `已设置（${summary.fuse_dims.join('+')}，数值不外显）` : '未设置'}`,
          `状态 ${statusLine(task.status)}`,
          `可做的下一步：${allowedNextActions(task, 'manager').join(', ') || '（无）'}`,
        ].join('\n'),
      };
    },
  },
  {
    name: 'task_update',
    description: 'Update task card fields (name/goal/steps/checks/urgency/fuse). Only project members may edit.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: '任务 id' },
        name: { type: 'string' }, goal: { type: 'string' },
        steps: { type: 'array', items: { type: 'string' } },
        checks: { type: 'array', items: { type: 'string' } },
        urgency: { type: 'string' },
        fuse: { type: 'object', description: '隐藏熔断上限（改了不回显）' },
        members: { type: 'array', items: { type: 'string' }, description: '成员会话 id 列表（keepAlive 靠它找人）' },
        roles: { type: 'object', description: '角色映射 {manager, worker, tester}' },
      },
      required: ['id'],
    },
    output,
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      const state = load();
      const task = state.tasks[String(args.id || '')];
      if (!task) return { ok: false, text: `找不到任务 ${args.id}` };
      const role = roleOf(task, actor);
      if (!canChangeStatus(role)) return { ok: false, text: '不是本项目成员，不能修改任务卡' };

      const patch = { ...args };
      delete patch.id;
      // 2026-12-04 评审：members / roles 也要能改（否则真实卡 members 全空、keepAlive 空转）
      const rawMembers = Array.isArray(patch.members) ? patch.members.map(String).filter(Boolean) : null;
      const rawRoles = patch.roles && typeof patch.roles === 'object'
        ? { ...(task.roles || {}), ...Object.fromEntries(Object.entries(patch.roles).map(([k, v]) => [k, v === null ? null : String(v)])) }
        : null;
      delete patch.members;
      delete patch.roles;
      const hasOnlyMembers = Object.keys(patch).length === 0 && (rawMembers !== null || rawRoles !== null);
      let v = { ok: true, value: {} };
      if (!hasOnlyMembers) {
        v = validatePatch(patch);
        if (!v.ok) return { ok: false, code: v.code, text: v.error };
      }
      if (rawMembers !== null) task.members = rawMembers;
      if (rawRoles !== null) task.roles = rawRoles;

      // 归属变更：只有管理员能改，且要换成真实存在的管理员会话
      if (patch.owner !== undefined) {
        const adminsNow = adminList();
        if (!canChangeOwner(actor, adminsNow)) return { ok: false, text: '只有管理员能改任务归属' };
        const next = String(patch.owner || '');
        if (!canCreateTask(next, adminsNow)) return { ok: false, text: '新 owner 必须是管理员会话' };
        if (next !== task.owner) { task.ownerPrev = task.owner; task.ownerChangedAt = new Date().toISOString(); }
        task.owner = next;
      }
      Object.assign(task, v.value);
      task.updatedAt = new Date().toISOString();
      const w = save(state);
      if (!w.ok) return { ok: false, text: `写盘失败：${w.error}` };
      return { ok: true, id: task.id, task: view(task, role), text: `已更新 ${task.id} 的 ${Object.keys(v.value).join(' / ')}` };
    },
  },
  {
    name: 'task_status',
    description: 'Advance or roll back one stage (exploring/coding/testing × start/complete/rollback). Runs the project state machine.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: '任务 id' },
        stage: { type: 'string', enum: STAGES },
        action: { type: 'string', enum: ['start', 'complete', 'rollback', 'pause', 'resume'] },
      },
      required: ['id', 'action'],
    },
    output,
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      const state = load();
      const task = state.tasks[String(args.id || '')];
      if (!task) return { ok: false, text: `找不到任务 ${args.id}` };
      const role = roleOf(task, actor);
      if (!canChangeStatus(role)) return { ok: false, text: '不是本项目成员，不能改状态' };

      // 暂停 / 恢复：不走阶段状态机，直接改任务级 paused（并立刻清维持计数）
      const act = String(args.action);
      const stageArg = String(args.stage || '');   // pause/resume 可省略
      if (act === 'pause' || act === 'resume') {
        const paused = act === 'pause';
        const oldLabel = task.paused === true ? '已暂停' : '运行中';
        // stage 对 pause/resume 没有意义，允许不传
        task.paused = paused;
        task.pausedReason = paused ? String(args.reason || '').slice(0, 100) : null;
        if (paused) keepalive.delete(task.id);      // 冻结：立刻停止一切唤醒并清账
        notifyManager(task, oldLabel, paused ? '已暂停' : '运行中', actor);
        task.updatedAt = new Date().toISOString();
        const w0 = save(state);
        if (!w0.ok) return { ok: false, text: `写盘失败：${w0.error}` };
        return {
          ok: true, id: task.id, paused,
          pausedReason: task.pausedReason,
          keepalive: paused ? 'frozen' : 'running',
          allowed: allowedNextActions(task, role),
          text: paused
            ? `${task.id} 已暂停${task.pausedReason ? `（${task.pausedReason}）` : ''}：维持已冻结，Worker 不再被唤醒`
            : `${task.id} 已恢复：维持重新生效`,
        };
      }

      const r = transition(task, { stage: stageArg, action: act }, role);
      if (!r.ok) {
        // 失败也把"当前允许做什么"带回去，省得调用方反复试错（改进 2）
        return {
          ok: false,
          code: r.code,
          text: `${r.error}\n当前允许的下一步：${allowedNextActions(task, role).join(', ') || '（无）'}`,
          allowed: allowedNextActions(task, role),
        };
      }

      const fromPhase = task.status[args.stage];
      const at = new Date().toISOString();
      task.status = r.status;
      task.updatedAt = at;
      const w = save(state);
      if (!w.ok) return { ok: false, text: `写盘失败：${w.error}` };

      const toPhase = task.status[args.stage];
      // 任务全部完成 ⇒ 停止维持（清账，不再唤醒）
      if (STAGES.every((s) => task.status[s] === 'completed')) keepalive.delete(task.id);
      const notes = r.events.map((e) => (e.kind === 'cascade'
        ? `${e.stage} 被连带置为${PHASE_CN[e.to]}`
        : (EVENT_TEXT[e.kind] || e.kind)));
      const allowed = allowedNextActions(task, role);
      return {
        ok: true,
        id: task.id,
        // 改进 2：迁移前后 + 时间 + 操作者 + 允许的下一步，一次给全
        from: { stage: args.stage, phase: fromPhase, label: PHASE_CN[fromPhase] },
        to: { stage: args.stage, phase: toPhase, label: PHASE_CN[toPhase] },
        at,
        by: actor,
        role,
        status: task.status,
        events: r.events,
        allowed,
        text: [
          `${task.id} ${args.stage}: ${PHASE_CN[fromPhase]} → ${PHASE_CN[toPhase]}（${args.action}）`,
          `时间 ${at}　操作者 ${actor}（${role}）`,
          `状态 ${statusLine(task.status)}`,
          ...(notes.length ? notes : []),
          `可做的下一步：${allowed.join(', ') || '（无）'}`,
        ].join('\n'),
      };
    },
  },
  {
    name: 'task_board',
    description: 'Append one message to the task board (max 100 chars). Members only.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: '任务 id' },
        text: { type: 'string', description: '留言内容，<100 字（read=true 时可省略）' },
        read: { type: 'boolean', description: 'true = 只读最近 10 条，不写' },
      },
      required: ['id'],
    },
    output,
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      const state = load();
      const task = state.tasks[String(args.id || '')];
      if (!task) return { ok: false, text: `找不到任务 ${args.id}` };
      const role = roleOf(task, actor);
      if (!canChangeStatus(role)) return { ok: false, text: '不是本项目成员，不能在留言板留言' };

      // 2026-12-04 评审：read=true 只读最近 10 条，不写
      if (args && args.read === true) {
        const all = Array.isArray(task.board) ? task.board : [];
        const tail = all.slice(-10);
        return {
          ok: true, id: task.id, count: all.length, messages: tail,
          text: tail.length === 0 ? '（留言板是空的）' : tail.map((m) => `[${m.at}] ${m.by}：${m.text}`).join('\n'),
        };
      }

      const text = String(args.text ?? '');
      if (charLen(text) < 1 || charLen(text) > LIMITS.boardMax) {
        return { ok: false, text: `留言必须是 1–${LIMITS.boardMax} 字（收到 ${charLen(text)} 字）` };
      }
      task.board.push({ at: new Date().toISOString(), by: actor, role, text });
      task.updatedAt = new Date().toISOString();
      const w = save(state);
      if (!w.ok) return { ok: false, text: `写盘失败：${w.error}` };
      return { ok: true, id: task.id, count: task.board.length, text: `已留言（第 ${task.board.length} 条）` };
    },
  },
  {
    name: 'task_list',
    description: 'List task cards visible to the caller (goal preview, urgency, fuse_set, updated_at; fuse values are never shown). Optional status= filter: running | completed | not_started | exploring | coding | testing | stage:phase.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: '可选：只看某一条' },
        status: { type: 'string', description: '可选过滤：running / completed / exploring / exploring:running …' },
      },
    },
    output,
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      const state = load();
      const ids = args && args.id ? [String(args.id)] : Object.keys(state.tasks);
      const rows = [];
      for (const id of ids) {
        const task = state.tasks[id];
        if (!task) continue;
        // 改进 3：按状态过滤，避免"一屏卡认不出是哪张"
        if (args && args.status && !matchesStatus(task, args.status)) continue;
        const role = roleOf(task, actor);
        const v = view(task, role);
        const fm = fuseMeta(task);
        const row = {
          id: task.id,
          name: task.name,
          goal_preview: previewGoal(task, 30),
          urgency: role === 'tester' ? null : task.urgency,
          fuse_set: fm.fuse_set,
          fuse_dims: fm.fuse_dims,
          status: { ...task.status },
          updated_at: task.updatedAt,
          owner: ownerShort(task.owner || (task.roles && task.roles.manager)),
          // 2026-12-04 评审：一行里能看出最后一条留言（40 字）
          board_last: ((task.board || []).length ? String(task.board[task.board.length - 1].text || '').slice(0, 40) : null),
          role,
        };
        rows.push({ role, task: v, row });
      }
      const text = rows.length === 0
        ? '（没有匹配的任务卡）'
        : rows.map((r) => [
          `- ${r.row.id}「${r.row.name}」 状态 ${statusLine(r.row.status)}`,
          `  ${r.row.goal_preview}`,
          `  紧迫=${r.row.urgency ?? '（Tester 不可见）'} 熔断=${r.row.fuse_set ? r.row.fuse_dims.join('+') : '未设'} 更新=${r.row.updated_at} 角色=${r.row.role}`,
        ].join('\n')).join('\n');
      return { ok: true, count: rows.length, tasks: rows, text };
    },
  },
];

/**
 * 构造一条「插进别人会话」的 inbox 消息。
 *
 * ⚠️ 必须带 `source`：v4 会话格式要求每条 message 都有 "producer-owned source kind"，
 *   缺了会让整份 session.v4.jsonl.zstd 在校验时被判 corrupt，
 *   该会话从此打不开（对话空白 / 轨迹卡在"正在加载"）——2026-12-04 事故根因。
 *   形状与 dsh-agent-bus 的 buildAgentMessage 保持一致。
 */
function buildInboxMessage(senderSessionId, text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'agent-message', form: 'relay', senderSessionId },
  };
}

/** 唤醒/插话一个会话（模块级：工具 execute 直接用 activeCtx） */
async function wakeMember(sessionId, text, senderSessionId = 'session-task-manage') {
  const ctx = activeCtx;
  if (!ctx) return false;
  try {
    const message = buildInboxMessage(senderSessionId, text);
    const agents = ctx.get ? ctx.get('agents') : undefined;
    const live = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
    if (live && typeof live.steer === 'function') { live.steer(message); return true; }
    const sc = ctx.get ? ctx.get('sessionController') : undefined;
    if (!sc || typeof sc.resolveAgent !== 'function') return false;
    const resolved = await Promise.resolve(sc.resolveAgent(sessionId));
    const agent = resolved && (resolved.agent || resolved.value || null);
    if (!agent || typeof agent.steer !== 'function') return false;
    agent.steer(message);
    return true;
  } catch { return false; }
}
/** 状态变更通知 owner/manager：一句话，≤60 字（用户明确不许长篇）。模块级，工具可直接调用。 */
function notifyManager(task, oldLabel, newLabel, actor) {
  const to = (task && (task.owner || (task.roles && task.roles.manager))) || null;
  if (!to) return;
  const line = `任务${task.id}：${oldLabel}→${newLabel} by ${actor}`.slice(0, 60);
  void wakeMember(to, line);
}

// ── 工作文件夹（task_workdir，2026-12-05）────────────────────────────────
// 手稿：agents/ 是工作文件夹的父目录，PM 全权分配，一个 Worker 一个，可转移。
const PROJECT_ROOT = process.cwd();
const AGENTS_DIR = path.join(PROJECT_ROOT, 'agents');
const WORKDIRS_FILE = path.join(STATE_DIR, 'workdirs.json');
const WORKDIR_AUDIT = path.join(STATE_DIR, 'workdir-audit.jsonl');

export function loadWorkdirs() {
  try {
    const parsed = JSON.parse(fs.readFileSync(WORKDIRS_FILE, 'utf8'));
    if (parsed && parsed.version === 1 && parsed.items && typeof parsed.items === 'object') return parsed;
  } catch { /* 不存在或坏文件都当空库 */ }
  return { version: 1, items: {} };
}

export function saveWorkdirs(next) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = `${WORKDIRS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, WORKDIRS_FILE);
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

function workdirAudit(rec) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(WORKDIR_AUDIT, `${JSON.stringify({ at: new Date().toISOString(), ...rec })}\n`, 'utf8');
  } catch { /* 审计失败不影响主流程 */ }
}

/**
 * 名字 → 绝对路径；**越界一律拒绝**。
 * 先按字符白名单挡掉 .. 与分隔符，再用 path.resolve 校验前缀（双保险）。
 */
export function resolveWorkdir(name) {
  const raw = String(name || '').trim();
  if (!raw) return { ok: false, code: 'bad_name', error: '工作文件夹名不能为空' };
  if (!/^[A-Za-z0-9._-]+$/.test(raw) || raw === '.' || raw === '..' || raw.includes('..')) {
    return { ok: false, code: 'bad_name', error: `工作文件夹名非法（只允许字母数字._-，且不得含 ..）：${raw}` };
  }
  const abs = path.resolve(AGENTS_DIR, raw);
  const prefix = AGENTS_DIR.endsWith(path.sep) ? AGENTS_DIR : AGENTS_DIR + path.sep;
  if (abs !== AGENTS_DIR && !abs.startsWith(prefix)) {
    return { ok: false, code: 'path_escape', error: `拒绝：路径越界（必须在 ${AGENTS_DIR} 下）` };
  }
  return { ok: true, abs, name: raw };
}

function dirStats(abs) {
  try {
    if (!fs.existsSync(abs)) return { exists: false, empty: true, files: 0 };
    const entries = fs.readdirSync(abs);
    let files = 0;
    const walk = (p) => entriesWalk(p);
    function entriesWalk(p) {
      for (const e of fs.readdirSync(p, { withFileTypes: true })) {
        const q = path.join(p, e.name);
        if (e.isDirectory()) entriesWalk(q); else files += 1;
      }
    }
    if (entries.length) walk(abs);
    return { exists: true, empty: entries.length === 0, files };
  } catch { return { exists: false, empty: true, files: 0 }; }
}

// ── 工作文件夹（task_workdir，2026-12-05）────────────────────────────────

export function apply(ctx, config = {}) {
  activeCtx = ctx;
  // ── 三模块接线（2026-12-15）──────────────────────────────────────────────
  // 与 workers.js 的 attachHost 同一层：把模块装进 index.js、让宿主可达。
  // 但 rounds/workspace/rate 三个模块**都不依赖宿主 ctx**（无 attachHost 语义），
  // 所以这里只做「建一份插件级状态」；真正接到工具上还缺三个决定，见《接线待拍板.md》：
  //   · rounds.js  与现有 task_round（round.js，按任务）是两套模型（按 commitname），动作名撞车；
  //   · workspace.js 没有对应工具名，且 perm 表没有它的动作位；
  //   · rate.js 是纯逻辑，谁调 pmTake / 谁持状态都没定。
  RATE_STATE = rateLib.createState();
  attachWorkerHost(ctx);   // task_worker 的暂停/恢复要调宿主 sessionController.cancel

  // ── 身份提示词注入（启动快照语义：改了设置必须重启 DSH 才生效）──
  for (const [sid, text] of buildIdentitySnapshot()) BOOT_IDENTITY.set(sid, text);
  ctx.effect(() => (typeof ctx.on === 'function' ? ctx.on('agent/created', (payload) => {
    try {
      const agent = payload && payload.agent;
      if (!agent || !agent.id) return;
      const agentId = String(agent.id);
      const sp = agent.ctx && typeof agent.ctx.get === 'function' ? agent.ctx.get('systemPrompt') : undefined;
      if (!sp || typeof sp.context !== 'function') return;
      // 名字用 task-manage-identity，避免与其它插件的 session-identity 撞名
      const dispose = sp.context({
        name: 'task-manage-identity',
        order: 10,
        // 空串 = 本会话不注入；契约要求每次返回 string，不能返回 undefined
        text: () => BOOT_IDENTITY.get(agentId) ?? '',
      });
      if (typeof dispose === 'function') ctx.effect?.(() => dispose, 'dsh-task-manage: identity context');
    } catch { /* 身份注入失败不能影响任务工具 */ }
  }) : () => {}), 'dsh-task-manage: identity injection');
  // ── 任务维持（keepAlive）：管理员建任务后自动把 Worker 唤醒到 ack/推进为止 ──
  const KA = {
    enabled: resolveKeepAlive(config),   // 默认开（2026-12-04 用户定）
    maxRetries: Number.isFinite(Number(config.maxRetries)) ? Number(config.maxRetries) : 10,
    gapMs: Number.isFinite(Number(config.gapMs)) ? Number(config.gapMs) : 60000,   // 2026-12-05 用户定：60s
  };
  /** 谁算 PM / Approver：管理员名单或身份设置里的 approver/manager。 */
  const isPMOrApprover = (actor) => {
    try {
      if (adminList().includes(actor)) return true;
      const parsed = JSON.parse(fs.readFileSync(path.join(DSH_HOME, 'session-settings', actor + '.json'), 'utf8'));
      const id = String((parsed && parsed.identity) || '');
      return id === 'approver' || id === 'manager';
    } catch { return false; }
  };
  const plain = (v) => JSON.parse(JSON.stringify(v));

  // ── 2026-12-15 接线：全局身份标签（task_rounds / task_workspace 用）─────
  // role 不取自 args：PM 来自管理员名单 / session-settings；tester / worker 来自任务卡的登记。
  const globalTags = (actor) => {
    const tags = new Set();
    if (isPMOrApprover(actor)) { tags.add('pm'); tags.add('approver'); tags.add('member'); }
    const tasks = Object.values((load().tasks) || {});
    if (tasks.some((x) => x && x.roles && x.roles.tester === actor)) { tags.add('tester'); tags.add('worker'); tags.add('member'); }
    else if (tasks.some((x) => x && (x.boundSession === actor || (Array.isArray(x.members) && x.members.includes(actor))))) { tags.add('worker'); tags.add('member'); }
    return tags;
  };
  const globalAllow = (actor, key) => {
    const row = PERMISSION_TABLE[key];
    if (!row) return false;
    const tags = globalTags(actor);
    return row.allow.some((r) => tags.has(r));
  };
  const roleOfCaller = (actor) => {
    const tags = globalTags(actor);
    if (tags.has('pm')) return 'pm';
    if (tags.has('tester')) return 'tester';
    if (tags.has('worker')) return 'worker';
    return 'other';
  };
  /** 派活类动作的 PM 限速（15 次/分钟，滑动窗口）；只有 pmTake 没过才返回拒绝对象。 */
  const rateAllow = (actor) => {
    if (!RATE_STATE) return null;
    const r = rateLib.pmTake(RATE_STATE, { actor, now: Date.now() });
    if (r && r.ok === false) return { ok: false, code: r.code || 'rate_limited', text: String(r.error || 'rate_limited') };
    return null;
  };
  const RATE_GATED = {
    task_manage: ['create', 'update', 'stop', 'cancel'],
    task_board: ['create', 'delete'],
    task_worker: ['create'],
  };
  const rateGate = (tool, action, actor) => {
    if (!(RATE_GATED[tool] || []).includes(action)) return null;
    return rateAllow(actor);
  };

  const defWorkdir = {
    name: 'task_workdir',
    description: 'Manage worker work folders under agents/ (PM only): create / bind / transfer / delete / list. Names are folder names; paths never escape agents/.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['create', 'bind', 'transfer', 'delete', 'list'], description: '要执行的动作' },
        name: { type: 'string', description: '工作文件夹名（create/bind/delete 必填）' },
        session: { type: 'string', description: 'bind：绑给哪个会话' },
        from: { type: 'string', description: 'transfer：原文件夹名' },
        to: { type: 'string', description: 'transfer：目标文件夹名' },
        force: { type: 'boolean', description: 'delete：目录非空时是否递归删除' },
        task: { type: 'string', description: 'list：可选，只列某任务相关的（展示用）' },
      },
      required: ['action'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }] },
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      if (!isPMOrApprover(actor)) return { ok: false, text: 'action 不合法' };
      const action = String((args && args.action) || '');

      if (action === 'list') {
        const db = loadWorkdirs();
        const rows = [];
        try {
          fs.mkdirSync(AGENTS_DIR, { recursive: true });
          for (const e of fs.readdirSync(AGENTS_DIR, { withFileTypes: true })) {
            if (!e.isDirectory()) continue;
            const abs = path.join(AGENTS_DIR, e.name);
            const st = dirStats(abs);
            rows.push({ name: e.name, session: (db.items[e.name] || {}).session || null, empty: st.empty, files: st.files, path: abs });
          }
        } catch { /* 目录不可读就当空 */ }
        return plain({ ok: true, count: rows.length, items: rows, text: rows.length ? rows.map((r) => r.name + '｜' + (r.session || '未绑定') + '｜' + (r.empty ? '空' : r.files + ' 个文件')).join('\n') : '还没有工作文件夹' });
      }

      if (action === 'create') {
        const r = resolveWorkdir(args && args.name);
        if (!r.ok) return { ok: false, code: r.code, text: r.error };
        if (fs.existsSync(r.abs)) return { ok: false, code: 'exists', text: '已存在同名工作文件夹：' + r.name };
        try { fs.mkdirSync(r.abs, { recursive: true }); } catch (e) { return { ok: false, code: 'create_failed', text: '建目录失败：' + (e && e.message ? e.message : String(e)) }; }
        const db = loadWorkdirs();
        db.items[r.name] = { session: null, createdAt: Date.now(), boundAt: null };
        const w = saveWorkdirs(db);
        if (!w.ok) return { ok: false, code: 'save_failed', text: '写 workdirs.json 失败：' + w.error };
        workdirAudit({ actor, action, target: r.name, detail: { path: r.abs } });
        return plain({ ok: true, name: r.name, path: r.abs, text: '已建 ' + r.abs });
      }

      if (action === 'bind') {
        const r = resolveWorkdir(args && args.name);
        if (!r.ok) return { ok: false, code: r.code, text: r.error };
        const session = String((args && args.session) || '').trim();
        if (!session) return { ok: false, code: 'bad_session', text: 'bind 需要 session（worker 会话 id）' };
        const db = loadWorkdirs();
        const cur = db.items[r.name];
        if (!cur) return { ok: false, code: 'not_found', text: '没有这个工作文件夹：' + r.name };
        if (cur.session && cur.session !== session) {
          return { ok: false, code: 'already_bound', text: r.name + ' 已绑给 ' + cur.session + '；要改派请用 transfer' };
        }
        const occupied = Object.entries(db.items).find(([n, v]) => n !== r.name && v && v.session === session);
        if (occupied) return { ok: false, code: 'session_taken', text: session + ' 已绑在 ' + occupied[0] + '；一个会话只能绑一个工作文件夹' };
        cur.session = session;
        cur.boundAt = Date.now();
        const w = saveWorkdirs(db);
        if (!w.ok) return { ok: false, code: 'save_failed', text: '写 workdirs.json 失败：' + w.error };
        workdirAudit({ actor, action, target: r.name, detail: { session } });
        return plain({ ok: true, name: r.name, session, path: r.abs, text: '已把 ' + r.name + ' 绑给 ' + session });
      }

      if (action === 'transfer') {
        const from = resolveWorkdir(args && args.from);
        const to = resolveWorkdir(args && args.to);
        if (!from.ok) return { ok: false, code: from.code, text: from.error };
        if (!to.ok) return { ok: false, code: to.code, text: to.error };
        const db = loadWorkdirs();
        const a = db.items[from.name];
        const b = db.items[to.name];
        if (!a) return { ok: false, code: 'not_found', text: '没有这个工作文件夹：' + from.name };
        if (!b) return { ok: false, code: 'not_found', text: '没有这个工作文件夹：' + to.name };
        if (!a.session) return { ok: false, code: 'not_bound', text: from.name + ' 未绑定任何会话，无从改派' };
        if (b.session) return { ok: false, code: 'already_bound', text: to.name + ' 已绑给 ' + b.session + '，不能接收改派' };
        const session = a.session;
        b.session = session;
        b.boundAt = Date.now();
        a.session = null;
        a.boundAt = null;
        const w = saveWorkdirs(db);
        if (!w.ok) return { ok: false, code: 'save_failed', text: '写 workdirs.json 失败：' + w.error };
        workdirAudit({ actor, action, target: from.name + '->' + to.name, detail: { session } });
        return plain({ ok: true, from: from.name, to: to.name, session, text: '已把 ' + session + ' 从 ' + from.name + ' 改派到 ' + to.name });
      }

      if (action === 'delete') {
        const r = resolveWorkdir(args && args.name);
        if (!r.ok) return { ok: false, code: r.code, text: r.error };
        const st = dirStats(r.abs);
        if (!st.exists) return { ok: false, code: 'not_found', text: '没有这个工作文件夹：' + r.name };
        const force = args && args.force === true;
        if (!st.empty && !force) {
          return { ok: false, code: 'not_empty', text: '拒绝删除：' + r.name + ' 里还有 ' + st.files + ' 个文件（要强删请带 force:true）' };
        }
        try { fs.rmSync(r.abs, { recursive: true, force: true }); } catch (e) { return { ok: false, code: 'delete_failed', text: '删除失败：' + (e && e.message ? e.message : String(e)) }; }
        const db = loadWorkdirs();
        delete db.items[r.name];
        const w = saveWorkdirs(db);
        if (!w.ok) return { ok: false, code: 'save_failed', text: '写 workdirs.json 失败：' + w.error };
        workdirAudit({ actor, action, target: r.name, detail: { files: st.files, force } });
        return plain({ ok: true, name: r.name, files: st.files, forced: force, text: '已删除 ' + r.name + '（' + st.files + ' 个文件' + (force ? '，强制' : '') + '）' });
      }

      return { ok: false, text: '未知动作 ' + action };
    },
  };

  const defTaskStop = {
    name: 'task_stop',
    description: 'Stop the workers of one task (interrupt their current turns) and freeze keep-alive. Manager only.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: '任务 id' },
        reason: { type: 'string', description: '可选原因（≤100 字）' },
      },
      required: ['id'],
    },
    output,
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      const state = load();
      const task = state.tasks[String(args.id || '')];
      if (!task) return { ok: false, text: `找不到任务 ${args.id}` };
      const role = roleOf(task, actor);
      // 2026-12-04：管理员可停任意任务，成员可停自己的任务；非成员拒绝
      const isGlobalAdmin = (() => {
        try {
          const base = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
          const parsed = JSON.parse(fs.readFileSync(path.join(base, 'pm', 'state.json'), 'utf8'));
          return (parsed.admins || []).some((a) => String(a && a.sessionId) === actor);
        } catch { return false; }
      })();
      if (role === 'outsider' && !isGlobalAdmin) {
        return { ok: false, text: '非本项目成员且非管理员，不能停止该任务' };
      }

      const reason = String(args.reason || '').slice(0, 100);
      const stopped = [];
      for (const member of task.members || []) {
        try {
          const sc = ctx.get ? ctx.get('sessionController') : undefined;
          if (sc && typeof sc.cancel === 'function') { sc.cancel({ sessionId: member }); stopped.push(member); }
        } catch { /* 单个失败不影响其他 */ }
      }
      notifyManager(task, '运行中', '已停止', actor);
      keepalive.delete(task.id);                 // 清账：停止后不再唤醒
      task.stoppedAt = new Date().toISOString();
      task.stoppedReason = reason;
      save(state);
      return {
        ok: true, id: task.id, stopped, text: `已停止 ${task.id} 的 ${stopped.length} 个 Worker${reason ? `（${reason}）` : ''}，维持已冻结`,
      };
    },
  };

  // ── 新五工具：task_manage / task_worker / task_round / task_board / task_repo ──────────
  // 本段只做「注册 + 路由」：业务规则全在 lib/{perm,round,repo,task}.js。
  // 旧六个工具（task_create/task_update/task_status/task_board/task_list/task_stop）保持原样，
  // 仍可调用；新工具是它们之上的 action 路由层。
  const toolByName = Object.fromEntries(TOOLS.map((d) => [d.name, d]));
  const actorOf = (exec) => String((exec && exec.agent && exec.agent.id) || '');
  const denyOf = (r) => ({ ok: false, code: 'denied', text: String((r && r.error) || 'action 不合法') });
  const taskList = (state) => Object.values((state && state.tasks) || {}).filter(Boolean);
  const byName = (state, name) => {
    const key = String(name || '').trim();
    if (!key) return null;
    return taskList(state).find((x) => x.id === key || x.name === key
      || (Array.isArray(x.nameAliases) && x.nameAliases.some((a) => (typeof a === 'string' ? a : a && a.name) === key))) || null;
  };
  const filterBy = (list, { keyword = '', category = '' } = {}) => {
    const kw = String(keyword || '').trim();
    const cat = String(category || '').trim();
    return list.filter((x) => (!cat || String(x.category || '') === cat)
      && (!kw || String(x.name || '').includes(kw) || String(x.goal || '').includes(kw)));
  };
  const item = (x) => ({ name: x.name, state: x.status, round: x.round, goal: String(x.goal || '').slice(0, 40) });
  const guard = (actor, action, task) => (task ? permCan(actor, action, task) : { ok: true });

  const defManage = {
    name: 'task_manage',
    description: 'Manage task cards: list/find/create/state/stop/cancel. Locate by name, never by id. 任务定位参数统一为 name；task 仅为兼容别名。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'find', 'create', 'update', 'state', 'status', 'stop', 'cancel', 'rename', 'budget'], description: '要执行的动作（update/status 是旧名别名）' },
        new_name: { type: 'string', description: 'rename：新名（1–20 字，同一 owner 下不得重名）' },
        token: { type: 'number', description: 'budget：token 上限' },
        money: { type: 'number', description: 'budget：金额上限（元）' },
        time: { type: 'number', description: 'budget：时长上限（秒）' },
        warnAt: { type: 'number', description: 'budget：预警比例，默认 0.8' },
        onExceed: { type: 'string', enum: ['warn', 'stop', 'close'], description: 'budget：超额动作' },
        reset: { type: 'boolean', description: 'budget：显式清零已消耗（也会进 history）' },
        name: { type: 'string', description: '任务名（state/stop/cancel 必填；find 可作关键词）' },
        keyword: { type: 'string', description: 'find：名称或目标关键词' },
        category: { type: 'string', description: 'find：分类过滤' },
        reason: { type: 'string', description: 'stop/cancel 的原因，≤100 字' },
      },
      required: ['action'],
    },
    output,
    async execute(args, exec) {
      const actor = actorOf(exec);
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const action = String((args && args.action) || '');
      const limited = rateGate('task_manage', action, actor);
      if (limited) return limited;
      const state = load();

      if (action === 'list' || action === 'find') {
        let list = taskList(state);
        if (action === 'find') list = filterBy(list, { keyword: args && (args.keyword || args.name), category: args && args.category });
        // 外人不得探知存在：没有一张卡允许就返回空
        const visible = list.filter((x) => guard(actor, `task_manage.${action}`, x).ok);
        return {
          ok: true, count: visible.length, tasks: visible.map(item),
          text: visible.length ? visible.map((x) => `${x.name}｜${roundStatusLine(x)}`).join('\n') : '没有匹配的任务',
        };
      }

      if (action === 'create') {
        const d = toolByName.task_create;
        return d.execute(args, exec);
      }

      const task = byName(state, args && args.name);
      if (!task) return { ok: false, text: `找不到任务 ${args && args.name}` };
      // 别名动作在权限表里没有独立条目，借用等价动作的权限：status→state、update→create（同为 PM 级写）
      const permName = { status: 'state', update: 'create' }[action] || action;
      const g = guard(actor, `task_manage.${permName}`, task);
      if (!g.ok) return denyOf(g);

      if (action === 'state' || action === 'status') {
        return { ok: true, name: task.name, state: task.status, round: task.round, text: roundStatusLine(task) };
      }
      if (action === 'update') {
        // 旧 task_update 的别名：按名定位后转调原实现（不单独注册工具）
        const d = toolByName.task_update;
        const r = await d.execute({ ...(args || {}), id: task.id }, exec);
        return r;
      }
      if (action === 'rename') {
        // 2026-12-05：补 rename（简表 §1）。旧名进 nameAliases，30 天后由 PM 清。
        const newName = String((args && args.new_name) || '').trim();
        if (newName.length < 1 || newName.length > 20) {
          return { ok: false, text: '新名长度必须 1–20 字' };
        }
        // 同一 owner 下不得重名（含别人的卡；重名把候选回给调用方）
        const sameOwner = taskList(state).filter((x) => String(x.owner || '') === String(task.owner || ''));
        const clash = sameOwner.find((x) => x.id !== task.id && String(x.name) === newName);
        if (clash) {
          return {
            ok: false, code: 'name_taken',
            candidates: sameOwner.filter((x) => x.id !== task.id).map((x) => x.name).slice(0, 20),
            text: `新名「${newName}」已被占用；同 owner 下现名：${sameOwner.filter((x) => x.id !== task.id).map((x) => x.name).join('、') || '（无）'}`,
          };
        }
        const oldName = String(task.name || '');
        if (oldName === newName) {
          return { ok: true, id: task.id, name: task.name, oldName, alias: null, until: null, unchanged: true, text: `名字未变：${newName}` };
        }
        const now = Date.now();
        const until = now + 30 * 24 * 3600 * 1000;
        task.name = newName;
        // 先查 alias 是否已存在，别重复追加
        if (!Array.isArray(task.nameAliases)) task.nameAliases = [];
        const existed = task.nameAliases.find((a) => (typeof a === 'string' ? a : a && a.name) === oldName);
        if (!existed && oldName) task.nameAliases.push({ name: oldName, until });
        task.updatedAt = now;
        save(state);
        return {
          ok: true, id: task.id, name: newName, oldName,
          alias: existed ? null : oldName, until: existed ? (existed.until || until) : until,
          aliases: task.nameAliases.map((a) => (typeof a === 'string' ? a : a.name)),
          text: `已改名：${oldName} → ${newName}（旧名 30 天内仍可解析）`,
        };
      }
      if (action === 'budget') {
        // 2026-12-05：补 budget（简表 §1 末条）。只 PM/Approver；改必带 reason；used 单调不减。
        const reason = String((args && args.reason) || '').trim();
        if (!reason) return { ok: false, code: 'reason_required', text: '改预算必须带 reason（≤100 字）' };
        if (reason.length > 100) return { ok: false, code: 'reason_too_long', text: 'reason 最多 100 字' };

        const now = Date.now();
        const RESERVE = { token: 10_000_000, money: 0.5, time: 300 };
        const DIMS = ['token', 'money', 'time'];

        // 老数据熔断键是 fuse{time,money,token}，这里做一次兼容读取，不覆盖原值
        const mk = (limit) => ({ limit: typeof limit === 'number' ? limit : null, used: 0, warnAt: 0.8, warned: false });
        const b = task.budget && typeof task.budget === 'object' ? JSON.parse(JSON.stringify(task.budget)) : {
          token: mk(Number((task.fuse || {}).token)),
          money: mk(Number((task.fuse || {}).money)),
          time: mk(Number((task.fuse || {}).time)),
          onExceed: 'stop', priceVersion: 'migrated#no-baseline', history: [],
        };
        if (!Array.isArray(b.history)) b.history = [];

        const from = {};
        for (const d of DIMS) from[d] = { limit: b[d] && b[d].limit, used: (b[d] && b[d].used) || 0 };

        const reset = args.reset === true;
        const events = [];
        const lowered = [];

        for (const d of DIMS) {
          const raw = args[d];
          if (raw === undefined || raw === null) continue;
          const val = Number(raw);
          if (!Number.isFinite(val) || val < 0) return { ok: false, code: 'bad_limit', text: `${d} 必须是非负数` };
          const old = b[d] && b[d].limit;
          if (typeof old === 'number' && val < old) lowered.push(d);
          if (!b[d]) b[d] = mk(val);
          b[d].limit = val;
        }

        // ④ 降阈值必须留收尾余量：任何一维不足 reserve 都拒绝（按最接近上限的那项判断）
        for (const d of lowered) {
          const used = Number((b[d] && b[d].used) || 0);
          const slack = Number(b[d].limit) - used;
          if (slack < RESERVE[d]) {
            return {
              ok: false, code: 'insufficient_reserve', need: `${d} 至少还需 ${RESERVE[d]}（当前余量 ${slack}）`,
              text: `拒绝下调 ${d}：留不出收尾余量（需 ${RESERVE[d]}，现有 ${slack}）`,
            };
          }
        }

        // ⑤ 降阈值导致立即超额：先产预警事件，再按 onExceed 执行（不搞突袭）
        for (const d of DIMS) {
          const dim = b[d];
          if (!dim || typeof dim.limit !== 'number') continue;
          const used = Number(dim.used || 0);
          if (used >= dim.limit) {
            events.push({ kind: 'budget_warn', dim: d, used, limit: dim.limit, at: now });
            dim.warned = true;
          }
        }
        const exceeded = events.length > 0;

        if (args.warnAt !== undefined && args.warnAt !== null) {
          const w = Number(args.warnAt);
          if (!(w > 0 && w <= 1)) return { ok: false, code: 'bad_warnAt', text: 'warnAt 必须在 (0,1] 之间' };
          for (const d of DIMS) if (b[d]) b[d].warnAt = w;
        }
        if (args.onExceed !== undefined && args.onExceed !== null) {
          const oe = String(args.onExceed);
          if (!['warn', 'stop', 'close'].includes(oe)) return { ok: false, code: 'bad_onExceed', text: 'onExceed 只能是 warn/stop/close' };
          b.onExceed = oe;
        }

        // ③ used 单调不减；要清零必须显式 reset=true
        if (reset) for (const d of DIMS) if (b[d]) { b[d].used = 0; b[d].warned = false; }

        const to = {};
        for (const d of DIMS) to[d] = { limit: b[d] && b[d].limit, used: (b[d] && b[d].used) || 0 };

        // ② 每次改动都进 history（旧值→新值 + 谁 + 何时 + 理由）
        b.history.push({ at: now, by: actor, reason, from, to, reset, exceeded });
        if (b.history.length > 200) b.history = b.history.slice(-200);
        task.budget = b;
        task.updatedAt = now;
        save(state);

        return {
          ok: true, name: task.name, from, to,
          warnAt: (b.money && b.money.warnAt) || 0.8,
          onExceed: b.onExceed || 'stop',
          historyCount: b.history.length,
          events,
          text: `预算已更新（${b.history.length} 条历史）${exceeded ? `；已超额：${events.map((e) => e.dim).join('/')}` : ''}`,
        };
      }
      if (action === 'stop') {
        const d = defTaskStop;
        return d.execute({ id: task.id, reason: args && args.reason }, exec);
      }
      if (action === 'cancel') {
        task.lifecycle = 'cancelled';
        task.updatedAt = Date.now();
        save(state);
        return { ok: true, name: task.name, cancelled: true, text: `已作废任务「${task.name}」（不可恢复）` };
      }
      return { ok: false, text: `未知动作 ${action}` };
    },
  };

  const defWorker = {
    name: 'task_worker',
    description: 'Bind workers to tasks: create/move/list/find/state/stop/cancel. move moves a worker (and its card) from one task to another. 任务定位参数统一为 name；task 仅为兼容别名。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['create', 'spawn', 'move', 'list', 'find', 'state', 'stop', 'cancel'], description: '要执行的动作（spawn = 自动开新会话并绑卡）' },
        name: { type: 'string', description: '任务名（与 manage/board/round/repo 一致；create/state/stop/cancel 必填）' },
        session: { type: 'string', description: 'worker 会话 id（create 必填）' },
        task: { type: 'string', description: '已废弃：name 的旧别名，仍当任务名用' },
        worker: { type: 'string', description: '已废弃：session 的旧别名' },
        card: { type: 'string', description: '任务卡内容（create 的卡；move 的新卡；spawn 的开场指令，缺省按卡自动拼）' },
        title: { type: 'string', description: 'spawn：新会话标题（≤60 字）' },
        cwd: { type: 'string', description: 'spawn：新会话工作目录（缺省取进程 cwd）' },
        from: { type: 'string', description: 'move：原任务名' },
        to: { type: 'string', description: 'move：目标任务名' },
      },
      required: ['action'],
    },
    output,
    async execute(args, exec) {
      const actor = actorOf(exec);
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      let action = String((args && args.action) || '');
            // 2026-12-05 口径：能力挂在既有 action 下；spawn 只作废弃别名转发到 create
            const deprecatedAlias = action === 'spawn';
            if (deprecatedAlias) action = 'create';
      const limited = rateGate('task_worker', action, actor);
      if (limited) return limited;
      const state = load();

      if (action === 'list' || action === 'find') {
        const rows = [];
        for (const task of taskList(state)) {
          if (!guard(actor, 'task_worker.list', task).ok) continue;
          for (const m of task.members || []) rows.push({ worker: m, task: task.name });
        }
        const kw = String((args && (args.name || args.keyword)) || '').trim();
        const hit = kw ? rows.filter((r) => r.worker.includes(kw) || r.task.includes(kw)) : rows;
        return { ok: true, count: hit.length, workers: hit, text: hit.length ? hit.map((r) => `${r.worker}@${r.task}`).join('\n') : '没有绑定' };
      }

      // 定位参数统一为 name（task 仅为兼容别名）；session=worker 会话（worker 是旧别名）
      const usedDeprecatedTask = Boolean(args && args.task && !args.name);
      const locateName = action === 'move' ? (args && args.to) : (args && (args.name || args.task));
      const task = byName(state, locateName);
      if (!task) return { ok: false, text: `找不到任务 ${locateName}` };
      const deprecationNote = usedDeprecatedTask ? '（task 参数已废弃，请用 name）' : '';
      const g = guard(actor, `task_worker.${action}`, task);
      if (!g.ok) return denyOf(g);
      // worker 是谁：session 为权威，worker 为旧别名
      const who = String((args && (args.session || args.worker)) || '').trim();

      if (action === 'create') {
        // 2026-12-05 口径：一个能力不另开 action。
        // create 的两条分支：带 session ⇒ 绑已有会话；不带 session ⇒ 自动开新会话并投递指令。
        const bindExisting = (sid) => {
          task.members = Array.isArray(task.members) ? task.members : [];
          if (!task.members.includes(sid)) task.members.push(sid);
          task.roles = task.roles || {};
          if (!task.roles.worker) task.roles.worker = sid;
          task.boundSession = sid;
          task.boundAt = Date.now();
          task.updatedAt = Date.now();
          // 2026-12-15 接线（rate.js）：派活即记 running，供 Worker 排队 / 让位计算用
          if (RATE_STATE) {
            try { rateLib.markRunning(RATE_STATE, { projectId: task.id || task.name, workerId: String(sid || ''), now: Date.now() }); } catch { /* 记账失败不影响派活 */ }
          }
        };

        if (!who) {
          // 分支 B：自动新建会话（原 spawn 行为）
          const sc = ctx.get ? ctx.get('sessionController') : undefined;
          if (!sc || typeof sc.create !== 'function') {
            return { ok: false, code: 'spawn_unsupported', text: '宿主没有 sessionController.create，无法自动开新会话' };
          }
          const cwd = String((args && args.cwd) || task.cwd || process.cwd());
          const title = String((args && args.title) || `Worker·${task.name}`).slice(0, 60);
          let created = null;
          try {
            created = await sc.create({ cwd, title });
          } catch (e) {
            return { ok: false, code: 'create_failed', text: `开新会话失败：${e && e.message ? e.message : String(e)}` };
          }
          const sessionId = String((created && (created.sessionId || (created.session && created.session.id) || created.id)) || '');
          if (!sessionId) return { ok: false, code: 'create_failed', text: 'create 没有返回 sessionId' };

          try {
            bindExisting(sessionId);
            const w = save(state);
            if (!w || w.ok === false) throw new Error((w && w.error) || '写盘失败');
          } catch (e) {
            return { ok: false, code: 'bind_failed', sessionId, task: task.name, text: `会话已建但绑卡失败：${e && e.message ? e.message : String(e)}` };
          }

          const fallback = [
            `任务：${task.name}`,
            `目标：${task.goal || '（未填写）'}`,
            Array.isArray(task.steps) && task.steps.length ? `步骤：\n${task.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : '',
            Array.isArray(task.checks) && task.checks.length ? `检查项：\n${task.checks.map((s) => `- ${s}`).join('\n')}` : '',
            '完成后用 task_round 推进并 report_ack。',
          ].filter(Boolean).join('\n');
          const body = String((args && args.card) || fallback).slice(0, 2000);

          if (typeof sc.prompt !== 'function') {
            return { ok: false, code: 'prompt_failed', sessionId, task: task.name, promptSent: false, text: '会话已建、已绑卡，但宿主没有 sessionController.prompt，任务未投递' };
          }
          try {
            // 2026-12-05：prompt 前必须显式 resume（否则 prompt rejected）
            if (typeof sc.resolveAgent === 'function') { try { await sc.resolveAgent(sessionId); } catch {} }
            await sc.prompt({ requestId: 'spawn-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8), sessionId, mode: 'queue', content: [{ type: 'text', text: body }] }, new AbortController().signal);
          } catch (e) {
            return { ok: false, code: 'prompt_failed', sessionId, task: task.name, promptSent: false, text: `任务投递失败：${e && e.message ? e.message : String(e)}` };
          }
          return {
            ok: true, sessionId, task: task.name, promptSent: true, cwd,
            worker: sessionId,
            ...(deprecatedAlias ? { deprecated: 'spawn 已废弃，请用 create 且省略 session' } : {}),
            text: `已开新会话 ${sessionId}，绑定到「${task.name}」并投递任务${deprecatedAlias ? '（spawn 已废弃，请用 create 且省略 session）' : ''}`,
          };
        }

        // 分支 A：绑已有会话
        bindExisting(who);
        if (args && args.card) task.card = String(args.card).slice(0, 2000);
        save(state);
        return {
          ok: true, worker: who, task: task.name, deprecated: usedDeprecatedTask,
          ...(deprecatedAlias ? { deprecatedAlias: 'spawn 已废弃，请用 create 且省略 session' } : {}),
          text: `已把 ${who} 绑到「${task.name}」${deprecationNote}${deprecatedAlias ? '（spawn 已废弃，请用 create 且省略 session）' : ''}`,
        };
      }

      if (action === 'move') {
        const fromTask = byName(state, args && args.from);
        if (!fromTask) return { ok: false, text: `找不到原任务 ${args && args.from}` };
        if (!who) return { ok: false, text: 'task_worker.move 需要 name（worker）' };
        fromTask.members = (fromTask.members || []).filter((m) => m !== who);
        if (fromTask.boundSession === who) fromTask.boundSession = null;
        fromTask.updatedAt = Date.now();
        task.members = Array.isArray(task.members) ? task.members : [];
        if (!task.members.includes(who)) task.members.push(who);
        task.roles = task.roles || {};
        if (!task.roles.worker) task.roles.worker = who;
        task.boundSession = who;
        task.boundAt = Date.now();
        if (args && args.card) task.card = String(args.card).slice(0, 2000);
        task.updatedAt = Date.now();
        save(state);
        return { ok: true, worker: who, from: fromTask.name, to: task.name, text: `已把 ${who} 从「${fromTask.name}」搬到「${task.name}」` };
      }

      if (action === 'state') {
        const bound = task.boundSession === who || (task.members || []).includes(who);
        if (!bound) return { ok: false, text: `${who} 没有绑在「${task.name}」` };
        return { ok: true, worker: who, task: task.name, state: task.status, text: roundStatusLine(task) };
      }
      if (action === 'stop' || action === 'cancel') {
        task.members = (task.members || []).filter((m) => m !== who);
        if (task.boundSession === who) { task.boundSession = null; task.releasedAt = Date.now(); }
        task.updatedAt = Date.now();
        save(state);
        return { ok: true, worker: who, task: task.name, [action === 'stop' ? 'stopped' : 'cancelled']: true, text: `已${action === 'stop' ? '停止' : '取消'} ${who} 在「${task.name}」的绑定` };
      }
      return { ok: false, text: `未知动作 ${action}` };
    },
  };

  const defRound = {
    name: 'task_round',
    description: 'Advance a task round: state / next / ahead / back. ahead needs a pio; back needs pio and message. 任务定位参数统一为 name；task 仅为兼容别名。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['state', 'next', 'ahead', 'back'], description: '要执行的动作（state 只读三态，不改状态）' },
        name: { type: 'string', description: '任务名' },
        message: { type: 'string', description: '本轮交付/回退原因，≤200 字' },
        pio: { type: 'string', description: 'ahead/back 的放行凭证' },
        stage: { type: 'string', enum: ['exploring', 'coding', 'testing'], description: 'ahead：放行哪个阶段' },
        to: { type: 'string', enum: ['exploring', 'coding', 'testing'], description: 'back：回退到哪个阶段' },
        state: { type: 'string', description: 'next：直接指定阶段状态（可选）' },
      },
      required: ['action', 'name'],
    },
    output,
    async execute(args, exec) {
      const actor = actorOf(exec);
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const state = load();
      const task = byName(state, args && args.name);
      if (!task) return { ok: false, text: `找不到任务 ${args && args.name}` };
      const action = String((args && args.action) || '');
      const g = guard(actor, `task_round.${action}`, task);
      if (!g.ok) return denyOf(g);

      if (action === 'state') {
        // 简表第三节第一条：只读返回三态 + 当前轮次，不改任何状态
        return {
          ok: true,
          name: task.name,
          round: Number.isFinite(Number(task.round)) ? Number(task.round) : 0,
          state: {
            exploring: String((task.status && task.status.exploring) || 'not_started'),
            coding: String((task.status && task.status.coding) || 'not_started'),
            testing: String((task.status && task.status.testing) || 'not_started'),
          },
          text: roundStatusLine(task),
        };
      }

      const opts = { by: actor, message: String((args && args.message) || ''), pio: String((args && args.pio) || ''), now: Date.now() };
      let r;
      if (action === 'next') r = roundNext(task, { ...opts, state: String((args && args.state) || '') });
      else if (action === 'ahead') r = roundAhead(task, { ...opts, stage: String((args && args.stage) || '') });
      else if (action === 'back') r = roundBack(task, { ...opts, to: String((args && args.to) || '') });
      else return { ok: false, text: `未知动作 ${action}` };
      if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'rejected', text: String((r && r.error) || '被拒绝') };

      Object.assign(task, r.task);
      save(state);

      // 事件①：ahead 把 coding 置 completed → 唤醒 Tester；没有可用会话就通知 PM
      if (action === 'ahead' && r.stage === 'coding' && task.status.coding === 'completed') {
        const tester = (task.roles && task.roles.tester) || null;
        if (tester) {
          void wakeMember(tester, `【系统】任务「${task.name}」coding 已完成，请开始 testing。`);
          r.wokeTester = tester;
        } else {
          notifyManager(task, 'coding 进行中', 'coding 完成（缺 Tester）', actor);
          r.needsTester = true;
        }
      }
      // 事件②：back 回退到 exploring 才通知 PM；notify=null 一律不打扰
      if (action === 'back' && r.notify === 'pm') {
        notifyManager(task, '回退前', `回退到 ${r.stage}（第 ${r.round} 轮）`, actor);
        r.notifiedPM = true;
      }
      // 事件③：next 填「已完成」——不改状态，只通知签发管理员（手稿 12-02 P4）
      // 2026-12-05 补：lib/round.js 早已产出 notify_pm 事件，路由层没接，等于静默吞掉。
      if (action === 'next') {
        const pmEvent = (Array.isArray(r.events) ? r.events : []).find((e) => e && e.kind === 'notify_pm');
        if (pmEvent) {
          notifyManager(task, `${pmEvent.stage} 进行中`, `${pmEvent.stage} 申请完成（状态未变）`, actor);
          r.notifiedPM = true;
        }
      }

      const extra = r.wokeTester ? `（已唤醒 Tester ${r.wokeTester}）` : (r.needsTester ? '（缺 Tester，已通知 PM）' : (r.notifiedPM ? '（已通知 PM）' : ''));
      return { ok: true, name: task.name, stage: r.stage, round: r.round, notify: r.notify || null, wokeTester: r.wokeTester || null, needsTester: Boolean(r.needsTester), text: `${roundStatusLine(task)}${extra}` };
    },
  };

  const defBoard = {
    name: 'task_board',
    description: 'Task board messages: create/delete/list/find. delete is project-manager only and takes id. 任务定位参数统一为 name；task 仅为兼容别名。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['create', 'delete', 'list', 'find'], description: '要执行的动作' },
        name: { type: 'string', description: '任务名' },
        message: { type: 'string', description: 'create：留言内容，≤100 字' },
        id: { type: 'string', description: 'delete：留言 id' },
        keyword: { type: 'string', description: 'find：内容关键词' },
      },
      required: ['action'],
    },
    output,
    async execute(args, exec) {
      const actor = actorOf(exec);
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const state = load();
      // 旧调用兼容：老 task_board 直接传 {task|id, text}，没有 action → 按语义猜动作
      const legacy = args && !args.action;
      const action = String((args && args.action)
        || (legacy && args.text ? 'create' : '')
        || (legacy && args.id && !args.text ? 'delete' : '')
        || 'list');
      if (legacy && args.task && !args.name) args.name = args.task;
      const limited = rateGate('task_board', action, actor);
      if (limited) return limited;

      if (action === 'delete') {
        const id = String((args && args.id) || '');
        for (const task of taskList(state)) {
          const idx = (task.board || []).findIndex((b) => b && b.id === id);
          if (idx < 0) continue;
          const g = guard(actor, 'task_board.delete', task);
          if (!g.ok) return denyOf(g);
          task.board[idx].state = 'deleted';
          task.updatedAt = Date.now();
          save(state);
          return { ok: true, id, deleted: true, text: `已删除留言 ${id}` };
        }
        return { ok: false, text: `找不到留言 ${id}` };
      }

      const task = byName(state, args && args.name);
      if (!task) return { ok: false, text: `找不到任务 ${args && args.name}` };
      const g = guard(actor, `task_board.${action}`, task);
      if (!g.ok) return denyOf(g);
      task.board = Array.isArray(task.board) ? task.board : [];

      if (action === 'create') {
        const text = String((args && (args.message || args.text)) || '').trim();
        if (!text) return { ok: false, text: '留言不能为空' };
        if (charLen(text) > 100) return { ok: false, text: `留言超长（${charLen(text)}/100）` };
        const id = `msg-${randomUUID().slice(0, 6)}`;
        task.board.push({ id, task: task.name, text, by: actor, role: roleOf(task, actor), state: 'visible', at: Date.now() });
        task.updatedAt = Date.now();
        save(state);
        return { ok: true, id, state: 'visible', text: `已留言 ${id}` };
      }

      const visible = task.board.filter((b) => b && b.state !== 'deleted');
      const kw = String((args && args.keyword) || '').trim();
      const hit = kw ? visible.filter((b) => String(b.text || '').includes(kw)) : visible.slice(-10);
      return { ok: true, count: hit.length, messages: hit, text: hit.length ? hit.map((b) => `${b.id} ${String(b.text).slice(0, 40)}`).join('\n') : '没有留言' };
    },
  };

  const defRepo = {
    name: 'task_repo',
    description: 'Attach a task to a git branch, record commits and checkpoints. attach/list/checkpoint/rewind/log (checkpoint needs commit). 任务定位参数统一为 name；task 仅为兼容别名。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['attach', 'list', 'checkpoint', 'rewind', 'log'], description: '要执行的动作（attach 走 checkpoint 的权限）' },
        name: { type: 'string', description: '任务名' },
        branch: { type: 'string', description: 'attach：分支名（省略按任务名生成）' },
        commit: { type: 'string', description: 'checkpoint/rewind：提交 sha' },
        round: { type: 'number', description: 'checkpoint：轮次号（省略用当前轮）' },
      },
      required: ['action', 'name'],
    },
    output,
    async execute(args, exec) {
      const actor = actorOf(exec);
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const state = load();
      const task = byName(state, args && args.name);
      if (!task) return { ok: false, text: `找不到任务 ${args && args.name}` };
      const action = String((args && args.action) || '');
      // attach 不在权限表里：它是"写仓库元数据"，按 checkpoint 的权限（PM）走
      const permAction = action === 'attach' ? 'checkpoint' : action;
      const g = guard(actor, `task_repo.${permAction}`, task);
      if (!g.ok) return denyOf(g);
      try {

      if (action === 'list') {
        const s = repoStatus(task);
        return { ok: true, name: task.name, repo: s, text: s ? JSON.stringify(s) : '该任务没有绑定仓库（repo=null）' };
      }
      if (action === 'log') {
        const rounds = Array.isArray(task.rounds) ? task.rounds : [];
        const rows = rounds.filter((r) => r && r.commit).map((r) => `r${r.n} ${r.commit}`);
        return { ok: true, name: task.name, commits: rows, text: rows.length ? rows.join('\n') : '没有记录到提交' };
      }
      if (action === 'checkpoint') {
        // 2026-12-05 用户定：checkpoint 必须带 commit（先 git commit 再打点），空值一律拒绝
        const commit = String((args && args.commit) || '').trim();
        if (!commit) return { ok: false, code: 'needs_commit', text: 'task_repo.checkpoint 需要 commit（先 git commit 再打点）' };
        if (!/^[0-9a-f]{7,40}$/i.test(commit)) return { ok: false, code: 'bad_commit', text: `commit 必须是 7–40 位十六进制（收到「${commit}」）` };
        Object.assign(task, addCheckpoint(task, { round: Number((args && args.round) || task.round || 1), commit, at: Date.now(), by: actor }));
        Object.assign(task, recordCommit(task, { commit }));
        save(state);
        return { ok: true, name: task.name, commit, text: `已记录检查点（r${Number((args && args.round) || task.round || 1)}，${commit.slice(0, 7)}）` };
      }
      if (action === 'attach') {
        const branch = String((args && args.branch) || '') || branchNameFor(task, task.round || 1);
        // lib/repo.js 是纯函数：返回新对象，不改入参——必须回写
        Object.assign(task, attachRepo(task, { branch, commit: String((args && args.commit) || '') || null }));
        save(state);
        return { ok: true, name: task.name, branch, text: `已绑定分支 ${branch}` };
      }
      if (action === 'rewind') {
        Object.assign(task, repoRewind(task, { name: task.name, round: Number((args && args.round) || task.round || 1), commit: String((args && args.commit) || '') }));
        save(state);
        return { ok: true, name: task.name, text: `已回退到 ${String((args && args.commit) || '')}` };
      }
      return { ok: false, text: `未知动作 ${action}` };
      } catch (e) {
        // lib 的不变量错误（如 repo=null 时 checkpoint）原样回给调用方，不吞
        return { ok: false, code: 'repo_rejected', text: String((e && e.message) || e) };
      }
    },
  };

  // ── 返回值的纯 JSON 化 ────────────────────────────────────────────────────────
  // DSH 要求工具返回"可无损 JSON 序列化"的结构：undefined 键会让
  // JSON.stringify 丢字段，round-trip 后与原文不等 → invalid output。
  // 这里统一处理：undefined 删键、BigInt→number/string、NaN/Infinity→null、
  // Date→ms、函数→丢弃、循环引用→'[circular]'。
  const toPlain = (v, seen = new WeakSet()) => {
    if (v === null) return null;
    const ty = typeof v;
    if (ty === 'undefined') return undefined;               // 上层删键
    if (ty === 'function' || ty === 'symbol') return undefined;
    if (ty === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);
    if (ty === 'number') return Number.isFinite(v) ? v : null;
    if (ty === 'string' || ty === 'boolean') return v;
    if (v instanceof Date) return v.getTime();
    if (Array.isArray(v)) {
      if (seen.has(v)) return '[circular]';
      seen.add(v);
      return v.map((x) => { const p = toPlain(x, seen); return p === undefined ? null : p; });
    }
    if (ty === 'object') {
      if (seen.has(v)) return '[circular]';
      seen.add(v);
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        const p = toPlain(val, seen);
        if (p !== undefined) out[k] = p;
      }
      return out;
    }
    return undefined;
  };

  const wrapPlain = (def) => ({
    ...def,
    async execute(args, exec) {
      const r = await def.execute(args, exec);
      const plain = toPlain(r);
      return plain === undefined ? { ok: false, text: '工具没有返回可序列化的结果' } : plain;
    },
  });

  // 旧名 → 新工具 action 的转调壳（只多一个注册名，业务实现仍在五个新工具里）
  const aliasDef = (oldName, tool, actionOf, description) => ({
    name: oldName,
    description,
    parameters: { type: 'object', additionalProperties: true },
    output,
    async execute(args, exec) {
      const target = newDefsByName[tool];
      const a = actionOf(args || {});
      const merged = { ...(args || {}), ...a };
      // 旧接口用 id 定位；新接口用 name——在这里把 id 翻成 name，别让调用方改
      if (!merged.name && merged.id) {
        const hit = Object.values(load().tasks || {}).find((x) => x && x.id === merged.id);
        if (hit) merged.name = hit.name;
      }
      return target.execute(merged, exec);
    },
  });

  // ── task_rounds（2026-12-15 接线：lib/rounds.js，按 commitname）─────────────
  // 与 task_round（lib/round.js，按任务）**不是同一套模型**：动作同名但键不同，
  // 用户拍板走 (b) 新工具，不动 task_round。role 按现有权限/身份推（globalTags），
  // 不接受 args.role 自报。
  const defRounds = {
    name: 'task_rounds',
    description: 'Round records keyed by commitname (lib/rounds.js): new/find/delete/state/ahead/back/rollback. Role is derived from the permission/identity table, never from args.role.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['new', 'find', 'delete', 'state', 'ahead', 'back', 'rollback'], description: '要执行的动作' },
        commitname: { type: 'string', description: '轮次键（new/state/ahead/back/rollback 必填）' },
        name: { type: 'string', description: '轮次名（可选；也可用于 find）' },
        stage: { type: 'string', enum: ['exploring', 'coding', 'testing'], description: 'ahead/back：哪个阶段' },
        to: { type: 'string', description: 'rollback：回退到哪个 commitname' },
        message: { type: 'string', description: 'ahead/back：说明，≤200 字' },
        nameRe: { type: 'string', description: 'find：名称正则' },
        time: { type: 'string', description: 'find：时间过滤' },
        limit: { type: 'number', description: 'find：最多返回几条（默认 50）' },
      },
      required: ['action'],
    },
    output,
    async execute(args, exec) {
      const actor = actorOf(exec);
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const action = String((args && args.action) || '');
      if (!globalAllow(actor, 'task_rounds.' + action)) return { ok: false, code: 'denied', text: 'action 不合法' };
      const role = roleOfCaller(actor);
      let r;
      if (action === 'new') r = roundsLib.createRound({ commitname: args && args.commitname, name: args && args.name, by: actor });
      else if (action === 'find') r = roundsLib.find({ commitname: args && args.commitname, name: args && args.name, nameRe: args && args.nameRe, time: args && args.time, limit: args && args.limit });
      else if (action === 'delete') r = roundsLib.remove({ commitname: args && args.commitname, name: args && args.name, role });
      else if (action === 'state') r = roundsLib.state({ commitname: args && args.commitname, name: args && args.name });
      else if (action === 'ahead') r = roundsLib.ahead({ commitname: args && args.commitname, name: args && args.name, stage: args && args.stage, role, by: actor, now: Date.now() });
      else if (action === 'back') r = roundsLib.back({ commitname: args && args.commitname, name: args && args.name, stage: args && args.stage, role, by: actor, message: String((args && args.message) || ''), now: Date.now() });
      else if (action === 'rollback') r = roundsLib.rollback({ commitname: args && args.commitname, name: args && args.name, to: args && args.to, by: actor, now: Date.now() });
      else return { ok: false, text: '未知动作 ' + action };
      if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'rejected', text: String((r && (r.error || r.code)) || '被拒绝'), detail: r };
      return { ok: true, result: r, role, text: JSON.stringify(r) };
    },
  };

  // ── task_workspace（2026-12-15 接线：lib/workspace.js）─────────────────────
  // 手稿 P02：init★/clean★/delete★/push★ = PM；find★☆ = PM + Tester。
  // codeDir 来源：args.codeDir → config.codeDir → config.repo\code → 当前目录\code（配置项）。
  const defWorkspace = {
    name: 'task_workspace',
    description: 'Workspace records (lib/workspace.js): init/clean/find/delete/push. ★ actions are PM only; find is also allowed for Tester. codeDir defaults to config.repo\\code (configurable).',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['init', 'clean', 'find', 'delete', 'push'], description: '要执行的动作' },
        name: { type: 'string', description: '工作区名（init 必填；clean/find/delete/push 定位用）' },
        id: { type: 'string', description: 'workspaceid（4 位十六进制）' },
        codeDir: { type: 'string', description: 'init：要克隆的 code 子库路径（缺省用配置）' },
        nameRe: { type: 'string', description: 'find：名称正则' },
        time: { type: 'string', description: 'find：时间过滤' },
      },
      required: ['action'],
    },
    output,
    async execute(args, exec) {
      const actor = actorOf(exec);
      if (!actor) return { ok: false, text: '拿不到调用者会话 id，拒绝执行' };
      const action = String((args && args.action) || '');
      if (!globalAllow(actor, 'task_workspace.' + action)) return { ok: false, code: 'denied', text: 'action 不合法' };
      const codeDir = String((args && args.codeDir) || config.codeDir || (config.repo ? path.join(config.repo, 'code') : path.join(process.cwd(), 'code')));
      let r;
      if (action === 'init') r = workspaceLib.init({ name: args && args.name, codeDir, now: Date.now() });
      else if (action === 'clean') r = workspaceLib.clean({ name: args && args.name, id: args && args.id, now: Date.now() });
      else if (action === 'find') r = workspaceLib.find({ name: args && args.name, id: args && args.id, nameRe: args && args.nameRe, time: args && args.time });
      else if (action === 'delete') r = workspaceLib.remove({ name: args && args.name, id: args && args.id });
      else if (action === 'push') r = workspaceLib.push({ name: args && args.name, id: args && args.id, now: Date.now() });
      else return { ok: false, text: '未知动作 ' + action };
      if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'rejected', text: String((r && (r.error || r.code)) || '被拒绝'), detail: r };
      return { ok: true, result: r, codeDir, text: JSON.stringify(r) };
    },
  };

  const NEW_DEFS = [defManage, defWorker, defRound, defBoard, defRepo, defWorkdir, defRounds, defWorkspace];
  const newDefsByName = Object.fromEntries(NEW_DEFS.map((d) => [d.name, d]));

  const ALIAS_DEFS = [
    aliasDef('task_create', 'task_manage', () => ({ action: 'create' }), '别名：等价 task_manage(action=create)'),
    aliasDef('task_update', 'task_manage', () => ({ action: 'update' }), '别名：等价 task_manage(action=update)'),
    aliasDef('task_status', 'task_manage', (a) => ({ action: a.action || 'status' }), '别名：等价 task_manage(action=status)'),
    aliasDef('task_list', 'task_manage', (a) => ({ action: a.keyword ? 'find' : 'list' }), '别名：等价 task_manage(action=list|find)'),
    aliasDef('task_stop', 'task_manage', () => ({ action: 'stop' }), '别名：等价 task_manage(action=stop)'),
  ];
  // 注册前先去重：重名必须在启动时炸掉，不能等到运行时才报 already registered。
  const allDefs = (() => {
    const list = [...NEW_DEFS, ...ALIAS_DEFS];
    const seen = new Map();
    for (const d of list) {
      if (seen.has(d.name)) throw new Error(`dsh-task-manage 工具重名：${d.name}（注册表里出现两次）`);
      seen.set(d.name, d);
    }
    const want = ['task_manage', 'task_worker', 'task_round', 'task_board', 'task_repo'];
    const missing = want.filter((w) => !seen.has(w));
    if (missing.length) throw new Error(`dsh-task-manage 缺少工具：${missing.join(',')}`);
    return list;
  })();
  for (const def of allDefs) {
    const wrapped = wrapPlain(def);
    ctx.effect(() => ctx.tools.register(wrapped), `dsh-task-manage: ${def.name}`);
  }

  // 任务维持：每 20 秒看一遍，只对「未暂停、未完成、有成员」的任务唤醒成员。
  // keepAlive=false（默认）时整段不跑——一行唤醒都不发。
  if (KA.enabled) {
    const timer = setInterval(() => {
      let state;
      try { state = load(); } catch { return; }
      const now = Date.now();
      for (const [id, task] of Object.entries(state.tasks)) {
        if (!shouldKeepAlive(task, { keepAlive: true })) { keepalive.delete(id); continue; }
        const entry = keepalive.get(id) || { retries: 0, lastNudgeAt: 0 };
        if (!shouldNudgeNow(entry, now, { maxRetries: KA.maxRetries, gapMs: KA.gapMs })) continue;
        entry.retries += 1;
        entry.lastNudgeAt = now;
        // 2026-12-04 修：每次 tick 只唤醒 1 个成员，且整任务累计唤醒有硬上限，
        // 防止"卡住的任务"被无限唤醒、把 DSH 打爆（用户实测崩过一次）。
        const totalCap = Number.isFinite(Number(KA.totalCap)) ? Number(KA.totalCap) : 20;
        if ((entry.total || 0) >= totalCap) { keepalive.set(id, entry); continue; }
        const members = Array.isArray(task.members) ? task.members : [];
        const member = members.length ? members[(entry.memberIdx || 0) % members.length] : null;
        if (member) {
          entry.memberIdx = ((entry.memberIdx || 0) + 1) % members.length;
          entry.total = (entry.total || 0) + 1;
          keepalive.set(id, entry);
          void wakeMember(member, `【系统】任务 ${id} 仍在进行，请用 task_round(action=next/ahead/back) 推进阶段、用 task_board 留言；完成后调 report_ack。`);
        } else {
          keepalive.set(id, entry);
        }
      }
    }, KA.gapMs);
    if (typeof timer.unref === 'function') timer.unref();
    ctx.effect(() => () => clearInterval(timer), 'dsh-task-manage: keepalive');
  }
}

/** 供自测复用（不依赖 ctx） */
export const _internals = { TOOLS, load, save, STATE_FILE, newTask, statusLine, buildInboxMessage, roundsLib, workspaceLib, rateLib, rateState: () => RATE_STATE };

/** 身份注入相关的自测入口 */
export const _identity = { BOOT_IDENTITY, IDENTITY_DEFAULTS, readIdentitySettings, identityTextFor, buildIdentitySnapshot, IDENTITY_SETTINGS_DIR };






















