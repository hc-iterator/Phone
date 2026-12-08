/**
 * dsh-token-meter · 计量核心（不依赖 ctx，便于自测）
 * ================================================================
 * 价格单位：元 / 百万 token。usage 假设 inputTokens 已含 cacheReadTokens：
 *   成本 = (in - cacheRead)*price.in + cacheRead*price.cacheRead + out*price.out
 * 没有价格表 ⇒ 成本记 null（不是 0），报告里标"未配价"。
 */

import fs from 'node:fs';
import path from 'node:path';
import { multiplierAt } from './peak.js';

export const UNIT = 1_000_000;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** 规整价格表：缺省 cacheRead 用 in。 */
export function normalizePrices(raw) {
  const out = {};
  for (const [model, p] of Object.entries(raw || {})) {
    if (!p || typeof p !== 'object') continue;
    out[String(model)] = {
      in: num(p.in),
      out: num(p.out),
      cacheRead: p.cacheRead === undefined ? num(p.in) : num(p.cacheRead),
    };
  }
  return out;
}

/** 一次调用的成本（元）；无价格返回 null。
 * 两种上报口径都兼容：
 *   A) inputTokens 已含 cacheReadTokens（常见）→ 缓存部分按 cacheRead 价；
 *   B) cacheReadTokens 单独上报（实测出现过 cache 远大于 input）→ 相加计价。
 *
 * 峰谷：`atMs` 给了就按那一刻判峰时，三档（入/出/缓存）**同乘 2**；
 *       `atMs` 为 null 时按空闲价算（向后兼容老调用）。
 *       ⚠️ `price` 必须视为**空闲价**：如果调用方给的价已经含峰时倍率，
 *       就不要再传 atMs，否则会乘两次。
 *
 * @param {object} usage 用量
 * @param {{in:number,out:number,cacheRead:number}} price 空闲价（元/百万 token）
 * @param {number|null} atMs 调用发生的时刻（毫秒）；null = 不判峰谷
 * @param {{holidays?:Set<string>}|null} holidayTable 节假日表（可省）
 */
export function costOf(usage, price, atMs = null, holidayTable = null) {
  if (!usage) return null;
  if (!price) return null;
  const k = atMs === null ? 1 : multiplierAt(atMs, holidayTable);
  const inTok = num(usage.inputTokens);
  const outTok = num(usage.outputTokens);
  const cache = num(usage.cacheReadTokens);
  const base = cache > inTok
    ? (inTok * price.in + cache * price.cacheRead + outTok * price.out) / UNIT
    : ((inTok - cache) * price.in + cache * price.cacheRead + outTok * price.out) / UNIT;
  return base * k;
}

export function hasUsage(usage) {
  if (!usage || typeof usage !== 'object') return false;
  return num(usage.inputTokens) > 0 || num(usage.outputTokens) > 0;
}

export function dayFile(logDir, date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const name = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.jsonl`;
  return path.join(logDir, name);
}

/** 追加一条记录。 */
export function record(logDir, entry) {
  fs.mkdirSync(logDir, { recursive: true });
  const file = dayFile(logDir, entry.at ? new Date(entry.at) : new Date());
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
  return file;
}

/** 读最近 days 天的记录。 */
export function readDays(logDir, days = 7, now = new Date()) {
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(now.getTime() - i * 86_400_000);
    const file = dayFile(logDir, d);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* 坏行跳过 */ }
    }
  }
  return out;
}

/** 汇总：按模型、按天、总计。 */
export function aggregate(entries) {
  const byModel = {};
  const byDay = {};
  const total = { calls: 0, prompt: 0, completion: 0, cached: 0, cost: 0, unpriced: 0, missingUsage: 0 };

  for (const e of entries) {
    const model = e.model || '?';
    const day = String(e.at || '').slice(0, 10) || '?';
    const cost = Number.isFinite(e.cost) ? e.cost : null;

    const m = (byModel[model] = byModel[model] || { calls: 0, prompt: 0, completion: 0, cached: 0, cost: 0, unpriced: 0, missingUsage: 0 });
    const d = (byDay[day] = byDay[day] || { calls: 0, prompt: 0, completion: 0, cached: 0, cost: 0 });

    for (const t of [m, d, total]) {
      t.calls += 1;
      t.prompt += num(e.promptTokens);
      t.completion += num(e.completionTokens);
      t.cached += num(e.cachedTokens);
      if (cost !== null) t.cost += cost;
    }
    if (cost === null) { m.unpriced += 1; total.unpriced += 1; }
    if (e.usageMissing) { m.missingUsage += 1; total.missingUsage += 1; }
  }

  return { byModel, byDay, total };
}

/** 校准探针文本：ASCII 1KB / 中文 1KB / 混合 5KB。 */
export function probeTexts() {
  const pad = (unit, size) => { let s = ''; while (s.length < size) s += unit; return s.slice(0, size); };
  const ascii = pad('The quick brown fox jumps over the lazy dog. ', 1024);
  const zh = pad('这是一段用于校准的中文测试文本，用来观察中转站是否如实上报 token 用量。', 1024);
  const mixed = pad('Mix 混合 text 文本 0123456789 ', 5120);
  return [
    { name: 'ascii-1k', text: ascii },
    { name: 'zh-1k', text: zh },
    { name: 'mixed-5k', text: mixed },
  ];
}

/** 波动判定：同一探针三次的完成 token 极差 / 均值 超过阈值即"疑似注水/不稳定"。 */
export function judgeProbe(samples, { ratioThreshold = 0.15 } = {}) {
  const outs = samples.map((s) => num(s.completionTokens));
  const ins = samples.map((s) => num(s.promptTokens));
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const span = (a) => (a.length ? Math.max(...a) - Math.min(...a) : 0);
  const outAvg = avg(outs);
  const inAvg = avg(ins);
  const outRatio = outAvg > 0 ? span(outs) / outAvg : 0;
  const inRatio = inAvg > 0 ? span(ins) / inAvg : 0;
  const suspicious = outRatio > ratioThreshold || inRatio > ratioThreshold || ins.some((v) => v === 0);
  return {
    samples: samples.length,
    promptAvg: Math.round(inAvg),
    completionAvg: Math.round(outAvg),
    promptSpan: span(ins),
    completionSpan: span(outs),
    ratio: Number(Math.max(inRatio, outRatio).toFixed(4)),
    suspicious,
    reason: suspicious ? '三次用量波动超过阈值或出现 0 用量' : '波动正常',
  };
}

export const ESTIMATE = {
  /** 粗估：英文约 4 字符/token，中文约 1.5 字/token。仅用于校准对照。 */
  charsToTokens(text) {
    const s = String(text || '');
    const zh = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
    const rest = s.length - zh;
    return Math.round(zh / 1.5 + rest / 4);
  },
};
