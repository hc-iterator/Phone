/**
 * 峰谷时段判定（官方口径，2026-12-06 用户确认）
 * ===========================================================================
 * 峰时 = 北京时间 **周一至周五**（法定节假日除外）的
 *        09:00–12:00 与 14:00–18:00。
 * 其余时段（含周末与法定节假日全天）为空闲价。
 *
 * **关键细则（用户明确）**：周末一律空闲，**即使调休上班也不算峰时**。
 * 所以"是不是工作日"这一问只影响峰时，不影响日期本身是否上班——
 * 调休上班日按空闲算，这是刻意的，别"修正"它。
 *
 * 边界：窗口左闭右开。12:00 整已属午休（空闲），18:00 整已属空闲；
 *       09:00 整与 14:00 整算峰时。
 */

/** 峰时窗口，单位：小时（左闭右开）。 */
export const PEAK_WINDOWS = [
  [9, 12],
  [14, 18],
];

/** 峰时倍率（三档同乘）。 */
export const PEAK_MULTIPLIER = 2;

/** 是不是周一至周五（0=周日，1=周一 … 6=周六）。 */
export function isWeekday(date) {
  const d = date instanceof Date ? date : new Date(date);
  const day = d.getDay();
  return day >= 1 && day <= 5;
}

/**
 * 是不是峰时。
 *
 * @param {Date|number|string} date 要判定的时刻
 * @param {{holidays?:Set<string>, workdays?:Set<string>}|null} table 节假日表（可省）
 * @returns {boolean}
 */
export function isPeak(date, table = null) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  // 周末一律空闲（调休上班也不改这一条）
  if (!isWeekday(d)) return false;
  // 法定节假日全天空闲
  if (table && table.holidays && typeof table.holidays.has === 'function') {
    const key = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (table.holidays.has(key)) return false;
  }
  const hour = d.getHours() + d.getMinutes() / 60;
  return PEAK_WINDOWS.some(([from, to]) => hour >= from && hour < to);
}

/**
 * 该时刻的价格倍率。
 * @returns {number} 峰时 2，空闲 1
 */
export function multiplierAt(date, table = null) {
  return isPeak(date, table) ? PEAK_MULTIPLIER : 1;
}

/** 给人读的时段名，便于报告里写清楚"这笔是按峰时算的"。 */
export function periodName(date, table = null) {
  return isPeak(date, table) ? '峰时' : '空闲';
}
