/**
 * 管理员名单（pm/state.json 的 admins 段）——只读写，不判权限。
 * ===========================================================================
 * 为什么放在本插件：设置页要给「任命管理员」一个界面，而名单本身仍是
 * dsh-admin-gate 的真相源（%DSH_HOME%/pm/state.json）。本模块只做两件事：
 *   1. 安全地读写那一小段（原子写 + 写前备份，坏文件不覆盖）；
 *   2. 校验形状（sessionId 合法、去重、至少留一个管理员）。
 * 权限判定（谁有权改）仍由调用方/上层负责，这里只提供 isAdmin 做查询。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** sessionId 的形状：session- 开头，后接待 uuid 或至少 8 位十六进制。 */
const SESSION_ID_RE = /^session-[0-9a-z][0-9a-z-]{7,}$/i;

/** 「删到 0 个」时的拒绝文案（接口与界面共用同一句，避免两边说法不一致）。 */
export const ZERO_ADMIN_MESSAGE = '至少保留 1 个管理员：不能把名单删空';

/**
 * 名单文件的默认位置。
 * @param {string} dshHome DSH 主目录
 */
export function adminsFile(dshHome) {
  return path.join(dshHome, 'pm', 'state.json');
}

/** 是否是合法的 sessionId。 */
export function isValidSessionId(value) {
  return typeof value === 'string' && SESSION_ID_RE.test(value.trim());
}

/**
 * 读整个 state.json；文件不存在返回空骨架（**不创建文件**）。
 * 解析失败也返回空骨架，但带上 `corrupt:true`，让调用方知道不该覆写。
 */
export function readState(dshHome) {
  const file = adminsFile(dshHome);
  if (!fs.existsSync(file)) return { state: { admins: [] }, file, exists: false, corrupt: false };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const state = parsed && typeof parsed === 'object' ? parsed : {};
    if (!Array.isArray(state.admins)) state.admins = [];
    return { state, file, exists: true, corrupt: false };
  } catch {
    return { state: { admins: [] }, file, exists: true, corrupt: true };
  }
}

/**
 * 把原始 admins 数组归一成 [{sessionId, title}]。
 * 挡掉非法 id 与重复 id（后者保留第一次出现的标题）。
 */
export function normalizeAdmins(raw) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const obj = typeof item === 'string' ? { sessionId: item } : (item && typeof item === 'object' ? item : null);
    if (!obj) continue;
    const sessionId = String(obj.sessionId ?? '').trim();
    if (!isValidSessionId(sessionId)) continue;
    if (seen.has(sessionId)) continue;
    seen.add(sessionId);
    out.push({ sessionId, title: String(obj.title ?? '').trim().slice(0, 60) });
  }
  return out;
}

/**
 * 校验一次「设置名单」的请求。
 * @returns {{ok:true, value:Array}|{ok:false, error:string}}
 */
export function validateAdmins(raw) {
  if (!Array.isArray(raw)) return { ok: false, error: 'admins 必须是数组' };
  const value = normalizeAdmins(raw);
  if (value.length !== raw.length) {
    // 数量对不上说明有非法项或重复项被丢掉——这是必须报错的，不能悄悄吞。
    if (raw.some((x) => !isValidSessionId(String((x && x.sessionId) ?? x ?? '').trim()))) {
      return { ok: false, error: '管理员里有非法的 sessionId（应形如 session-xxxxxxxx-…）' };
    }
    return { ok: false, error: '管理员重复：同一个 sessionId 只能出现一次' };
  }
  if (value.length === 0) return { ok: false, error: ZERO_ADMIN_MESSAGE };
  return { ok: true, value };
}

/**
 * 原子写名单：先备份原文件，再 tmp → rename。
 * 坏文件（corrupt）时拒绝覆写，避免把用户其它字段一并冲掉。
 *
 * @param {string} dshHome DSH 主目录
 * @param {Array} admins 已通过 validateAdmins 的数组
 * @param {number} now 用于备份后缀的时间戳
 */
export function writeAdmins(dshHome, admins, now = Date.now()) {
  const file = adminsFile(dshHome);
  const current = readState(dshHome);
  if (current.corrupt) {
    return { ok: false, error: 'pm/state.json 解析失败，拒绝覆写（请先人工修好）' };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup = null;
  if (fs.existsSync(file)) {
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    backup = `${file}.bak-admins-${stamp}`;
    fs.copyFileSync(file, backup);
  }
  const next = { ...current.state, admins };
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (error) {
    try { if (fs.existsSync(backup)) fs.copyFileSync(backup, file); } catch { /* 尽力回滚 */ }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* 尽力清理 */ }
    return { ok: false, error: String((error && error.message) || error) };
  }
  return { ok: true, admins, backup };
}

/** 某个会话是不是管理员。 */
export function isAdmin(dshHome, sessionId) {
  const id = String(sessionId ?? '').trim();
  if (!id) return false;
  return readState(dshHome).state.admins.some((a) => String((a && a.sessionId) ?? '') === id);
}
