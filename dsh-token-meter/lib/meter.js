/**
 * dsh-token-meter · 计量核心（不依赖 ctx，便于自测）
 * ================================================================
 * 价格单位：元 / 百万 token。usage 假设 inputTokens 已含 cacheReadTokens：
 *   成本 = (in - cacheRead)*price.in + cacheRead*price.cacheRead + out*price.out
 * 没有价格表 ⇒ 成本记 null（不是 0），报告里标"未配价"。
 */

import fs from 'node:fs';
import path from 'node:path';

export const UNIT = 1_000_000;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** 规整价格表：缺省 cacheRead 用 in。支持峰谷两档 {peak:{...}, offpeak:{...}}。 */
export function normalizePrices(raw) {
  const out = {};
  const norm = (p) => ({
    in: num(p.in),
    out: num(p.out),
    cacheRead: p.cacheRead === undefined ? num(p.in) : num(p.cacheRead),
  });
  for (const [model, p] of Object.entries(raw || {})) {
    if (!p || typeof p !== 'object') continue;
    if (p.peak || p.offpeak) {
      // 只给一档时另一档沿用这一档（宁可偏保守，也不凭空编数字）
      out[String(model)] = { peak: norm(p.peak || p.offpeak || {}), offpeak: norm(p.offpeak || p.peak || {}) };
    } else {
      out[String(model)] = norm(p);
    }
  }
  return out;
}

/**
 * 北京时间是否处于高峰时段。
 * 官方（2026-12 价目页）：周一至周五 09:00-12:00、14:00-18:00 为高峰，
 * 其余时段（含周末、法定节假日全天）为空闲。节假日表本插件没有，按高峰算。
 */
export function isPeak(now = new Date()) {
  const bj = new Date(now.getTime() + (8 * 60 + now.getTimezoneOffset()) * 60_000);
  const dow = bj.getDay();
  if (dow === 0 || dow === 6) return false;
  const h = bj.getHours();
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}

/** 取出此刻该用哪一档价格（无峰谷则原样返回）。 */
export function tierOf(price, now = new Date()) {
  if (!price) return null;
  if (price.peak || price.offpeak) return isPeak(now) ? price.peak : price.offpeak;
  return price;
}

/** 一次调用的成本（元）；无价格返回 null。
 * 两种上报口径都兼容：
 *   A) inputTokens 已含 cacheReadTokens（常见）→ 缓存部分按 cacheRead 价；
 *   B) cacheReadTokens 单独上报（实测出现过 cache 远大于 input）→ 相加计价。
 * 有峰谷两档时按【调用时刻】的档位计价。
 */
export function costOf(usage, price, now = new Date()) {
  const p = tierOf(price, now);
  if (!usage) return null;
  if (!p) return null;
  const inTok = num(usage.inputTokens);
  const outTok = num(usage.outputTokens);
  const cache = num(usage.cacheReadTokens);
  if (cache > inTok) {
    return (inTok * p.in + cache * p.cacheRead + outTok * p.out) / UNIT;
  }
  return ((inTok - cache) * p.in + cache * p.cacheRead + outTok * p.out) / UNIT;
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
