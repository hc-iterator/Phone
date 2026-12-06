/**
 * dsh-task-manage · 纯逻辑层（无 IO、无 Cordis，可在 PC 上直接测）
 * =====================================================================
 * 依据：DeepSeekCode\docs\手稿\2026-12-02-记忆层级与插件完善\转写.md
 *   丙（任务流控 V1.6）+ 丁（任务卡字段表 + 状态机）
 *
 * 这里只做三件事：
 *   1. 字段校验（名称 1–20、目标 50–200、每项长度上限…）
 *   2. 状态机（exploring / coding / testing × 未开始 / 运行中 / 已完成）
 *   3. 视图裁剪（熔断字段永不出现在返回里；urgency 不给 Tester 看）
 * 落盘与工具注册在 index.js。
 */

// ── 常量 ────────────────────────────────────────────────────────────────

export const STAGES = ['exploring', 'coding', 'testing'];
export const PHASES = ['not_started', 'running', 'completed'];
export const ACTIONS = ['start', 'complete', 'rollback', 'pause', 'resume'];

/** 中文状态名（给输出用） */
export const PHASE_CN = { not_started: '未开始', running: '运行中', completed: '已完成' };

export const LIMITS = {
  nameMin: 1, nameMax: 20,
  goalMin: 50, goalMax: 200,
  stepMax: 200,
  checkMax: 50,
  urgencyMin: 1, urgencyMax: 10,
  boardMax: 100,
};

/** 码点长度（中文一个字算一个；不按 UTF-16 代理对切一半） */
export function charLen(text) {
  return [...String(text ?? '')].length;
}

function fail(code, message) {
  return { ok: false, code, error: message };
}

// ── 字段校验 ────────────────────────────────────────────────────────────

/**
 * 校验"创建任务"的入参。返回 {ok:true, value:{...}} 或 {ok:false, code, error}。
 * 只做纯校验，不生成 id / 时间戳（那些由调用方给）。
 */
export function validateCreate(input) {
  if (!input || typeof input !== 'object') return fail('bad_input', '缺少任务参数');

  const name = String(input.name ?? '').trim();
  if (charLen(name) < LIMITS.nameMin || charLen(name) > LIMITS.nameMax) {
    return fail('name_length', `名称必须是 ${LIMITS.nameMin}–${LIMITS.nameMax} 字（收到 ${charLen(name)} 字）`);
  }

  const goal = String(input.goal ?? '');
  if (charLen(goal) < LIMITS.goalMin) {
    return fail('goal_length', `目标至少 ${LIMITS.goalMin} 字（收到 ${charLen(goal)} 字）：目标含糊就等于没目标`);
  }
  if (charLen(goal) > LIMITS.goalMax) {
    return fail('goal_length', `目标最多 ${LIMITS.goalMax} 字（收到 ${charLen(goal)} 字）`);
  }

  const steps = normalizeList(input.steps, LIMITS.stepMax, 'steps');
  if (!steps.ok) return steps;

  const checks = normalizeList(input.checks, LIMITS.checkMax, 'checks');
  if (!checks.ok) return checks;

  // 紧迫程度是"给个简单描述性词"的项（手稿：别用"10元/20分钟"压人），
  // 所以不给就按"一般"；给了就按 1–10 字校验。
  const urgency = String(input.urgency ?? '').trim() || '一般';
  if (charLen(urgency) < LIMITS.urgencyMin || charLen(urgency) > LIMITS.urgencyMax) {
    return fail('urgency_length', `紧迫程度必须是 ${LIMITS.urgencyMin}–${LIMITS.urgencyMax} 字（例：紧急 / 一般 / 低）`);
  }

  const fuse = normalizeFuse(input.fuse);
  if (!fuse.ok) return fuse;

  const members = normalizeMembers(input.members);
  if (!members.ok) return members;

  return {
    ok: true,
    value: {
      name,
      goal,
      steps: steps.value,
      checks: checks.value,
      urgency,
      fuse: fuse.value,
      members: members.value,
    },
  };
}

function normalizeList(raw, maxLen, field) {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return fail(`${field}_type`, `${field} 必须是字符串数组`);
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const item = String(raw[i] ?? '');
    if (charLen(item) > maxLen) {
      return fail(`${field}_too_long`, `${field} 第 ${i + 1} 项超过 ${maxLen} 字（收到 ${charLen(item)} 字）`);
    }
    out.push(item);
  }
  return { ok: true, value: out };
}

function normalizeFuse(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: { time: 0, money: 0, token: 0 } };
  if (typeof raw !== 'object') return fail('fuse_type', 'fuse 必须是 {time, money, token}');
  const value = { time: 0, money: 0, token: 0 };
  for (const key of ['time', 'money', 'token']) {
    if (raw[key] === undefined) continue;
    const n = Number(raw[key]);
    if (!Number.isFinite(n) || n < 0) return fail('fuse_value', `fuse.${key} 必须是 ≥0 的数字`);
    value[key] = n;
  }
  return { ok: true, value };
}

function normalizeMembers(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return fail('members_type', 'members 必须是会话 id 数组');
  return { ok: true, value: raw.map((x) => String(x ?? '')).filter(Boolean) };
}

/** 改字段时逐项校验（没给的字段不动） */
export function validatePatch(patch) {
  if (!patch || typeof patch !== 'object') return fail('bad_input', '缺少要修改的字段');
  const out = {};
  if (patch.name !== undefined) {
    const name = String(patch.name).trim();
    if (charLen(name) < LIMITS.nameMin || charLen(name) > LIMITS.nameMax) {
      return fail('name_length', `名称必须是 ${LIMITS.nameMin}–${LIMITS.nameMax} 字`);
    }
    out.name = name;
  }
  if (patch.goal !== undefined) {
    const goal = String(patch.goal);
    if (charLen(goal) < LIMITS.goalMin || charLen(goal) > LIMITS.goalMax) {
      return fail('goal_length', `目标必须是 ${LIMITS.goalMin}–${LIMITS.goalMax} 字`);
    }
    out.goal = goal;
  }
  if (patch.steps !== undefined) {
    const s = normalizeList(patch.steps, LIMITS.stepMax, 'steps');
    if (!s.ok) return s;
    out.steps = s.value;
  }
  if (patch.checks !== undefined) {
    const c = normalizeList(patch.checks, LIMITS.checkMax, 'checks');
    if (!c.ok) return c;
    out.checks = c.value;
  }
  if (patch.urgency !== undefined) {
    const u = String(patch.urgency).trim();
    if (charLen(u) < LIMITS.urgencyMin || charLen(u) > LIMITS.urgencyMax) {
      return fail('urgency_length', `紧迫程度必须是 ${LIMITS.urgencyMin}–${LIMITS.urgencyMax} 字`);
    }
    out.urgency = u;
  }
  if (patch.fuse !== undefined) {
    const f = normalizeFuse(patch.fuse);
    if (!f.ok) return f;
    out.fuse = f.value;
  }
  if (Object.keys(out).length === 0) return fail('nothing_to_update', '没有可修改的字段');
  return { ok: true, value: out };
}

// ── 成员与角色 ──────────────────────────────────────────────────────────

/** 成员集合：roles 里的三个 + members 数组，去重 */
export function memberSet(task) {
  const s = new Set();
  const roles = (task && task.roles) || {};
  for (const k of ['manager', 'worker', 'tester']) if (roles[k]) s.add(String(roles[k]));
  for (const m of (task && task.members) || []) s.add(String(m));
  return s;
}

/** 调用者在本任务里的角色：manager / worker / tester / member / outsider */
export function roleOf(task, sessionId) {
  const sid = String(sessionId || '');
  if (!sid) return 'outsider';
  const roles = (task && task.roles) || {};
  if (roles.manager === sid) return 'manager';
  if (roles.worker === sid) return 'worker';
  if (roles.tester === sid) return 'tester';
  return memberSet(task).has(sid) ? 'member' : 'outsider';
}

/** 能不能改状态：本项目成员才行（外人只能看） */
export function canChangeStatus(role) {
  return role === 'manager' || role === 'worker' || role === 'tester' || role === 'member';
}

// ── 状态机 ──────────────────────────────────────────────────────────────

/**
 * 推进 / 回退一个阶段。
 *
 * 返回：{ ok:true, status, events:[{kind, ...}] } 或 { ok:false, code, error }
 * events.kind：
 *   tester_wake   —— coding 完成，Tester 该上场了
 *   tester_pause  —— coding 回退，Tester 若在跑要停
 *   manager_notify—— testing 完成，通知 Manager
 *   cascade       —— 被连带置为未开始
 */
export function transition(task, { stage, action }, role) {
  // 2026-12-04：暂停 / 恢复（任务维持的一部分）。任何成员都能按，但非成员不行。
  if (action === 'pause' || action === 'resume') {
    if (!canChangeStatus(role)) return fail('not_member', '不是本项目成员，不能暂停 / 恢复');
    const paused = action === 'pause';
    return {
      ok: true,
      paused,
      pausedReason: paused ? String(task.pausedReasonHint || '') : null,
      events: [{ kind: paused ? 'task_paused' : 'task_resumed' }],
    };
  }
  if (!STAGES.includes(stage)) return fail('bad_stage', `阶段只能是 ${STAGES.join(' / ')}`);
  if (!ACTIONS.includes(action)) return fail('bad_action', `动作只能是 ${ACTIONS.join(' / ')}`);
  if (!canChangeStatus(role)) return fail('not_member', '不是本项目成员，不能改状态');

  const status = { ...(task.status || {}) };
  for (const s of STAGES) if (!PHASES.includes(status[s])) status[s] = 'not_started';

  const cur = status[stage];

  // ── 权限：Worker 只管 exploring / coding；Tester 只管 testing，但可回退任意阶段
  if (role === 'worker') {
    if (stage === 'testing') return fail('role_forbidden', 'Worker 不能推进 testing');
  } else if (role === 'tester') {
    if (stage !== 'testing' && action !== 'rollback') {
      return fail('role_forbidden', 'Tester 只能推进 testing（回退不限阶段）');
    }
  }

  // ── 动作合法性
  if (action === 'start') {
    if (cur !== 'not_started') return fail('bad_transition', `${stage} 当前是${PHASE_CN[cur]}，不能"开始"`);
    status[stage] = 'running';
  } else if (action === 'complete') {
    if (cur !== 'running') return fail('bad_transition', `${stage} 当前是${PHASE_CN[cur]}，不能"完成"`);
    // 核心约束：exploring 没完成，coding 不能置已完成（对任何人成立）
    if (stage === 'coding' && status.exploring !== 'completed') {
      return fail('exploring_incomplete', '探索还没完成，coding 不能置为已完成（"没弄清楚别开干活"）');
    }
    status[stage] = 'completed';
  } else { // rollback
    if (cur === 'not_started') return fail('bad_transition', `${stage} 已经是未开始，没有可回退的`);
    status[stage] = 'not_started';
  }

  // ── 连带效果
  const events = [];
  if (action === 'rollback') {
    if (stage === 'exploring') {
      // exploring 回退 → coding 与 testing 自动置未开始
      for (const s of ['coding', 'testing']) {
        if (status[s] !== 'not_started') {
          status[s] = 'not_started';
          events.push({ kind: 'cascade', stage: s, to: 'not_started' });
        }
      }
    } else if (stage === 'coding') {
      // coding 回退 → Tester 暂停，testing 置未开始
      if (status.testing !== 'not_started') {
        status.testing = 'not_started';
        events.push({ kind: 'cascade', stage: 'testing', to: 'not_started' });
      }
      events.push({ kind: 'tester_pause' });
    }
  } else if (action === 'complete') {
    if (stage === 'coding') events.push({ kind: 'tester_wake' });
    if (stage === 'testing') events.push({ kind: 'manager_notify' });
  }

  return { ok: true, status, events };
}

// ── 视图（谁能看到什么） ────────────────────────────────────────────────

/**
 * 熔断的可观测元信息（改进 4）：
 *   数值永远不出现，只告诉"设没设"和"设了哪几维"——
 *   否则调用方无法判断"我写的 fuse 到没到进去"，只能靠猜。
 */
export function fuseMeta(task) {
  const fuse = (task && task.fuse) || {};
  const dims = [];
  for (const key of ['time', 'money', 'token']) {
    if (Number(fuse[key]) > 0) dims.push(key);
  }
  return { fuse_set: dims.length > 0, fuse_dims: dims };
}

/**
 * 当前任务 + 角色下，**允许的下一步**（改进 2：别让人反复试错）。
 * 直接拿状态机暴力枚举 9 种组合，所以它永远和 transition() 一致，不会各说各话。
 */
export function allowedNextActions(task, role) {
  const out = [];
  for (const stage of STAGES) {
    for (const action of ACTIONS) {
      const r = transition(task, { stage, action }, role);
      if (r.ok) out.push(`${stage}:${action}`);
    }
  }
  return out;
}

/** 目标截断预览（改进 3：列表里能认出是哪张卡） */
export function previewGoal(task, chars = 30) {
  const goal = String((task && task.goal) || '');
  const charsArr = [...goal];
  return charsArr.length <= chars ? goal : charsArr.slice(0, chars).join('') + '…';
}

/**
 * 状态过滤（改进 3）：支持三种写法
 *   "running"           → 任一阶段是运行中
 *   "completed"         → 任一阶段是已完成
 *   "exploring"         → 该阶段不是"未开始"（即碰过）
 *   "exploring:running" → 该阶段精确等于该相位
 */
export function matchesStatus(task, filter) {
  const f = String(filter || '').trim();
  if (!f) return true;
  const status = (task && task.status) || {};
  if (f.includes(':')) {
    const [stage, phase] = f.split(':');
    return STAGES.includes(stage) && status[stage] === phase;
  }
  if (PHASES.includes(f)) return STAGES.some((s) => status[s] === f);
  if (STAGES.includes(f)) return status[f] !== 'not_started';
  return true; // 看不懂的过滤词就当没过滤（不悄悄把列表清空）
}

/**
 * 按角色裁剪任务卡。
 *   · fuse（熔断）**数值任何角色都看不到**，但 fuse_set / fuse_dims 可见（改进 4）；
 *   · urgency 不给 Tester（丁页："不给 Tester 看，检查要专心"）；
 *   · steps 是 Worker 可见项，Tester 只拿 checks。
 */
export function view(task, role) {
  const base = {
    id: task.id,
    name: task.name,
    goal: task.goal,
    status: { ...task.status },
    checks: [...(task.checks || [])],
    boardCount: (task.board || []).length,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
  // 改进 4：熔断只暴露"设没设、设了哪几维"，数值不出现
  const fm = fuseMeta(task);
  base.fuse_set = fm.fuse_set;
  base.fuse_dims = fm.fuse_dims;
  if (role !== 'tester') base.urgency = task.urgency;
  if (role === 'worker' || role === 'manager' || role === 'member') base.steps = [...(task.steps || [])];
  // userTokens 先只留占位，不外显内容
  base.userTokenCount = (task.userTokens || []).length;
  return base;
}

/** 熔断是否触发（插件自动判断用；返回触发的键） */
export function fuseHits(task, used) {
  const fuse = (task && task.fuse) || {};
  const hits = [];
  for (const key of ['time', 'money', 'token']) {
    const limit = Number(fuse[key]) || 0;
    if (limit > 0 && Number(used && used[key]) >= limit) hits.push(key);
  }
  return hits;
}

// ── 任务维持（keepAlive）：该不该把这只 Worker 再唤醒一次 ────────────────
/**
 * 纯判定：任务是否处于「需要维持活跃」的状态。
 *   · 已暂停 / 已完成（三阶段都 completed）/ 已删除（调用方不传）⇒ 都不维持；
 *   · 至少有一个成员，且 keepAlive 开关打开。
 */
export function shouldKeepAlive(task, { keepAlive = false, now = Date.now(), freshMs = 30 * 60_000 } = {}) {
  if (!task || keepAlive !== true) return false;
  if (task.paused === true) return false;
  // 2026-12-05 补：已作废/已收口的卡一律不再催。
  // 实测事故：卡 cancel 之后 exploring 仍是 running，shouldKeepAlive 只查阶段状态，
  // 于是 keepAlive 继续每 60 秒唤醒 5 个成员，往留言板里刷"任务仍在进行"。
  const lc = String(task.lifecycle || '');
  if (lc === 'cancelled' || lc === 'closed') return false;
  const st = task.status || {};
  const allDone = STAGES.every((s) => st[s] === 'completed');
  if (allDone) return false;
  if (!Array.isArray(task.members) || task.members.length === 0) return false;

  /*
   * 2026-12-05 修（实测噪声事故）：原来只要"没全完成 + 有成员"就催，
   * 于是「coding 已完成、等 Tester」的卡会被每 20 秒催一次 Worker，
   * 而 Worker 此刻根本没有可做的事 —— 这正是"卡交完了还被追债"的来源。
   * 现在只在「确实有人该干活」时催：
   *   · 某个阶段正在 running；或
   *   · 刚建 30 分钟内的新卡（还没有任何阶段开始，需要有人接手）。
   */
  const hasRunning = STAGES.some((s) => st[s] === 'running');
  if (hasRunning) return true;
  const allNotStarted = STAGES.every((s) => st[s] === 'not_started');
  if (!allNotStarted) return false;                 // 有完成、有未开始 ⇒ 在等别人，别催
  const created = Number(task.createdAt) || 0;
  return created > 0 && now - created <= freshMs;
}

/** 该不该在这一刻唤醒：未到上限、且距上次 ≥ gap */
export function shouldNudgeNow(entry, now, { maxRetries = 10, gapMs = 20000 } = {}) {
  if (!entry) return false;
  if (entry.paused === true) return false;
  if ((entry.retries || 0) >= maxRetries) return false;
  if (entry.lastNudgeAt && now - entry.lastNudgeAt < gapMs) return false;
  return true;
}
/** keepAlive 的缺省值（2026-12-04 用户定：默认开）。 */
export function resolveKeepAlive(config = {}) {
  return config.keepAlive !== false;
}
// ── 归属（owner）：任何任务与它从属的管理员是一对一关系 ────────────────────
/** 只有管理员能建卡（建卡即成为唯一 owner） */
export function canCreateTask(actor, admins = []) {
  const sid = String(actor || '');
  if (!sid) return false;
  return Array.isArray(admins) && admins.map(String).includes(sid);
}

/** 列表里显示 owner 前 8 位，便于辨认 */
export function ownerShort(owner) {
  const s = String(owner || '');
  if (!s) return '-';
  const bare = s.startsWith('session-') ? s.slice(8) : s;
  return bare.slice(0, 8) || '-';
}

/** 换归属：只有管理员能改，且必须换成一个真实的管理员会话 */
export function canChangeOwner(actor, admins = []) {
  return canCreateTask(actor, admins);
}


