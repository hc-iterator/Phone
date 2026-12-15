/**
 * dsh-token-meter · 只计量，不代理、不改 provider
 * ================================================================
 * 挂载点：`llm/stream` waterfall —— 包一层异步生成器，原样转发每个 chunk，
 * 捕获 `{type:'usage'}` 与 `{type:'finish'}`，折算成本后写
 * `debug_logs/token-meter/YYYY-MM-DD.jsonl`。
 *
 * 工具：meter_status / meter_report / meter_calibrate
 */

import fs from 'node:fs';
import path from 'node:path';
import * as meter from './lib/meter.js';
import * as holiday from './lib/holiday.js';
import * as peakLib from './lib/peak.js';
import * as modelPrices from './lib/model.js';
import { estimateMessage, estimateText, tokenMeterService } from './lib/estimate.js';

export const name = '@local/dsh-token-meter';
export const inject = { tools: { required: true }, llm: { required: false } };

// ── 插件页配置（Config schema）─────────────────────────────────────────────
// 工作区插件不在 dsh 的 node_modules 里，裸包名 @deepseek-ai/schemastery 解析不到，
// 所以按 dsh 安装位置用绝对 file:// 动态导入；解析失败就退化成"没有 schema"（插件照常运行）。
const __schema = await (async () => {
  const appData = process.env.APPDATA || '';
  if (!appData) return null;
  const file = appData + '/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/schemastery/lib/index.mjs';
  try { return (await import('file:///' + file.replace(/\\/g, '/'))).default; } catch { return null; }
})();
export const Config = __schema ? __schema.object({
  pricesFile: __schema.string().default('')
    .description('价格表文件路径（顶层 {model:{in,out,cacheRead}}）。留空 = 只用内联价格。'),
  prices: __schema.dict(__schema.object({
    in: __schema.number().default(0),
    out: __schema.number().default(0),
    cacheRead: __schema.number().default(0),
  })).default({})
    .description('内联价格表（键是模型名）：与 pricesFile 合并，同名以内联为准。'),
  logDir: __schema.string().default('')
    .description('用量日志目录；相对路径按 $DSH_HOME 解析。留空 = debug_logs/token-meter。'),
  calibrateProvider: __schema.string().default('hapiopen')
    .description('meter_calibrate 默认走哪个 provider 路由。'),
}) : undefined;

const render = (v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }];
const output = { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => render(v) };

export function apply(ctx, config = {}) {
  // 价格表：config.pricesFile（顶层 {model:{in,out,cacheRead}}）与 config.prices 合并，内联优先
  const filePrices = (() => {
    const file = config.pricesFile;
    if (!file) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(String(file), 'utf8'));
      console.error(`dsh-token-meter: pricesFile 加载 ${Object.keys(parsed || {}).length} 个模型 ← ${file}`);
      return parsed || {};
    } catch (err) {
      console.error(`dsh-token-meter: pricesFile 读取失败（${file}）：${err && err.message ? err.message : String(err)}`);
      return {};
    }
  })();
  const prices = meter.normalizePrices({ ...filePrices, ...(config.prices || {}) });

  /*
   * 节假日表：只有峰谷判定要用，且**允许缺席**——拿不到就回落"周一到周五算峰时窗口"。
   * 这里 fire-and-forget 地拉一次，拉回来就替换；失败什么都不做（holiday.js 不抛错）。
   */
  let holidayTable = null;
  const holidayYear = new Date().getFullYear();
  void holiday.loadYear(holidayYear, { home: process.env.DSH_HOME || '', fetchImpl: config.fetchImpl })
    .then((t) => { if (t && t.ok) holidayTable = t; })
    .catch(() => {});

  // 日志目录与进程 cwd 解耦：config.logDir > DSH_HOME/debug_logs/token-meter
  const logDir = path.isAbsolute(String(config.logDir || ''))
    ? String(config.logDir)
    : path.resolve(process.env.DSH_HOME || process.cwd(), config.logDir || path.join('debug_logs', 'token-meter'));
  const calibrateProvider = String(config.calibrateProvider || 'hapiopen');
  const sessionTotals = new Map();

  const priceOf = (model) => prices[String(model)] || null;

  /*
   * 实际价格：先查配置里的精确模型名；没有就用内置分组价（flash / pro）。
   * 内置价一律是**空闲价**，峰时倍率交给 costOf 的 atMs 去乘，避免乘两次。
   * 认不出的模型返回 null → 记 unpriced，报告里如实写"未配价"，不猜。
   */
  const basePriceOf = (model) => {
    const configured = priceOf(model);
    if (configured) return configured;
    const builtin = modelPrices.priceOf(model, false);
    return builtin ? { in: builtin.in, out: builtin.out, cacheRead: builtin.cacheRead } : null;
  };

  function recordCall({ provider, model, usage, sessionId, purpose, extra }) {
    const price = basePriceOf(model);
    const atMs = Date.now();
    const peak = peakLib.isPeak(atMs, holidayTable);
    const cost = meter.costOf(usage, price, atMs, holidayTable);
    const entry = {
      at: new Date(atMs).toISOString(),
      provider: provider || '',
      model: model || '',
      sessionId: sessionId || '',
      purpose: purpose || '',
      promptTokens: usage ? Number(usage.inputTokens) || 0 : 0,
      completionTokens: usage ? Number(usage.outputTokens) || 0 : 0,
      cachedTokens: usage ? Number(usage.cacheReadTokens) || 0 : 0,
      cacheWriteTokens: usage ? Number(usage.cacheWriteTokens) || 0 : 0,
      reasoningTokens: usage ? Number(usage.reasoningTokens) || 0 : 0,
      usageMissing: !meter.hasUsage(usage),
      priced: price !== null,
      pricingGroup: modelPrices.groupOf(model),
      peak,
      cost,
      ...(extra || {}),
    };
    try { meter.record(logDir, entry); } catch { /* 计量失败不影响对话 */ }

    const key = String(sessionId || '');
    if (key) {
      const t = sessionTotals.get(key) || { calls: 0, prompt: 0, completion: 0, cached: 0, cost: 0, missing: 0 };
      t.calls += 1;
      t.prompt += entry.promptTokens;
      t.completion += entry.completionTokens;
      t.cached += entry.cachedTokens;
      if (cost !== null) t.cost += cost;
      if (entry.usageMissing) t.missing += 1;
      sessionTotals.set(key, t);
    }
    return entry;
  }

  // ── 计量拦截 ────────────────────────────────────────────────────
  try {
    ctx.effect(() => ctx.on('llm/stream', (options, next) => {
      const inner = next();
      return (async function* passThrough() {
        let usage = null;
        let finish = null;
        try {
          for await (const chunk of inner) {
            if (chunk && chunk.type === 'usage') usage = chunk.usage;
            if (chunk && chunk.type === 'finish') finish = chunk.reason;
            yield chunk;
          }
        } finally {
          try {
            recordCall({
              provider: options && options.provider,
              model: options && options.model,
              usage,
              sessionId: options && options.sessionId,
              purpose: options && options.purpose,
              extra: {
                finish: finish && finish.kind ? finish.kind : '',
                aborted: !!(finish && finish.kind === 'aborted'),
              },
            });
          } catch { /* ignore */ }
        }
      })();
    }), 'dsh-token-meter: llm/stream recorder');
  } catch (err) {
    // 没有 llm/stream 钩子时工具仍可用（只是收不到计量）
    console.error(`dsh-token-meter: llm/stream hook failed: ${err && err.message ? err.message : String(err)}`);
  }

  // ── 工具 ────────────────────────────────────────────────────────
  const statusTool = {
    name: 'meter_status',
    description: 'Show this session\'s token usage and cost so far today, plus configured price coverage.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output,
    async execute(_args, exec) {
      const sid = String((exec && exec.agent && exec.agent.id) || '');
      const mine = sessionTotals.get(sid) || { calls: 0, prompt: 0, completion: 0, cached: 0, cost: 0, missing: 0 };
      const today = meter.aggregate(meter.readDays(logDir, 1));
      return {
        ok: true,
        session: mine,
        today: today.total,
        modelsPriced: Object.keys(prices),
        text: [
          `本会话：${mine.calls} 次调用，输入 ${mine.prompt}，输出 ${mine.completion}，缓存 ${mine.cached}，成本 ${mine.cost.toFixed(4)} 元${mine.missing ? `（${mine.missing} 次缺 usage）` : ''}`,
          `今日全部：${today.total.calls} 次，成本 ${today.total.cost.toFixed(4)} 元${today.total.unpriced ? `，${today.total.unpriced} 次未配价` : ''}`,
          `已配价模型：${Object.keys(prices).join(', ') || '（无）'}`,
        ].join('\n'),
      };
    },
  };

  const reportTool = {
    name: 'meter_report',
    description: 'Aggregate token usage and cost by model and by day for the last N days.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { days: { type: 'number', description: 'How many days back (default 7).' } },
    },
    output,
    async execute(args) {
      const days = Number(args.days) > 0 ? Math.min(90, Math.floor(Number(args.days))) : 7;
      const agg = meter.aggregate(meter.readDays(logDir, days));
      const models = Object.entries(agg.byModel).sort((a, b) => b[1].cost - a[1].cost)
        .map(([m, v]) => `  ${m}: ${v.calls} 次, 入 ${v.prompt}, 出 ${v.completion}, 缓存 ${v.cached}, ${v.cost.toFixed(4)} 元${v.unpriced ? ` (${v.unpriced} 次未配价)` : ''}${v.missingUsage ? ` (${v.missingUsage} 次缺 usage)` : ''}`);
      const byDay = Object.entries(agg.byDay).sort()
        .map(([d, v]) => `  ${d}: ${v.calls} 次, ${v.cost.toFixed(4)} 元`);
      return {
        ok: true,
        total: agg.total,
        byModel: agg.byModel,
        byDay: agg.byDay,
        text: [`最近 ${days} 天合计：${agg.total.calls} 次，${agg.total.cost.toFixed(4)} 元`, '按模型：', ...models, '按天：', ...byDay].join('\n'),
      };
    },
  };

  /** 把校准失败分类：不要把"请求失败"伪装成"0 token/疑似注水"。 */
  const classifyProbeError = (raw) => {
    const s = String(raw || '');
    if (/401|403|unauthor|invalid.?api.?key|authentication|permission/i.test(s)) return { kind: 'auth', message: s };
    if (/429|rate.?limit|quota/i.test(s)) return { kind: 'rate-limit', message: s };
    if (/timeout|ETIMEDOUT|ECONNRESET|ENOTFOUND|ECONNREFUSED|socket hang up/i.test(s)) return { kind: 'network', message: s };
    if (/404|not.?found|unknown provider|no adapter|not registered|DUPLICATE_ADAPTER/i.test(s)) return { kind: 'provider-or-model', message: s };
    return { kind: 'error', message: s };
  };

  const calibrateTool = {
    name: 'meter_calibrate',
    description: 'Watering probe: sends fixed ASCII 1KB / Chinese 1KB / mixed 5KB prompts (3 times each) and reports usage stability. Costs real money.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        model: { type: 'string', description: 'Model id to probe.' },
        provider: { type: 'string', description: `Provider route (default ${calibrateProvider}).` },
        times: { type: 'number', description: 'Repeats per probe (default 3, max 5).' },
      },
      required: ['model'],
    },
    output,
    timeoutMs: 600_000,
    async execute(args) {
      const llm = ctx.get ? ctx.get('llm') : undefined;
      if (!llm || typeof llm.stream !== 'function') return { ok: false, text: 'llm 服务不可用，无法校准' };
      const provider = String(args.provider || calibrateProvider);
      const model = String(args.model);
      const times = Math.min(5, Math.max(1, Math.floor(Number(args.times) || 3)));
      const results = [];

      for (const probe of meter.probeTexts()) {
        const samples = [];
        const errors = [];
        for (let i = 0; i < times; i += 1) {
          let usage = null;
          let failure = null;
          try {
            const stream = llm.stream({
              provider, model,
              messages: [{ role: 'user', content: [{ type: 'text', text: probe.text }] }],
              maxTokens: 16,
            });
            for await (const chunk of stream) {
              if (chunk && chunk.type === 'usage') usage = chunk.usage;
              if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
                failure = (chunk.reason.failure && chunk.reason.failure.message) || 'finish:error';
              }
            }
          } catch (err) {
            failure = String(err && err.message ? err.message : err);
          }
          if (failure) { errors.push(classifyProbeError(failure)); continue; }
          if (!usage) { errors.push({ kind: 'no-usage', message: '响应未返回 usage（中转不上报用量）' }); continue; }
          samples.push({
            promptTokens: Number(usage.inputTokens) || 0,
            completionTokens: Number(usage.outputTokens) || 0,
            estimated: meter.ESTIMATE.charsToTokens(probe.text),
          });
        }
        if (samples.length === 0) { results.push({ probe: probe.name, failed: true, errors, samples }); continue; }
        results.push({ probe: probe.name, failed: false, errors, samples, ...meter.judgeProbe(samples) });
      }

      const failed = results.filter((r) => r.failed);
      const suspicious = results.filter((r) => !r.failed && r.suspicious).map((r) => r.probe);
      const errLines = results.flatMap((r) => r.errors.map((e) => `  ${r.probe}: [${e.kind}] ${e.message}`));
      const allFailed = failed.length === results.length;
      return {
        ok: !allFailed,
        provider, model, results,
        verdict: allFailed
          ? '请求全部失败，无法判断是否注水'
          : (suspicious.length ? `疑似注水：${suspicious.join(', ')}` : '波动正常，未见明显注水'),
        text: [
          `校准 ${provider}/${model}，每档 ${times} 次：`,
          ...results.map((r) => (r.failed
            ? `  ${r.probe}: 失败（${r.errors.map((e) => e.kind).join('/') || 'unknown'}）`
            : `  ${r.probe}: 输入均值 ${r.promptAvg}（极差 ${r.promptSpan}），输出均值 ${r.completionAvg}（极差 ${r.completionSpan}），波动 ${r.ratio} ⇒ ${r.suspicious ? '疑似注水' : '正常'}${r.errors.length ? `；${r.errors.length} 次失败` : ''}`)),
          ...errLines,
          allFailed
            ? '结论：请求失败，不能当成"疑似注水"；先修 provider/凭据/网络'
            : (suspicious.length ? `结论：${suspicious.join(', ')} 异常` : '结论：未见明显注水'),
        ].join('\n'),
      };
    },
  };

  for (const def of [statusTool, reportTool, calibrateTool]) {
    ctx.effect(() => ctx.tools.register(def), `dsh-token-meter: ${def.name}`);
  }

  // ── tokenMeter 服务 ────────────────────────────────────────────────────────
  // 官方 dsh-compaction-tool-result-pruner 的 `static inject = ['tokenMeter']`
  // 就是找这个服务名，并调用 ctx.tokenMeter.estimateMessage(message)。
  // 只提供估算，不改变本插件原有计量/计价行为。
  if (typeof ctx.provide === 'function') {
    ctx.effect(() => {
      ctx.provide('tokenMeter', tokenMeterService);
      return () => {
        // 插件卸载时把服务撤掉，免得留下半个 tokenMeter 让 pruner 误以为可用。
        try { if (typeof ctx.unprovide === 'function') ctx.unprovide('tokenMeter'); } catch { /* 忽略 */ }
      };
    }, 'dsh-token-meter: tokenMeter 服务');
  } else if (typeof ctx.logger?.warn === 'function') {
    // 老宿主没有 provide：如实说一声，而不是假装服务已存在。
    ctx.logger.warn('[token-meter] 当前宿主不支持 ctx.provide，tokenMeter 服务未注册（pruner 会保持 inactive）');
  }
}

export { estimateMessage, estimateText, tokenMeterService };
