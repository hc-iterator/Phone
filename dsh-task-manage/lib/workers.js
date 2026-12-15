/**
 * dsh-task-manage · lib/workers.js
 * ============================================================================
 * 第四章「task_worker」：工人实体。一名三 id（repoid / taskid / workspaceid）。
 *
 * 手稿口径：
 *   create name/repoid/taskid/workspaceid → workerid
 *   find☆  name/repoid/taskid/workspaceid/正则/time → 一名三 id；list 只返名称
 *   stop☆ / stopall☆ ：吊销读写（**不真杀进程**）
 *   run☆  / runall☆ ：发放读写
 *   cost state☆ / cost limit：Time 分钟、Money 0.01 元、Token 十万计（15 = 150 万）
 *   finish：之后 Worker 失 read/write，其卡禁改；Tester 同理
 *
 * 存储：%DSH_HOME%\dsh-task-manage\workers.json（原子写）。
 * id：沿用 4 位十六进制（与卡、仓库、工作区三章同一套规则）。
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const WORKER_ID_RE = /^[0-9a-f]{4}$/;

/** Token 计价单位：十万（15 = 1,500,000） */
export const TOKEN_UNIT = 100_000;
/** Money 计价单位：0.01 元 */
export const MONEY_UNIT = 0.01;

export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
export function registryPath(home = dshHome()) {
  return path.join(home, 'dsh-task-manage', 'workers.json');
}

export function loadRegistry(home = dshHome()) {
  try {
    const j = JSON.parse(fs.readFileSync(registryPath(home), 'utf8'));
    if (j && j.version === 1 && j.items && typeof j.items === 'object') return j;
  } catch { /* 不存在/坏文件 ⇒ 空库 */ }
  return { version: 1, items: {} };
}

export function saveRegistry(home, reg) {
  try {
    fs.mkdirSync(path.dirname(registryPath(home)), { recursive: true });
    const tmp = registryPath(home) + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 2), 'utf8');
    fs.renameSync(tmp, registryPath(home));
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

export function nextId(items) {
  for (let i = 0; i < 0x10000; i += 1) {
    const id = i.toString(16).padStart(4, '0');
    if (!items[id]) return id;
  }
  return null;
}

export function locate(reg, { name, workerid } = {}) {
  if (workerid && reg.items[String(workerid)]) return { id: String(workerid), rec: reg.items[String(workerid)] };
  if (name) {
    const hit = Object.entries(reg.items).find(([, r]) => r && r.name === String(name));
    if (hit) return { id: hit[0], rec: hit[1] };
  }
  return null;
}

/** 对外视图：一名三 id */
export function view(id, r) {
  return {
    workerid: id, name: r.name,
    repoid: r.repoid || null, taskid: r.taskid || null, workspaceid: r.workspaceid || null,
    sessionid: r.sessionid || null, paused: r.paused === true,
    state: r.state, permissions: { ...r.permissions }, cost: { ...r.cost }, cardLocked: r.cardLocked === true,
  };
}

// ── 宿主能力（真暂停/恢复用）──────────────────────────────────────────────
// stop 的主效果是「让这个 worker 会话停下来」：先 cancel 掉正在跑的回合，
// 再把 paused=true 写进注册表，供所有唤醒路径（keepalive / task_worker.run 前）检查。
// run 的主效果是「允许它再出下一轮」：清 paused。权限位保留但只是辅助。
let HOST = null;
export function attachHost(ctx) { HOST = ctx || null; }
export function hostOf() { return HOST; }

/** 该 worker 是否处于暂停（供唤醒路径查询；认 name 或 workerid） */
export function isPaused({ home = dshHome(), name, workerid } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, workerid });
  return Boolean(hit && hit.rec.paused === true);
}

/**
 * 真暂停：调 sessionController.cancel（不杀进程，只停当前回合），并落 paused 标记。
 * @returns {{cancelled:boolean, reason?:string}}
 */
export function pauseSession(sessionId, host = HOST) {
  const sid = String(sessionId || '');
  if (!sid) return { cancelled: false, reason: 'no_session' };
  try {
    const sc = host && typeof host.get === 'function' ? host.get('sessionController') : undefined;
    if (!sc || typeof sc.cancel !== 'function') return { cancelled: false, reason: 'no_sessionController' };
    sc.cancel({ sessionId: sid });
    return { cancelled: true };
  } catch (e) { return { cancelled: false, reason: String((e && e.message) || e) }; }
}

/** create */
export function create({ home = dshHome(), name, repoid, taskid, workspaceid, sessionid, now = Date.now() } = {}) {
  const nm = String(name || '').trim();
  if (!nm) return { ok: false, code: 'bad_name', error: 'name 不能为空' };
  const reg = loadRegistry(home);
  if (locate(reg, { name: nm })) return { ok: false, code: 'name_taken', error: `已有同名 Worker：${nm}` };
  const id = nextId(reg.items);
  if (!id) return { ok: false, code: 'id_exhausted', error: 'workerid 已用尽' };
  reg.items[id] = {
    id, name: nm,
    repoid: repoid ? String(repoid) : null,
    taskid: taskid ? String(taskid) : null,
    workspaceid: workspaceid ? String(workspaceid) : null,
    sessionid: sessionid ? String(sessionid) : null,
    paused: false,
    state: 'running',
    permissions: { read: true, write: true },
    cost: { time: 0, money: 0, token: 0, limits: { time: null, money: null, token: null } },
    cardLocked: false,
    createdAt: now, updatedAt: now, events: [{ at: now, kind: 'create' }],
  };
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: `写 workers.json 失败：${w.error}` };
  return { ok: true, workerid: id, name: nm };
}

/** find：可按 name/repoid/taskid/workspaceid/正则/time 过滤；list=true 只返名称 */
export function find({ home = dshHome(), name, repoid, taskid, workspaceid, nameRe, time, list = false } = {}) {
  const reg = loadRegistry(home);
  let re = null;
  if (nameRe) { try { re = new RegExp(String(nameRe)); } catch { return { ok: false, code: 'bad_regex', error: `正则非法：${nameRe}` }; } }
  const minTime = time === undefined || time === null ? null : Number(time);
  const rows = Object.entries(reg.items).filter(([, r]) => {
    if (!r) return false;
    if (name && r.name !== String(name)) return false;
    if (repoid && r.repoid !== String(repoid)) return false;
    if (taskid && r.taskid !== String(taskid)) return false;
    if (workspaceid && r.workspaceid !== String(workspaceid)) return false;
    if (re && !re.test(String(r.name))) return false;
    if (minTime !== null && !(Number(r.createdAt || 0) >= minTime)) return false;
    return true;
  }).sort((a, b) => Number(b[1].createdAt || 0) - Number(a[1].createdAt || 0));

  return {
    ok: true, total: rows.length,
    items: list ? rows.map(([, r]) => r.name) : rows.map(([id, r]) => view(id, r)),
  };
}

/** 批量：按条件挑人（不给条件就是全部） */
function targets(reg, filter = {}) {
  return Object.entries(reg.items).filter(([, r]) => {
    if (!r) return false;
    if (filter.name && r.name !== filter.name) return false;
    if (filter.repoid && r.repoid !== String(filter.repoid)) return false;
    if (filter.taskid && r.taskid !== String(filter.taskid)) return false;
    if (filter.workspaceid && r.workspaceid !== String(filter.workspaceid)) return false;
    return true;
  });
}

/** run：发放读写（可单个 name/workerid，也可 all） */
export async function run({ home = dshHome(), name, workerid, all = false, filter = {}, role = 'pm', by = '', now = Date.now() } = {}) {
  const reg = loadRegistry(home);
  const pairs = all ? targets(reg, filter) : (() => {
    const hit = locate(reg, { name, workerid });
    return hit ? [[hit.id, hit.rec]] : [];
  })();
  if (pairs.length === 0) return { ok: false, code: 'not_found', error: '找不到这个 Worker' };
  const revived = [];
  for (const [, r] of pairs) {
    if (r.state === 'finished') continue;      // finish 是永久收口，不复活
    if (r.state === 'killed') {
      // 2026-12-06 用户定：kill 之后 run 仍要能救回来。
      // 先试 resume 原会话；不行就新拉一个，**卡绑定与四个 id 一个都不动**。
      const rec = await reviveSession(r, HOST);
      r.sessionid = rec.sessionid || r.sessionid;
      r.reviveMode = rec.mode;
      r.revivedAt = now;
      revived.push({ workerid: r.id, sessionid: r.sessionid, mode: rec.mode });
      r.state = 'running';
    }
    r.paused = false;
    r.resumedAt = now;
    r.permissions = { ...r.permissions, read: true, write: true };
    r.state = 'running';
    r.updatedAt = now;
    r.events.push({ at: now, kind: 'run' });
  }
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, count: pairs.length, revived, items: pairs.map(([id, r]) => view(id, r)) };
}

/** stop：吊销读写（不杀进程） */
export function stop({ home = dshHome(), name, workerid, all = false, filter = {}, role = 'pm', by = '', now = Date.now() } = {}) {
  const reg = loadRegistry(home);
  const pairs = all ? targets(reg, filter) : (() => {
    const hit = locate(reg, { name, workerid });
    return hit ? [[hit.id, hit.rec]] : [];
  })();
  if (pairs.length === 0) return { ok: false, code: 'not_found', error: '找不到这个 Worker' };
  for (const [id, r] of pairs) {
    // 2026-12-06 口径更正：主效果 = **没收工作接口**（read/write 等）。
    // 进程不杀、会话不动；Tester 也能用这一手把乱写的 Worker 按住。
    r.paused = true;
    r.pausedAt = now;
    r.revoked = Object.keys(r.permissions || {}).length ? { ...r.permissions } : { read: true, write: true };
    r.permissions = { read: false, write: false };
    r.state = 'stopped';
    r.updatedAt = now;
    r.events.push({ at: now, kind: 'stop', by: String(by || ''), role: roleOfActor(role) });
  }
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, count: pairs.length, items: pairs.map(([id, r]) => view(id, r)) };
}

export const runall = (o = {}) => run({ ...o, all: true });
export const stopall = (o = {}) => stop({ ...o, all: true });

/**
 * cost：state 读当前花费与上限；limit 设上限。
 * 单位：time=分钟；money=0.01 元（传入 500 = 5.00 元）；token=十万（15 = 150 万）。
 */
export function cost({ home = dshHome(), name, workerid, mode = 'state', limit = null, now = Date.now() } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, workerid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个 Worker' };
  const r = hit.rec;

  if (mode === 'state') {
    return {
      ok: true, workerid: hit.id, name: r.name,
      used: { time: r.cost.time, money: r.cost.money, token: r.cost.token },
      limits: { ...r.cost.limits },
      human: {
        timeMin: r.cost.time,
        moneyYuan: Number((r.cost.money * MONEY_UNIT).toFixed(2)),
        tokenCount: r.cost.token * TOKEN_UNIT,
      },
    };
  }
  if (mode !== 'limit') return { ok: false, code: 'bad_mode', error: 'cost 的 mode 只能是 state / limit' };
  if (!limit || typeof limit !== 'object') return { ok: false, code: 'bad_limit', error: 'limit 需要 {time?, money?, token?}' };

  const next = { ...r.cost.limits };
  for (const k of ['time', 'money', 'token']) {
    if (limit[k] === undefined || limit[k] === null) continue;
    const v = Number(limit[k]);
    if (!Number.isFinite(v) || v < 0) return { ok: false, code: 'bad_limit', error: `${k} 必须是非负数` };
    next[k] = v;
  }
  r.cost.limits = next;
  r.updatedAt = now;
  r.events.push({ at: now, kind: 'cost-limit', limit: next });
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, workerid: hit.id, limits: next, human: { timeMin: next.time, moneyYuan: next.money === null ? null : Number((next.money * MONEY_UNIT).toFixed(2)), tokenCount: next.token === null ? null : next.token * TOKEN_UNIT } };
}

/** 角色规范化：manager/approver 都算 pm */
export function roleOfActor(role) {
  const r = String(role || '').toLowerCase();
  if (r === 'manager' || r === 'pm' || r === 'approver') return 'pm';
  if (r === 'worker' || r === 'tester') return r;
  return 'other';
}

/**
 * 复活一个被杀掉的 worker 会话：
 *   ① 先问宿主能不能 resume 原会话（resolveAgent）；
 *   ② 不行就 create 一个新的，返回新 sessionId —— 卡绑定/repoid/taskid/workspaceid 全部沿用。
 * 注意：本函数**不改注册表**，只返回 {sessionid, mode}，由调用方落盘。
 */
export async function reviveSession(rec, host = HOST) {
  const sid = String((rec && rec.sessionid) || '');
  try {
    const sc = host && typeof host.get === 'function' ? host.get('sessionController') : undefined;
    if (sc && typeof sc.resolveAgent === 'function' && sid) {
      const r = await Promise.resolve(sc.resolveAgent(sid));
      const failed = !r || r.error || r.ok === false;
      const agent = r && (r.agent || r.value || null);
      if (!failed && agent && agent.id) return { sessionid: sid, mode: 'resume' };
    }
    if (sc && typeof sc.create === 'function') {
      const created = await Promise.resolve(sc.create({ cwd: rec && rec.cwd ? rec.cwd : process.cwd() }));
      const newId = String((created && (created.sessionId || (created.session && created.session.id) || created.id)) || '');
      if (newId) return { sessionid: newId, mode: 'respawn' };
    }
  } catch { /* 往下走，报失败 */ }
  return { sessionid: sid, mode: 'failed' };
}

/**
 * kill：**真正终止该 worker 会话**（不可恢复）——仅 PM。
 * 手段：调宿主 sessionController.cancel 停掉当前回合（本机能做到的最强终止），
 * 并把状态钉成 killed；之后 run 不再生效（不可恢复）。
 */
export function kill({ home = dshHome(), name, workerid, role = 'pm', by = '', now = Date.now() } = {}) {
  if (roleOfActor(role) !== 'pm') return { ok: false, code: 'role_forbidden', error: 'kill 只有项目经理能做（Tester 请用 stop）' };
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, workerid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个 Worker' };
  const r = hit.rec;
  const res = pauseSession(r.sessionid, HOST);
  r.state = 'killed';
  r.killedAt = now;
  r.paused = true;
  r.permissions = { read: false, write: false };
  r.updatedAt = now;
  r.events.push({ at: now, kind: 'kill', cancelled: res.cancelled, reason: res.reason || null, by: String(by || '') });
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, workerid: hit.id, name: r.name, state: 'killed', terminated: res.cancelled, reason: res.reason || null };
}

/** delworker：彻底删除（唯一让 worker 真正消失的入口） */
export function remove({ home = dshHome(), name, workerid, role = 'pm' } = {}) {
  if (roleOfActor(role) !== 'pm') return { ok: false, code: 'role_forbidden', error: 'delworker 只有项目经理能做' };
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, workerid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个 Worker' };
  const snapshot = { ...hit.rec };
  delete reg.items[hit.id];
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, workerid: hit.id, name: snapshot.name, deleted: true };
}

/** finish：收口 —— 失 read/write、卡禁改（Tester 同理，这里按同一套处理） */
export function finish({ home = dshHome(), name, workerid, now = Date.now() } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, workerid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个 Worker' };
  const r = hit.rec;
  r.paused = true;
  r.state = 'finished';
  r.permissions = { read: false, write: false };
  r.cardLocked = true;
  r.finishedAt = now;
  r.updatedAt = now;
  r.events.push({ at: now, kind: 'finish' });
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, workerid: hit.id, name: r.name, permissions: r.permissions, cardLocked: true };
}
