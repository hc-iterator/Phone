/**
 * 法定节假日表（用于峰谷价判定）
 * ===========================================================================
 * 数据源：https://timor.tech/api/holiday/year/<年>
 * 形状：{ code: 0, holiday: { "01-01": { holiday: true, name: "元旦" }, "02-04": { holiday: false, after: true } } }
 *   · holiday:true  → 法定假日（放假）
 *   · holiday:false → 调休上班日（周末但要上班）
 *
 * 三条硬约定：
 *   1. **缓存 24 小时**（落 %DSH_HOME%/token-meter/holiday-<年>.json）；
 *   2. **失败不抛错**：断网、超时、JSON 坏掉，一律返回"没有表"，由调用方回落
 *      "周一至周五算工作日"。计量插件不能因为查不到节假日就把调用链弄断；
 *   3. 只有"拿到并解析成功"才写缓存，失败不写（否则一次断网会让错误表缓存一天）。
 */

export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const SOURCE = 'https://timor.tech/api/holiday/year/';

import fs from 'node:fs';
import path from 'node:path';

/** 把 Date 归一成 'MM-DD'（节假日表的键）。 */
export function monthDay(date) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 把接口返回的 holiday 段解析成 { holidays:Set, workdays:Set }。
 * 只认 `holiday` 布尔值，其它字段一律忽略（接口改字段时我们退化成空表，不猜）。
 */
export function parseHolidayPayload(payload) {
  const holidays = new Set();
  const workdays = new Set();
  const table = payload && typeof payload === 'object' ? payload.holiday : null;
  if (!table || typeof table !== 'object') return { holidays, workdays };
  for (const [key, value] of Object.entries(table)) {
    if (!/^\d{2}-\d{2}$/.test(key)) continue;
    if (!value || typeof value !== 'object') continue;
    if (value.holiday === true) holidays.add(key);
    else if (value.holiday === false) workdays.add(key);
  }
  return { holidays, workdays };
}

/** 年份缓存文件的路径。 */
export function cacheFile(home, year) {
  return `${home}/token-meter/holiday-${year}.json`;
}

function readCache(home, year, now, ttlMs) {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(home, year), 'utf8'));
    if (!raw || typeof raw.fetchedAt !== 'number') return null;
    if (now - raw.fetchedAt > ttlMs) return null;
    return { ...parseHolidayPayload(raw.payload), fetchedAt: raw.fetchedAt, fromCache: true, ok: true };
  } catch {
    return null;
  }
}

function writeCache(home, year, payload, now) {
  try {
    const file = cacheFile(home, year);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ fetchedAt: now, payload }, null, 2), 'utf8');
  } catch { /* 缓存写失败不影响本次使用 */ }
}

/**
 * 取某一年的节假日表。**永不抛错**。
 *
 * @param {number} year 年份
 * @param {{home?:string, now?:number, ttlMs?:number, fetchImpl?:Function, timeoutMs?:number}} opts
 * @returns {Promise<{ok:boolean, holidays:Set, workdays:Set, fromCache:boolean, error?:string}>}
 */
export async function loadYear(year, opts = {}) {
  const now = opts.now ?? Date.now();
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const home = opts.home ?? process.env.DSH_HOME ?? '';
  const empty = { ok: false, holidays: new Set(), workdays: new Set(), fromCache: false };

  if (home) {
    const cached = readCache(home, year, now, ttlMs);
    if (cached) return cached;
  }

  const fetchImpl = opts.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return { ...empty, error: 'no-fetch' };

  try {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 5000) : null;
    let res;
    try {
      res = await fetchImpl(`${SOURCE}${year}`, ctrl ? { signal: ctrl.signal } : undefined);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res || res.ok === false) return { ...empty, error: `http-${res && res.status}` };
    const payload = typeof res.json === 'function' ? await res.json() : JSON.parse(String(res.body ?? '{}'));
    if (!payload || typeof payload !== 'object') return { ...empty, error: 'bad-json' };
    const parsed = parseHolidayPayload(payload);
    if (home) writeCache(home, year, payload, now);
    return { ...parsed, ok: true, fromCache: false };
  } catch (error) {
    // 断网 / 超时 / 域名解析失败：全部收敛成"没有表"，交给调用方回落。
    return { ...empty, error: String((error && error.message) || error) };
  }
}

/** 同步判定：这张表里某天是不是法定假日 / 调休上班日。没有表时两者都 false。 */
export function dayKind(table, date) {
  if (!table) return { isHoliday: false, isMakeupWorkday: false };
  const key = monthDay(date);
  return {
    isHoliday: Boolean(table.holidays && table.holidays.has(key)),
    isMakeupWorkday: Boolean(table.workdays && table.workdays.has(key)),
  };
}
