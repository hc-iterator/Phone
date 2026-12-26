/**
 * dsh-agent-bus · 自动续派（保活）纯逻辑（无 IO / 无 Cordis）
 * =====================================================================
 * 口径（2026-12-25 用户）：
 *   · worker 干完一轮、其绑定的任务还没完成（非终止态）→ 自动再唤醒它继续干；
 *   · 可定时 / 退避，投递失败重试；连续无进展有上限，绝不死循环；
 *   · worker 用 returnQuestion 问 PM 时：awaiting 置位 → 永不自动重派，直到收到答复。
 *
 * 任务状态只读 dsh-task-manage 的 tasks.json；这里不写任务卡。
 * 判定与调度都做成纯逻辑，index.js 只负责事件、投递、落盘。
 */

export const CONTINUATION_DEFAULTS = {
  enabled: true,
  /** turn/end 后先等多久再续派（让本轮状态落盘、回话事件走完）。 */
  settleMs: 5000,
  /** 兜底对账间隔：只处理“已到期”的记录，不会看到空闲就乱叫。 */
  pollMs: 15000,
  /** 投递失败 / 连续无进展的退避（毫秒）。 */
  backoffMs: [15000, 30000, 60000, 120000, 300000],
  /** 连续这么多次唤醒都没有进展 → 停手并通知 PM。 */
  maxAttempts: 5,
  /** 到点了但 worker 还在跑：延后再看。 */
  busyRecheckMs: 15000,
};

const STAGES = ['exploring', 'coding', 'testing'];

export function resolveContinuationOptions(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  const backoff = Array.isArray(c.backoffMs) && c.backoffMs.length
    ? c.backoffMs.map((v) => Math.max(0, Number(v) || 0))
    : CONTINUATION_DEFAULTS.backoffMs.slice();
  return {
    enabled: c.enabled !== false,
    settleMs: num(c.settleMs, CONTINUATION_DEFAULTS.settleMs),
    pollMs: Math.max(50, num(c.pollMs, CONTINUATION_DEFAULTS.pollMs)),
    backoffMs: backoff,
    maxAttempts: Math.max(1, Math.floor(num(c.maxAttempts, CONTINUATION_DEFAULTS.maxAttempts))),
    busyRecheckMs: Math.max(50, num(c.busyRecheckMs, CONTINUATION_DEFAULTS.busyRecheckMs)),
  };
}

/** 终止态：暂停（冻结）/ 已取消 / 已收口 / 三阶段全 completed。 */
export function isTerminalTask(task) {
  if (!task || typeof task !== 'object') return true;
  if (task.paused === true) return true;
  const lc = String(task.lifecycle || '');
  if (lc === 'cancelled' || lc === 'closed') return true;
  const st = task.status || {};
  return STAGES.every((s) => st[s] === 'completed');
}

/**
 * 这张卡的责任 worker 是不是 W：
 *   优先 boundSession；没有 boundSession 才退回 roles.worker。
 *   不再像旧 keepAlive 那样把 members 里所有会话（含 Tester/PM）都叫起来。
 */
export function isTaskWorker(task, workerId) {
  if (!task || !workerId) return false;
  const w = String(workerId);
  if (task.boundSession) return String(task.boundSession) === w;
  const rw = task.roles && task.roles.worker;
  return rw !== undefined && rw !== null && String(rw) === w;
}

/** W 当前该继续干的卡：绑给它 + 非终止态。 */
export function eligibleTasks(tasksById, workerId) {
  const list = tasksById && typeof tasksById === 'object' ? Object.values(tasksById) : [];
  return list.filter((t) => t && !isTerminalTask(t) && isTaskWorker(t, workerId));
}

/** 进度快照：round / 三阶段 / updatedAt。变了 = 有进展，退避计数清零。 */
export function taskSignature(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  return list.map((t) => [
    String(t.id || t.name || ''),
    Number.isFinite(Number(t.round)) ? Number(t.round) : 0,
    String((t.status && t.status.exploring) || ''),
    String((t.status && t.status.coding) || ''),
    String((t.status && t.status.testing) || ''),
    Number(t.updatedAt) || 0,
  ].join(':')).sort().join('|');
}

function emptyWorker() {
  return {
    retries: 0,          // 连续尝试次数（投递失败或唤醒后无进展）
    nextDueAt: null,     // 下次可唤醒时间；null = 不在排队
    lastWakeAt: 0,
    snapshot: null,      // 上次唤醒时的 taskSignature
    awaiting: null,      // { to, question, askedAt }：等 PM 答复，禁止续派
    gaveUp: false,       // 连续无进展到顶：停手，等进度变化/人工复位
    gaveUpNotifiedFor: null,
    lastTurnEndAt: 0,
  };
}

export class ContinuationScheduler {
  constructor(opts = {}) {
    this.readTasks = opts.readTasks || (() => ({}));
    /** async (workerId, tasks) => boolean；true = 投递成功。 */
    this.wake = opts.wake || (async () => true);
    this.isRunning = opts.isRunning || (() => false);
    /** 到上限时通知 PM 一次（同步回调，失败不影响调度）。 */
    this.onGiveUp = opts.onGiveUp || (() => {});
    this.persist = opts.persist || (() => {});
    this.now = opts.now || (() => Date.now());
    this.opts = resolveContinuationOptions(opts.continuation || {});
    const st = opts.state && typeof opts.state === 'object' ? opts.state : {};
    this.state = st.workers && typeof st.workers === 'object' ? st : { workers: {} };
    this._busy = false;
  }

  _get(id) {
    if (!this.state.workers[id]) this.state.workers[id] = emptyWorker();
    const s = this.state.workers[id];
    // 旧状态文件可能缺字段，补齐。
    for (const [k, v] of Object.entries(emptyWorker())) if (s[k] === undefined) s[k] = v;
    return s;
  }

  _save() { try { this.persist(this.state); } catch { /* 落盘失败不能弄坏会话 */ } }
  _reset(s) {
    s.retries = 0; s.nextDueAt = null; s.snapshot = null; s.gaveUp = false;
    s.gaveUpNotifiedFor = null; s.lastWakeAt = 0;
  }
  _delayAfter(s) {
    const b = this.opts.backoffMs;
    return b[Math.min(Math.max(0, s.retries - 1), b.length - 1)];
  }
  _giveUp(id, s, tasks) {
    if (s.gaveUp) return;
    s.gaveUp = true;
    s.nextDueAt = null;
    this._save();
    try { this.onGiveUp(id, tasks, { attempts: s.retries }); } catch { /* 通知失败不重试死循环 */ }
  }

  /** 最早到期的时刻；没有排队返回 null。 */
  nextDueAt() {
    let min = null;
    for (const s of Object.values(this.state.workers)) {
      if (s && s.nextDueAt != null && (min === null || s.nextDueAt < min)) min = s.nextDueAt;
    }
    return min;
  }

  /**
   * worker 刚结束一轮：如果它是某张非终止卡的 worker，就安排续派。
   * 注意：这里不会给从没跑过 turn 的老卡乱排——只在 turn/end 时才会排期。
   */
  noteTurnEnd(workerId, now = this.now()) {
    if (!this.opts.enabled) return { action: 'disabled' };
    const id = String(workerId || '');
    if (!id) return { action: 'ignored' };
    const s = this._get(id);
    s.lastTurnEndAt = now;
    if (s.awaiting) { s.nextDueAt = null; this._save(); return { action: 'blocked', worker: id }; }
    const tasks = eligibleTasks(this.readTasks(), id);
    if (tasks.length === 0) {
      this._reset(s); s.nextDueAt = null; this._save();
      return { action: 'idle', worker: id };
    }
    const sig = taskSignature(tasks);
    if (s.snapshot !== null && s.snapshot !== sig) { s.retries = 0; s.gaveUp = false; s.gaveUpNotifiedFor = null; }
    s.snapshot = sig;
    if (s.gaveUp) { s.nextDueAt = null; this._save(); return { action: 'gaveup', worker: id }; }
    if (s.retries >= this.opts.maxAttempts) {
      this._giveUp(id, s, tasks);
      return { action: 'gaveup', worker: id };
    }
    const delay = s.retries === 0 ? this.opts.settleMs : this._delayAfter(s);
    s.nextDueAt = now + delay;
    this._save();
    return { action: 'scheduled', worker: id, delayMs: delay };
  }

  /** returnQuestion 成功送达发起者（PM）后：永远阻塞自动续派，不设超时。 */
  noteAwaiting(workerId, info = {}) {
    if (!this.opts.enabled) return false;
    const id = String(workerId || '');
    if (!id) return false;
    const s = this._get(id);
    s.awaiting = {
      to: String(info.to || ''),
      question: String(info.question || '').slice(0, 500),
      askedAt: info.askedAt != null ? info.askedAt : this.now(),
    };
    s.nextDueAt = null;
    this._save();
    return true;
  }

  /** 有入站消息到了（cmd_send/agent_send 送达，或用户/Agent 消息事件）：解除等待。 */
  noteInbound(workerId) {
    const id = String(workerId || '');
    const s = this.state.workers[id];
    if (!s || !s.awaiting) return false;
    s.awaiting = null;
    this._save();
    return true;
  }

  /**
   * 到点检查（由 index.js 的定时器/轮询调用）。只有 nextDueAt <= now 的 worker 才会被处理。
   * @returns {Promise<Array<{worker:string,action:string}>>}
   */
  async tick(now = this.now()) {
    if (!this.opts.enabled) return [];
    if (this._busy) return [];
    this._busy = true;
    const results = [];
    try {
      for (const [id, s] of Object.entries(this.state.workers)) {
        if (!s || s.nextDueAt == null || s.nextDueAt > now) continue;
        if (s.awaiting) { s.nextDueAt = null; this._save(); results.push({ worker: id, action: 'blocked' }); continue; }
        const tasks = eligibleTasks(this.readTasks(), id);
        if (tasks.length === 0) { this._reset(s); s.nextDueAt = null; this._save(); results.push({ worker: id, action: 'idle' }); continue; }
        if (s.gaveUp) { s.nextDueAt = null; this._save(); results.push({ worker: id, action: 'gaveup' }); continue; }
        const sig = taskSignature(tasks);
        if (s.snapshot !== null && s.snapshot !== sig) { s.retries = 0; s.gaveUp = false; s.gaveUpNotifiedFor = null; }
        s.snapshot = sig;
        if (s.retries >= this.opts.maxAttempts) { this._giveUp(id, s, tasks); results.push({ worker: id, action: 'gaveup' }); continue; }
        if (this.isRunning(id)) {
          s.nextDueAt = now + this.opts.busyRecheckMs; this._save();
          results.push({ worker: id, action: 'busy' });
          continue;
        }
        let ok = false;
        try { ok = await this.wake(id, tasks); } catch { ok = false; }
        s.retries += 1;
        s.lastWakeAt = now;
        s.snapshot = sig;
        if (ok) {
          s.nextDueAt = null; this._save();
          results.push({ worker: id, action: 'woke', attempt: s.retries, tasks: tasks.map((t) => t.id || t.name) });
        } else if (s.retries >= this.opts.maxAttempts) {
          this._giveUp(id, s, tasks);
          results.push({ worker: id, action: 'gaveup', attempt: s.retries, tasks: tasks.map((t) => t.id || t.name) });
        } else {
          s.nextDueAt = now + this._delayAfter(s); this._save();
          results.push({ worker: id, action: 'retry', attempt: s.retries, delayMs: this._delayAfter(s) });
        }
      }
    } finally {
      this._busy = false;
    }
    return results;
  }
}
