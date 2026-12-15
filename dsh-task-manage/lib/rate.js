/**
 * dsh-task-manage · lib/rate.js
 * ============================================================================
 * 第七章「两档限速」。
 *
 * 一档 · PM 限速：
 *   PM 调 edit/read/write 这类接口 **不超过 15 次/分钟**，超了直接报 rate_limited。
 *   滑动窗口（60s），按 actor 分别计数。
 *
 * 二档 · Worker 排队：
 *   · 同一项目 **≥5 个 Worker 在跑** 时，发往该项目「空闲 Worker」的插件消息要排队；
 *   · 排队**按 Worker 计，不按消息计**（同一个 Worker 多条消息只占一个位）；
 *   · 刚停下的 Worker 优先级低；
 *   · 优先级随「等待时长」与「积压条数」上升；
 *   · 某 Worker 优先级到阈值 ⇒ 通知「在跑最早的 Worker」暂停让位，把等待者换上去。
 *
 * 纯逻辑（无 IO、无 Cordis），状态由调用方持有，可直接单测。
 */

export const PM_LIMIT = 15;
export const PM_WINDOW_MS = 60_000;
export const RUNNING_THRESHOLD = 5;      // ≥5 个在跑 ⇒ 开始排队
export const DEFAULT_PRIORITY_THRESHOLD = 5;

/** 新建一份限速状态（调用方持有） */
export function createState() {
  return {
    pm: new Map(),        // actor → number[]（时间戳，滑动窗口）
    queues: new Map(),    // projectId → Map(workerId → entry)
    running: new Map(),   // projectId → Map(workerId → startedAt)
  };
}

// ── 一档：PM 限速 ─────────────────────────────────────────────────────────

/** 清掉窗口外的旧记录 */
function slide(ticks, now, windowMs) {
  const out = ticks.filter((t) => now - t < windowMs);
  return out;
}

/**
 * PM 调接口前先过这一道。
 * @returns {{ok:true, used:number, remaining:number}
 *          |{ok:false, code:'rate_limited', error:string, used:number, resetAt:number}}
 */
export function pmTake(state, { actor, now = Date.now(), limit = PM_LIMIT, windowMs = PM_WINDOW_MS } = {}) {
  const who = String(actor || '');
  if (!who) return { ok: false, code: 'bad_actor', error: '拿不到 actor' };
  const ticks = slide(state.pm.get(who) || [], now, windowMs);
  if (ticks.length >= limit) {
    const resetAt = ticks[0] + windowMs;
    state.pm.set(who, ticks);
    return {
      ok: false, code: 'rate_limited', used: ticks.length, resetAt,
      error: `rate_limited：PM 每分钟最多 ${limit} 次（已用 ${ticks.length} 次，${Math.ceil((resetAt - now) / 1000)} 秒后可再调）`,
    };
  }
  ticks.push(now);
  state.pm.set(who, ticks);
  return { ok: true, used: ticks.length, remaining: limit - ticks.length };
}

/** 只读：某个 actor 当前窗口用了多少次 */
export function pmUsage(state, { actor, now = Date.now(), windowMs = PM_WINDOW_MS } = {}) {
  const ticks = slide(state.pm.get(String(actor || '')) || [], now, windowMs);
  return ticks.length;
}

// ── 二档：Worker 排队 ─────────────────────────────────────────────────────

/** 标记某项目的在跑 Worker（测试与调用方共用） */
export function markRunning(state, { projectId, workerId, now = Date.now() } = {}) {
  const p = String(projectId || '');
  if (!state.running.has(p)) state.running.set(p, new Map());
  state.running.get(p).set(String(workerId), now);
}

export function markStopped(state, { projectId, workerId } = {}) {
  const p = String(projectId || '');
  const m = state.running.get(p);
  if (!m) return;
  m.delete(String(workerId));
  // 记一笔"刚停下"，给低优先级用
  const q = state.queues.get(p);
  if (q && q.has(String(workerId))) q.get(String(workerId)).justStopped = true;
}

export function runningCount(state, projectId) {
  return (state.running.get(String(projectId || '')) || new Map()).size;
}

/** 该不该排队：项目里在跑的 ≥ RUNNING_THRESHOLD 且目标 Worker 空闲 */
export function shouldQueue(state, { projectId, workerId, threshold = RUNNING_THRESHOLD } = {}) {
  const p = String(projectId || '');
  const running = state.running.get(p) || new Map();
  if (running.has(String(workerId))) return { queue: false, reason: 'running' };
  if (running.size < threshold) return { queue: false, reason: 'below_threshold', running: running.size };
  return { queue: true, running: running.size };
}

/**
 * 把一个等待中的 Worker 放进队列（**按 Worker 计**：同一个 workerId 只占一个位）。
 * @returns {{ok:true, queued:boolean, entry:object}}
 */
export function enqueue(state, { projectId, workerId, now = Date.now(), message = '' } = {}) {
  const p = String(projectId || '');
  const w = String(workerId || '');
  if (!p || !w) return { ok: false, code: 'bad_args', error: 'projectId 与 workerId 都不能为空' };
  const decision = shouldQueue(state, { projectId: p, workerId: w });
  if (!decision.queue) return { ok: true, queued: false, reason: decision.reason, entry: null };

  if (!state.queues.has(p)) state.queues.set(p, new Map());
  const q = state.queues.get(p);
  const exist = q.get(w);
  if (exist) {
    // 同一个 Worker 再来消息：入队时间不变，只累加积压条数
    exist.messages += 1;
    exist.lastAt = now;
    if (message) exist.preview.push(String(message).slice(0, 40));
    return { ok: true, queued: true, entry: exist, deduped: true };
  }
  const entry = {
    workerId: w, since: now, lastAt: now, messages: 1,
    justStopped: false, preview: message ? [String(message).slice(0, 40)] : [],
  };
  q.set(w, entry);
  return { ok: true, queued: true, entry };
}

/**
 * 优先级：
 *   等待时长（分钟）× 1 + 积压条数 × 0.5 − 刚停下 2 分。
 * 也就是说：等得越久、压得越多 ⇒ 越高；刚被停下 ⇒ 越低（让位惩罚）。
 */
export function priorityOf(entry, { now = Date.now(), queueDepth = 0 } = {}) {
  if (!entry) return 0;
  const waitedMin = Math.max(0, (now - entry.since) / 60_000);
  const depthBonus = Math.max(0, Number(queueDepth) || 0) * 0.5;
  const penalty = entry.justStopped ? 2 : 0;
  return Number((waitedMin + (entry.messages || 1) * 0.5 + depthBonus - penalty).toFixed(3));
}

/** 队列排序（高优先级在前） */
export function rank(state, { projectId, now = Date.now() } = {}) {
  const q = state.queues.get(String(projectId || '')) || new Map();
  const depth = q.size;
  return [...q.values()]
    .map((e) => ({ ...e, priority: priorityOf(e, { now, queueDepth: depth }) }))
    .sort((a, b) => b.priority - a.priority || a.since - b.since);
}

/**
 * 到阈值就选一个「在跑最早的 Worker」让位。
 * @returns {{ok:true, preempt:false}
 *          |{ok:true, preempt:true, pauseWorkerId, replaceWith, priority, notice}}
 */
export function pickPreemption(state, { projectId, now = Date.now(), threshold = DEFAULT_PRIORITY_THRESHOLD } = {}) {
  const p = String(projectId || '');
  const ranked = rank(state, { projectId: p, now });
  if (ranked.length === 0) return { ok: true, preempt: false, reason: 'empty_queue' };
  const top = ranked[0];
  if (top.priority < threshold) return { ok: true, preempt: false, reason: 'below_priority', priority: top.priority };

  const running = state.running.get(p) || new Map();
  if (running.size === 0) return { ok: true, preempt: false, reason: 'nobody_running' };
  // 在跑最早（startedAt 最小）的那个
  const earliest = [...running.entries()].sort((a, b) => a[1] - b[1])[0];
  return {
    ok: true, preempt: true,
    pauseWorkerId: earliest[0], replaceWith: top.workerId,
    priority: top.priority,
    notice: `请 ${earliest[0]} 暂停让位：${top.workerId} 已等待 ${Math.round((now - top.since) / 1000)} 秒、积压 ${top.messages} 条，优先级 ${top.priority}`,
  };
}

/** 让位完成后：等待者上位（进 running、出队列） */
export function promote(state, { projectId, workerId, now = Date.now() } = {}) {
  const p = String(projectId || '');
  const q = state.queues.get(p);
  if (q) q.delete(String(workerId));
  markRunning(state, { projectId: p, workerId, now });
  return { ok: true, workerId: String(workerId), running: runningCount(state, p) };
}
