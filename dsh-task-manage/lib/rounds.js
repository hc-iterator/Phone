/**
 * dsh-task-manage · lib/rounds.js
 * ============================================================================
 * 第五章「task_round」：以 **commitname** 为单位的轮次 + 分域 pio。
 *
 * 手稿口径：
 *   pio ahead：分域——PM 只推 exploring、Worker 只推 coding、Tester 只推 testing；
 *              PM 例外，可打断任意域。
 *   pio back ：三态三选一；任何人可退自己域与**向前域**（Worker 可退 coding 与 exploring）；
 *              PM 例外，任意域。
 *   round new commitname / round back / round find name/正则/time / round★ delete commitname
 *   pio state：读三态。
 *
 * 关键约束：ahead 只决定"谁有资格推哪一格"，**不改变**"completed 只能由 ahead 写入"这条；
 * 分域不是放宽权限，而是把"资格"按域切开。
 *
 * 存储：%DSH_HOME%\dsh-task-manage\rounds.json（原子写）。
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const STAGES = ['exploring', 'coding', 'testing'];
export const PHASES = ['not_started', 'running', 'completed'];

/** 角色 → 该角色"自己的域" */
export const DOMAIN_OF = { pm: 'exploring', manager: 'exploring', worker: 'coding', tester: 'testing' };

export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
export function registryPath(home = dshHome()) {
  return path.join(home, 'dsh-task-manage', 'rounds.json');
}

export function loadRegistry(home = dshHome()) {
  try {
    const j = JSON.parse(fs.readFileSync(registryPath(home), 'utf8'));
    if (j && j.version === 1 && j.rounds && typeof j.rounds === 'object') return j;
  } catch { /* 不存在/坏 ⇒ 空库 */ }
  return { version: 1, rounds: {} };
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

/** 角色规范化：manager/approver 都算 pm */
export function roleOf(role) {
  const r = String(role || '').toLowerCase();
  if (r === 'manager' || r === 'pm' || r === 'approver') return 'pm';
  if (r === 'worker' || r === 'tester') return r;
  return 'other';
}

/**
 * ahead 资格：返回 {ok:true} 或 {ok:false, code}
 * PM 可推任意域；worker 只能推 coding；tester 只能推 testing。
 */
export function canAhead(role, stage) {
  const r = roleOf(role);
  if (!STAGES.includes(stage)) return { ok: false, code: 'bad_stage', error: `stage 只能是 ${STAGES.join('/')}` };
  if (r === 'pm') return { ok: true };
  if (r === 'worker') return stage === 'coding' ? { ok: true } : { ok: false, code: 'domain_forbidden', error: 'Worker 只能推 coding 域（exploring 归 PM、testing 归 Tester）' };
  if (r === 'tester') return stage === 'testing' ? { ok: true } : { ok: false, code: 'domain_forbidden', error: 'Tester 只能推 testing 域' };
  return { ok: false, code: 'role_forbidden', error: '不是 Worker / Tester / PM，不能推任何域' };
}

/**
 * back 资格：任何人可退「自己域 + 向前域」（向前 = 更早的阶段）；PM 任意。
 * worker: coding + exploring；tester: testing + coding + exploring。
 */
export function canBack(role, stage) {
  const r = roleOf(role);
  if (!STAGES.includes(stage)) return { ok: false, code: 'bad_stage', error: `stage 只能是 ${STAGES.join('/')}` };
  if (r === 'pm') return { ok: true };
  const domain = DOMAIN_OF[r];
  if (!domain) return { ok: false, code: 'role_forbidden', error: '不是 Worker / Tester / PM，不能回退' };
  const idx = STAGES.indexOf(stage);
  const ownIdx = STAGES.indexOf(domain);
  if (idx <= ownIdx) return { ok: true };   // 自己域 + 更早的阶段（向前域）
  return { ok: false, code: 'domain_forbidden', error: `${r} 只能回退 ${STAGES.slice(0, ownIdx + 1).join('/')}，不能退 ${stage}` };
}

/** 定位：commitname 精确，或 name 匹配 */
export function locate(reg, { commitname, name } = {}) {
  if (commitname && reg.rounds[String(commitname)]) return { commitname: String(commitname), rec: reg.rounds[String(commitname)] };
  if (name) {
    const hit = Object.entries(reg.rounds).find(([, r]) => r && r.name === String(name));
    if (hit) return { commitname: hit[0], rec: hit[1] };
  }
  return null;
}

/** round new：以 commitname 为单位新建一轮 */
export function createRound({ home = dshHome(), commitname, name, now = Date.now(), by = '' } = {}) {
  const cn = String(commitname || '').trim();
  if (!cn) return { ok: false, code: 'bad_commitname', error: 'commitname 不能为空' };
  const reg = loadRegistry(home);
  if (reg.rounds[cn]) return { ok: false, code: 'commitname_taken', error: `这一轮已存在：${cn}` };
  reg.rounds[cn] = {
    commitname: cn, name: String(name || cn),
    stages: { exploring: 'not_started', coding: 'not_started', testing: 'not_started' },
    createdAt: now, updatedAt: now, by: String(by || ''),
    history: [{ at: now, kind: 'new', by: String(by || '') }],
  };
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, commitname: cn, name: reg.rounds[cn].name };
}

/** pio ahead：把某域推到 completed（分域资格见 canAhead） */
export function ahead({ home = dshHome(), commitname, name, stage, role = 'pm', by = '', now = Date.now() } = {}) {
  const gate = canAhead(role, stage);
  if (!gate.ok) return gate;
  const reg = loadRegistry(home);
  const hit = locate(reg, { commitname, name });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这一轮（commitname 不匹配）' };

  const r = hit.rec;
  // 前置：更早的阶段必须已 completed（守 V1.6：不能跳过）
  const idx = STAGES.indexOf(stage);
  for (let i = 0; i < idx; i += 1) {
    if (r.stages[STAGES[i]] !== 'completed') {
      return { ok: false, code: 'stage_blocked', error: `${STAGES[i]} 尚未 completed，不能推 ${stage}` };
    }
  }
  r.stages[stage] = 'completed';
  const nextStage = STAGES[idx + 1];
  if (nextStage && r.stages[nextStage] === 'not_started') r.stages[nextStage] = 'running';
  r.updatedAt = now;
  r.history.push({ at: now, kind: 'ahead', stage, role: roleOf(role), by: String(by || '') });
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, commitname: hit.commitname, stage, stages: { ...r.stages }, next: nextStage || null };
}

/** pio back：把某域退回 running，其后域回到 not_started */
export function back({ home = dshHome(), commitname, name, stage, role = 'pm', by = '', message = '', now = Date.now() } = {}) {
  const gate = canBack(role, stage);
  if (!gate.ok) return gate;
  const reg = loadRegistry(home);
  const hit = locate(reg, { commitname, name });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这一轮（commitname 不匹配）' };

  const r = hit.rec;
  const idx = STAGES.indexOf(stage);
  for (let i = 0; i < STAGES.length; i += 1) {
    if (i < idx) continue;
    r.stages[STAGES[i]] = i === idx ? 'running' : 'not_started';
  }
  r.updatedAt = now;
  r.history.push({ at: now, kind: 'back', stage, role: roleOf(role), by: String(by || ''), message: String(message || '').slice(0, 200) });
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, commitname: hit.commitname, stage, stages: { ...r.stages } };
}

/** round back：整轮回退到指定 commitname（默认回上一轮） */
export function rollback({ home = dshHome(), commitname, name, to, by = '', now = Date.now() } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { commitname, name });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这一轮（commitname 不匹配）' };
  if (!to) return { ok: false, code: 'bad_target', error: 'round back 需要 to（要回退到的 commitname）' };
  const target = reg.rounds[String(to)];
  if (!target) return { ok: false, code: 'not_found', error: `目标轮不存在：${to}` };
  hit.rec.stages = { ...target.stages };
  hit.rec.updatedAt = now;
  hit.rec.history.push({ at: now, kind: 'rollback', to: String(to), by: String(by || '') });
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, commitname: hit.commitname, restoredFrom: String(to), stages: { ...hit.rec.stages } };
}

/** round find：commitname / name / 正则 / time */
export function find({ home = dshHome(), commitname, name, nameRe, time, limit = 50 } = {}) {
  const reg = loadRegistry(home);
  let re = null;
  if (nameRe) { try { re = new RegExp(String(nameRe)); } catch { return { ok: false, code: 'bad_regex', error: `正则非法：${nameRe}` }; } }
  const minTime = time === undefined || time === null ? null : Number(time);
  const rows = Object.entries(reg.rounds).filter(([cn, r]) => {
    if (!r) return false;
    if (commitname && cn !== String(commitname)) return false;
    if (name && r.name !== String(name)) return false;
    if (re && !re.test(String(r.name))) return false;
    if (minTime !== null && !(Number(r.createdAt || 0) >= minTime)) return false;
    return true;
  }).sort((a, b) => Number(b[1].createdAt || 0) - Number(a[1].createdAt || 0));
  const page = rows.slice(0, Math.max(1, Math.min(Number(limit) || 50, 500)));
  return { ok: true, total: rows.length, items: page.map(([cn, r]) => ({ commitname: cn, name: r.name, stages: { ...r.stages }, createdAt: r.createdAt })) };
}

/** round delete（仅 PM） */
export function remove({ home = dshHome(), commitname, name, role = 'pm', now = Date.now() } = {}) {
  if (roleOf(role) !== 'pm') return { ok: false, code: 'role_forbidden', error: 'round delete 只有项目经理能做' };
  const reg = loadRegistry(home);
  const hit = locate(reg, { commitname, name });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这一轮（commitname 不匹配）' };
  delete reg.rounds[hit.commitname];
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, commitname: hit.commitname, name: hit.rec.name, deletedAt: now };
}

/** pio state：读三态 */
export function state({ home = dshHome(), commitname, name } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { commitname, name });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这一轮（commitname 不匹配）' };
  return {
    ok: true, commitname: hit.commitname, name: hit.rec.name,
    stages: { ...hit.rec.stages },
    done: STAGES.every((s) => hit.rec.stages[s] === 'completed'),
    historyRows: (hit.rec.history || []).length,
  };
}
