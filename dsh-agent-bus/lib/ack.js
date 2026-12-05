/**
 * dsh-agent-bus · 轮末 ack 台账（纯逻辑，无 IO / 无 Cordis）
 * =====================================================================
 * 用户设计原话："插件盯 Worker；若这一轮是管理员发起的，插件就一直唤醒已停止的
 * Worker，直到它调用上报接口。这个接口不写文字，只记录「本回合已上报」。"
 *
 * 规则（全部在这里，index.js 只负责投递与挂事件）：
 *   · pending：给某 Worker 发过消息 ⇒ 记一条 {requestId, from, at}；
 *   · 该 Worker 下一回合 turn/end 时：
 *       - 若本回合调过 report_ack ⇒ 消账（acked）；
 *       - 否则 ⇒ missed，按 retries 决定"再唤醒一次"还是"gaveUp"；
 *   · 重试上限 3 次，每次间隔 ≥ retryGapMs（默认 20 秒）；
 *   · 同一 session 每分钟最多唤醒 1 次（wakeGapMs）；
 *   · 一小时内已 gaveUp 过的 session 不再纠缠；
 *   · gaveUp 台账**只写一条**，不重复刷。
 *
 * 安全阀默认关：ackEnforce=false 时只记账、绝不唤醒（用户最担心轰炸）。
 */

export const FIXED_ACK_PROMPT = '【系统】请调用 report_ack（零参数），不要解释、不要重做工作。';

export const ACK_DEFAULTS = {
  enabled: false,
  maxRetries: 10,   // 2026-12-04 最终口径：默认 10（可配 maxAckRetries）
  retryGapMs: 20000,
  wakeGapMs: 60000,
  gaveUpCooldownMs: 3600000,
};

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export class AckLedger {
  constructor(config = {}) {
    this.enabled = config.ackEnforce === true;
    this.maxRetries = num(config.maxAckRetries ?? config.ackMaxRetries ?? ACK_DEFAULTS.maxRetries, ACK_DEFAULTS.maxRetries);
    this.retryGapMs = num(config.ackRetryGapMs ?? ACK_DEFAULTS.retryGapMs, ACK_DEFAULTS.retryGapMs);
    this.wakeGapMs = num(config.ackWakeGapMs ?? ACK_DEFAULTS.wakeGapMs, ACK_DEFAULTS.wakeGapMs);
    this.gaveUpCooldownMs = num(config.ackGaveUpCooldownMs ?? ACK_DEFAULTS.gaveUpCooldownMs, ACK_DEFAULTS.gaveUpCooldownMs);
    /** sessionId → { requestId, from, at, retries, lastWakeAt, missedAt } */
    this.pending = new Map();
    /** `${sessionId}:${turnId}` → at（本回合已 ack 的凭据） */
    this.acked = new Map();
    /** sessionId → 最近一次 gaveUp 的时间 */
    this.gaveUpAt = new Map();
    /** 台账（只留极短一行，供 Manager 侧看） */
    this.ledger = [];
  }

  /** B 步：给某 Worker 发过消息 ⇒ 记 pending（同 session 覆盖旧的，只跟最近一条） */
  notePending(sessionId, { requestId, from, at } = {}) {
    const sid = String(sessionId || '');
    if (!sid) return { ok: false };
    this.pending.set(sid, {
      requestId: requestId === undefined ? null : requestId,
      from: from === undefined ? null : String(from),
      at: Number(at) || Date.now(),
      retries: 0,
      lastWakeAt: 0,
      missedAt: 0,
    });
    return { ok: true };
  }

  /** A 步：report_ack —— 同一回合重复 ack 只记一次 */
  noteAck(sessionId, turnId, at = Date.now()) {
    const sid = String(sessionId || '');
    if (!sid) return { ok: false, duplicate: false };
    const key = `${sid}:${turnId === undefined ? 'unknown' : turnId}`;
    if (this.acked.has(key)) return { ok: true, duplicate: true };
    this.acked.set(key, Number(at) || Date.now());
    // 这里刻意**不**删 pending：消账统一由轮末 onTurnEnd 做，
    // 否则"ack 了但还没到轮末"就无法区分「已 ack」与「没收到」。
    return { ok: true, duplicate: false };
  }

  /** 该 session 在本回合有没有 ack 过 */
  ackedFor(sessionId, turnId) {
    return this.acked.has(`${String(sessionId || '')}:${turnId === undefined ? 'unknown' : turnId}`);
  }

  /** 一小时内已 gaveUp 过 ⇒ 别再纠缠 */
  inGaveUpCooldown(sessionId, now = Date.now()) {
    const at = this.gaveUpAt.get(String(sessionId || ''));
    return at !== undefined && now - at < this.gaveUpCooldownMs;
  }

  /**
   * C 步：回合结束时判定。
   * @returns {{action:'off'|'none'|'acked'|'retry'|'gaveup'|'throttled'|'cooldown', retries?:number, prompt?:string, reason?:string}}
   */
  onTurnEnd(sessionId, { turnId, reported = false, now = Date.now() } = {}) {
    const sid = String(sessionId || '');
    if (!this.enabled) return { action: 'off' };
    const entry = this.pending.get(sid);
    if (!entry) return { action: 'none', reason: 'no-pending' };

    // 最终口径（2026-12-04 用户原话）：**停手就唤醒，直到 ack 才不再唤醒**。
    // 发过 agent_send/cmd_reply 不等于 ack 过，照样继续唤醒。
    if (this.ackedFor(sid, turnId)) {
      this.pending.delete(sid);
      return { action: 'acked' };
    }

    if (this.inGaveUpCooldown(sid, now)) return { action: 'cooldown' };

    // 全局安全阀：同一 session 每分钟最多唤醒一次
    if (entry.lastWakeAt > 0 && now - entry.lastWakeAt < this.wakeGapMs) {
      return { action: 'throttled', retries: entry.retries };
    }

    if (entry.retries >= this.maxRetries) {
      return this.giveUp(sid, now);
    }

    entry.retries += 1;
    entry.lastWakeAt = now;
    entry.missedAt = entry.missedAt || now;
    return { action: 'retry', retries: entry.retries, prompt: FIXED_ACK_PROMPT };
  }

  /** 达上限：记 gaveUp，台账只写一条 */
  giveUp(sessionId, now = Date.now()) {
    const sid = String(sessionId || '');
    const already = this.gaveUpAt.has(sid);
    this.gaveUpAt.set(sid, now);
    this.pending.delete(sid);
    if (!already) this.ledger.push(`session ${sid} 未 ack（${this.maxRetries} 次）`);
    return { action: 'gaveup', retries: this.maxRetries };
  }


  /**
   * 管理员叫停任务时清账（否则"停了还被唤醒"）：
   * 清 pending + 清该 session 的 ack 记录 + 清 gaveUp 冷却，让下一次派活从零开始。
   * @returns {{clearedPending:boolean, clearedGaveUp:boolean}}
   */
  clearFor(sessionId) {
    const sid = String(sessionId || '');
    const hadPending = this.pending.delete(sid);
    for (const key of [...this.acked.keys()]) {
      if (key.startsWith(`${sid}:`)) this.acked.delete(key);
    }
    const hadGaveUp = this.gaveUpAt.delete(sid);
    return { clearedPending: hadPending, clearedGaveUp: hadGaveUp };
  }

  /** 该 session 是否存在待办 ack（诊断用） */
  hasPending(sessionId) {
    return this.pending.has(String(sessionId || ''));
  }

  /** 台账（去重后的一行行） */
  ledgerLines() {
    return [...this.ledger];
  }

  /** 自测/诊断用 */
  snapshot() {
    return {
      enabled: this.enabled,
      pending: [...this.pending.entries()].map(([k, v]) => ({ sessionId: k, ...v })),
      acked: [...this.acked.keys()],
      gaveUp: [...this.gaveUpAt.entries()].map(([k, v]) => ({ sessionId: k, at: v })),
      ledger: this.ledgerLines(),
    };
  }
}

/**
 * 硬约束（2026-12-04 用户明确）：**唠叨只在"管理员给它发过消息"之后才开始**。
 * 所以调用方在建 pendingAck 之前必须先问这一句：
 *   发消息的人是不是管理员（Manager / 权限管理员）？
 * 不是管理员的（Worker 之间互发、子代理通知…）一律不记账 ⇒ 那个 session 永远不会被唠叨。
 *
 * @param {string} senderId 发送者会话 id
 * @param {Set<string>|string[]} admins 管理员名单（读 pm/state.json 得到）
 */
export function shouldTrackAck(senderId, admins) {
  const sid = String(senderId || '');
  if (!sid) return false;
  if (admins instanceof Set) return admins.has(sid);
  if (Array.isArray(admins)) return admins.includes(sid);
  return false;
}

/**
 * 谁能停别人的活（2026-12-04 用户要求）：仅 manager / approver。
 * admins 一并算作 manager（管理员本来就该能停）。
 * @param {string} senderId
 * @param {{admins?:string[], managers?:string[], approvers?:string[]}} roles
 */
export function canStopTask(senderId, roles = {}) {
  const sid = String(senderId || '');
  if (!sid) return false;
  const list = (v) => (Array.isArray(v) ? v.map(String) : (v instanceof Set ? [...v].map(String) : []));
  return list(roles.admins).includes(sid)
    || list(roles.managers).includes(sid)
    || list(roles.approvers).includes(sid);
}
