/**
 * 模型分组与价格（官方人民币价，元/百万 token，空闲价）
 * ===========================================================================
 * 用户 2026-12-06 给的价目：
 *   flash 组：缓存命中 0.02、输入 1、输出 4
 *   v4-pro 组：缓存命中 0.15、输入 4.5、输出 13.5
 * 峰时三档全部 ×2。
 *
 * 分组规则：
 *   · `deepseek-flash`          → flash
 *   · `deepseek-v4-flash`       → flash（**旧名**，按 flash 计）
 *   · `deepseek-v4-pro`         → pro
 *   · 其它（含未知名、带后缀的自定义名）→ unknown
 *
 * unknown 的处置是**记 unpriced，绝不猜价**：
 * 猜一个价进去，报告里就会多出看起来精确、实则编造的钱数，比留空更糟。
 */

/** 空闲价（元/百万 token）。 */
export const PRICES = {
  flash: { in: 1, out: 4, cacheRead: 0.02 },
  pro: { in: 4.5, out: 13.5, cacheRead: 0.15 },
};

/** 模型名 → 组名。认不出就是 'unknown'。 */
export const MODEL_GROUP = {
  'deepseek-flash': 'flash',
  'deepseek-v4-flash': 'flash', // 旧名
  'deepseek-v4-pro': 'pro',
};

/**
 * 归类。
 * @param {string} model 模型名
 * @returns {'flash'|'pro'|'unknown'}
 */
export function groupOf(model) {
  const name = String(model ?? '').trim().toLowerCase();
  return MODEL_GROUP[name] || 'unknown';
}

/**
 * 取某模型在某个时段的单价。
 *
 * @param {string} model 模型名
 * @param {boolean} peak 是否峰时（峰时三档 ×2）
 * @returns {{in:number, out:number, cacheRead:number, group:string, peak:boolean}|null}
 *   unknown 返回 null（调用方据此记 unpriced）
 */
export function priceOf(model, peak = false) {
  const group = groupOf(model);
  if (group === 'unknown') return null;
  const base = PRICES[group];
  const k = peak ? 2 : 1;
  return {
    in: base.in * k,
    out: base.out * k,
    cacheRead: base.cacheRead * k,
    group,
    peak: Boolean(peak),
  };
}

/** 给报告用：某模型的价目说明，unknown 时如实说明"未配价"。 */
export function describePrice(model, peak = false) {
  const p = priceOf(model, peak);
  if (p === null) return `${model}：未知模型，未配价（不猜价）`;
  return `${model}（${p.group} 组，${p.peak ? '峰时' : '空闲'}）：入 ${p.in} / 出 ${p.out} / 缓存 ${p.cacheRead} 元每百万 token`;
}
