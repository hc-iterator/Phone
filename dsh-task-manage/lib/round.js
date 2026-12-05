/**
 * dsh-task-manage · lib/round.js
 * ============================================================================
 * 轮次与三阶段状态机的**纯逻辑**实现（无 IO、无 Cordis、可直接单测）。
 * 结构依据：docs/任务-数据结构.md（v1）第五节 Round + 第六节不变量 3/4。
 *
 * 对外只有三个动作（2026-12-05 设计稿定稿口径）：
 *   · next  —— 只负责「推进到 running」：把下一个未开始的阶段点起来；
 *   · ahead —— 只负责「完成」：由项目经理放行，pio 是放行凭证，写进 approvals[]；
 *   · back  —— 阶段回退：round += 1，旧轮归档只读。
 *
 * 已删除（不属于本模块的职责）：
 *   · rewind —— 归 task_repo（开新分支），留在 round 里会让人以为能"回退轮次"；
 *   · jumpahead / jumpback —— 与 ahead / back 语义重复，合并。
 *
 * 不变量：
 *   3. testing 置 completed 必须有 ahead 放行记录（pio 非空）；
 *   4. 每次 back 必须 round += 1，且旧轮 status="archived" 只读。
 *
 * 所有函数都是「返回新 task，不改入参」——调用方拿返回值去落盘。
 */

export const STAGES = ['exploring', 'coding', 'testing'];
export const PHASES = ['not_started', 'running', 'completed'];

const ZH = { exploring: '探索', coding: '编码', testing: '测试' };

const clone = (v) => JSON.parse(JSON.stringify(v));

function fail(code, error) {
  return { ok: false, code, error };
}

/** 补齐 status / rounds / round / approvals；不覆盖已有值 */
export function normalize(task) {
  const t = clone(task || {});
  if (!t.status || typeof t.status !== 'object') t.status = {};
  for (const s of STAGES) if (!PHASES.includes(t.status[s])) t.status[s] = 'not_started';
  if (!Array.isArray(t.rounds)) {
    t.rounds = [{ n: 1, startAt: Date.now(), startedBy: t.createdBy || '', reason: 'init', deliveries: [], status: 'open' }];
  }
  if (!Number.isInteger(t.round) || t.round < 1) t.round = 1;
  if (!Array.isArray(t.approvals)) t.approvals = [];
  return t;
}

/** 当前 open 的那一轮（没有就补） */
function openRound(t, by, now, reason) {
  let r = t.rounds.find((x) => x.n === t.round);
  if (!r) {
    r = { n: t.round, startAt: now, startedBy: by, reason, deliveries: [], status: 'open' };
    t.rounds.push(r);
  }
  return r;
}

/** 当前轮归档（不变量 4：旧轮只读） */
function archiveCurrent(t) {
  const r = t.rounds.find((x) => x.n === t.round);
  if (r && r.status === 'open') r.status = 'archived';
}

/** 当前正在跑的阶段；没有则返回第一个 not_started */
export function currentStage(task) {
  const t = normalize(task);
  const running = STAGES.find((s) => t.status[s] === 'running');
  if (running) return running;
  return STAGES.find((s) => t.status[s] === 'not_started') || null;
}

/** 该卡是不是全部做完 */
export function isDone(task) {
  const t = normalize(task);
  return STAGES.every((s) => t.status[s] === 'completed');
}

/**
 * next —— 只推进到 running，不完成任何阶段。
 * 有 running 阶段时就记录本轮交付，不改状态（避免"重复点起来"）。
 * @param {object} task
 * @param {{by?:string, message?:string, now?:number}} opts
 */
export function next(task, { by = '', message = '', now = Date.now(), state = '' } = {}) {
  const t = normalize(task);
  if (t.lifecycle === 'cancelled' || t.lifecycle === 'closed') return fail('lifecycle_locked', '任务已取消/收口，不能再推进');

  const want = String(state || '').toLowerCase();
  const running = STAGES.find((s) => t.status[s] === 'running');
  const current = running || STAGES.find((s) => t.status[s] === 'not_started') || null;

  // ① 简表：`next PIO state(new) message` —— 填「已完成」**不产生实质效果，只通知签发 PM**。
  if (want === 'completed') {
    const r = openRound(t, by, now, 'next');
    if (message) r.deliveries.push({ at: now, by, message: String(message).slice(0, 200) });
    t.updatedAt = now;
    return {
      ok: true, task: t, stage: current, notified: true, changed: false, round: t.round,
      events: [{ kind: 'notify_pm', stage: current, message: String(message || '').slice(0, 200) }],
    };
  }

  // ② 全完成不是失败：通知照样要发出去，不能被调用方当错误吞掉。
  const allDone = STAGES.every((s) => t.status[s] === 'completed');
  if (allDone) {
    const r = openRound(t, by, now, 'next');
    if (message) r.deliveries.push({ at: now, by, message: String(message).slice(0, 200) });
    t.updatedAt = now;
    return {
      ok: true, task: t, stage: null, done: true, notified: true, changed: false, round: t.round,
      events: [{ kind: 'all_done_notify', message: String(message || '').slice(0, 200) }],
    };
  }

  if (!current) return fail('nothing_to_start', '没有可推进的阶段');

  const wasRunning = Boolean(running);
  if (!wasRunning) t.status[current] = 'running';

  const r = openRound(t, by, now, 'next');
  if (message) r.deliveries.push({ at: now, by, message: String(message).slice(0, 200) });
  t.updatedAt = now;
  return {
    ok: true, task: t, stage: current, alreadyRunning: wasRunning, changed: !wasRunning, round: t.round,
    events: wasRunning ? [{ kind: 'delivery', stage: current }] : [{ kind: 'stage_started', stage: current }],
  };
}

/**
 * ahead —— 只负责「完成」当前 running 阶段，pio 是项目经理的放行凭证。
 * 不变量 3：testing 收尾必须有 pio（空 pio 一律拒绝）。
 * @param {object} task
 * @param {{pio:string, by?:string, message?:string, now?:number, stage?:string}} opts
 */
export function ahead(task, { pio = '', by = '', message = '', now = Date.now(), stage = '' } = {}) {
  const t = normalize(task);
  if (t.lifecycle === 'cancelled' || t.lifecycle === 'closed') return fail('lifecycle_locked', '任务已取消/收口，不能放行');
  const key = String(pio || '').trim();
  if (!key) return fail('needs_pio', 'ahead 必须带 pio（项目经理放行凭证），空凭证一律拒绝');

  const target = STAGES.includes(stage) ? stage : (STAGES.find((s) => t.status[s] === 'running') || '');
  if (!target) return fail('nothing_to_ahead', '没有正在进行的阶段可放行');

  // ④ V1.6：前一阶段没完成，后一阶段不能被放行为 completed
  const targetIdx = STAGES.indexOf(target);
  for (let i = 0; i < targetIdx; i += 1) {
    if (t.status[STAGES[i]] !== 'completed') {
      return fail('stage_blocked', `${STAGES[i]} 尚未 completed，不能放行 ${target}`);
    }
  }

  t.status[target] = 'completed';
  t.approvals.push({ at: now, by, pio: key, message: String(message).slice(0, 200), stage: target });
  const r = openRound(t, by, now, 'ahead');
  if (message) r.deliveries.push({ at: now, by, message: String(message).slice(0, 200) });
  if (target === 'testing') archiveCurrent(t);
  t.updatedAt = now;
  return { ok: true, task: t, stage: target, round: t.round, events: [{ kind: 'ahead', stage: target, live: true }] };
}

/**
 * back —— 阶段回退（原 jumpback 改名保留）。
 * 不变量 4：round += 1，旧轮 archived，新轮 open。
 * @param {object} task
 * @param {{pio?:string, by?:string, message?:string, to?:string, now?:number, usage?:object}} opts
 */
export function back(task, { pio = '', by = '', message = '', to = '', now = Date.now(), usage = null } = {}) {
  const t = normalize(task);
  if (t.lifecycle === 'cancelled' || t.lifecycle === 'closed') return fail('lifecycle_locked', '任务已取消/收口，不能回退');

  // ③ 审计链不能断：PIO 与 message 都是回退的必填项（口述：back {PIO, message} × 1–3）
  if (!String(pio || '').trim()) return fail('needs_pio', 'back 必须带 pio（回退凭证）');
  if (!String(message || '').trim()) return fail('needs_message', 'back 必须带 message（回退原因/说明）');

  const target = STAGES.includes(to) ? to : currentStage(t);
  if (!target) return fail('nothing_to_revert', '没有可回退的阶段');

  const idx = STAGES.indexOf(target);
  for (let i = 0; i < STAGES.length; i += 1) {
    if (i < idx) continue;
    t.status[STAGES[i]] = i === idx ? 'running' : 'not_started';
  }

  archiveCurrent(t);
  t.round += 1;                      // 不变量 4
  const r = { n: t.round, startAt: now, startedBy: by, pio: String(pio || ''), reason: `back: ${ZH[target] || target} 回退`, deliveries: [], status: 'open' };
  if (message) r.deliveries.push({ at: now, by, message: String(message).slice(0, 200) });
  if (usage) r.usage = { ...usage };
  t.rounds.push(r);
  t.updatedAt = now;
  // 2026-12-05 用户定：回退 exploring 要唤醒 PM（最上游，等于目标要重议）；
  // 回退 coding / testing 只记审计，不打扰 PM。round.js 只产出 notify 字段，不投递。
  const notify = target === 'exploring' ? 'pm' : null;
  return { ok: true, task: t, stage: target, round: t.round, notify, events: [{ kind: 'back', stage: target, round: t.round, notify }] };
}

/** 本轮计量合计（used = Σ rounds.usage） */
export function sumUsage(task) {
  const t = normalize(task);
  const out = { token: 0, money: 0, time: 0 };
  for (const r of t.rounds) {
    if (!r || !r.usage) continue;
    out.token += Number(r.usage.token) || 0;
    out.money += Number(r.usage.money) || 0;
    out.time += Number(r.usage.time) || 0;
  }
  return out;
}

/** 人读的一行状态 */
export function statusLine(task) {
  const t = normalize(task);
  const parts = STAGES.map((s) => `${ZH[s]}=${t.status[s]}`);
  return `${t.name || t.id || '(未命名)'} r${t.round}｜${parts.join(' ')}｜${t.lifecycle || 'active'}`;
}




