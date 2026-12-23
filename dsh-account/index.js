/**
 * dsh-account —— 让 agent 能查「我还有多少钱」和「我烧了多少 token」
 *
 * ① 余额：直接问官方 `GET https://api.deepseek.com/user/balance`。
 *    凭据来源顺序：环境变量 DEEPSEEK_API_KEY → `.dsh/.credentials.yaml` 的 refs。
 *    不走小鲸鱼插件的 `/dsh-whale/balance.json`：那条路由被 DSH 的连接栅栏挡着（实测 401），
 *    而宿主内部调自己的 HTTP 拿不到 Web 会话凭据。直接问官方反而更简单、更快。
 *
 * ② token 用量：DSH 每条 assistant/message 都带 usage（input/output/cacheRead/cacheWrite/total），
 *    按会话日志聚合。日志是**多帧 zstd**（追加写入），所以按 magic 逐帧解码。
 *    为了不每次都全量重解：按 (mtime,size) 记忆已索引的文件，只处理变动的那些。
 *
 * 2026-12-23（事件循环阻塞审计 P0）：
 *   原来这套解码/索引/SQLite 全在主线程同步跑（readFileSync + zstdDecompressSync），
 *   一次 usage_tokens(all) / usage_reindex 能把事件循环堵上数分钟。
 *   现在把核心逻辑放到 lib/core.js（全异步：fs.promises + 异步 zstd + setImmediate 让出），
 *   并由 lib/worker.js 在 worker_threads 线程里执行；worker 起不来时退化为主线程异步版本。
 *
 * 单位说明：DeepSeek 的余额接口给的是字符串（"115.79"），这里转成数字再格式化；
 * cacheRead 单独列出来——缓存命中便宜一个量级，混在 input 里会看不懂账。
 */

import * as os from 'node:os';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createCore } from './lib/core.js';

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
  required: ['ok', 'text'],
};

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

// ── worker 调度 ─────────────────────────────────────────────────────────────
let worker = null;
let workerBroken = false;
let nextId = 1;
const pending = new Map();
let local = null;

function localCore() {
  if (!local) local = createCore({ home: dshHome() });
  return local;
}

function ensureWorker() {
  if (worker) return worker;
  if (workerBroken) return null;
  try {
    const w = new Worker(new URL('./lib/worker.js', import.meta.url), { workerData: { home: dshHome() } });
    w.on('message', (msg) => {
      const p = pending.get(msg && msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error !== undefined) p.reject(new Error(String(msg.error)));
      else p.resolve(msg.result);
    });
    const fail = (err) => {
      worker = null;
      workerBroken = true;
      const e = err instanceof Error ? err : new Error(String(err));
      for (const [, p] of pending) p.reject(e);
      pending.clear();
    };
    w.on('error', fail);
    w.on('exit', (code) => { if (code !== 0) fail(new Error(`usage worker exited with code ${code}`)); });
    worker = w;
    return w;
  } catch (error) {
    workerBroken = true;
    if (typeof console !== 'undefined' && console.error) console.error('[dsh-account] worker unavailable, falling back to async main thread:', error && error.message ? error.message : error);
    return null;
  }
}

function terminateWorker() {
  if (worker) { try { worker.terminate(); } catch { /* ignore */ } worker = null; }
  for (const [, p] of pending) p.reject(new Error('usage worker terminated'));
  pending.clear();
}

async function runOp(op, args, sessionId) {
  const w = worker || ensureWorker();
  if (!w) return localCore()[op](args || {}, sessionId);
  try {
    return await new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      w.postMessage({ id, op, args: args || {}, sessionId: sessionId || '' });
    });
  } catch (error) {
    // worker 挂了/失败：退化为进程内异步实现（仍然不阻塞事件循环）。
    return localCore()[op](args || {}, sessionId);
  }
}

function tool(name, description, parameters, run) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args, exec) {
      const sessionId = String(exec?.agent?.id ?? '');
      return await run(args ?? {}, sessionId);
    },
  };
}

function buildToolDefinitions() {
  return [
    tool('account_balance',
      'Read the DeepSeek account balance (total / topped-up / granted, in CNY). Cached 60 seconds.',
      { type: 'object', additionalProperties: false, properties: {
        force: { type: 'boolean', description: 'Bypass the 60s cache.' } } },
      (a) => runOp('opBalance', a, '')),
    tool('usage_tokens',
      'Report token consumption: today / last N days / this session / all history. Counts input, output and cache reads separately.',
      { type: 'object', additionalProperties: false, properties: {
        scope: { type: 'string', enum: ['today', 'days', 'session', 'all'], description: 'Default today.' },
        days: { type: 'number', description: 'With scope=days: how many days back (default 7).' } } },
      (a, s) => runOp('opUsage', a, s)),
    tool('usage_reindex',
      'Build or refresh the token usage index by decoding session logs (incremental: unchanged files are skipped).',
      { type: 'object', additionalProperties: false, properties: {
        maxFiles: { type: 'number', description: 'Only index the first N sessions (debugging).' } } },
      (a) => runOp('opReindex', a, '')),
    tool('usage_cost',
      'Estimate how much money this session (or today / all history) has cost, using the official DeepSeek price table '
      + 'and splitting peak vs off-peak by call time. CNY.',
      { type: 'object', additionalProperties: false, properties: {
        scope: { type: 'string', enum: ['today', 'session', 'all'], description: 'Default today. session = the whole conversation, which may span days.' },
        model: { type: 'string', description: 'deepseek-flash (default) or deepseek-v4-pro.' } } },
      (a, s) => runOp('opCost', a, s)),
  ];
}

export const inject = ['tools'];

export async function apply(ctx) {
  for (const definition of buildToolDefinitions()) {
    ctx.effect(() => ctx.tools.register(definition), `dsh-account: ${definition.name}`);
  }
  try {
    ctx.effect(() => () => terminateWorker(), 'dsh-account: usage worker lifetime');
  } catch { /* 老宿主没有 effect：无妨 */ }
}

// ── 命令行冒烟：node index.js --smoke（在 worker 里跑核心逻辑） ─────────────
if (process.argv[1] && process.argv[1].endsWith('index.js') && process.argv.includes('--smoke')) {
  const core = createCore({ home: dshHome() });
  console.log((await core.opBalance({ force: true })).text);
  console.log('\n' + (await core.opReindex({ maxFiles: 20 })).text);
  console.log('\n' + (await core.opUsage({ scope: 'all' }, '')).text);
}
// ── 并发测试入口：node index.js --usage-test ─────────────────────────────────
if (process.argv[1] && process.argv[1].endsWith('index.js') && process.argv.includes('--usage-test')) {
  const r = await runOp('opUsage', { scope: 'all' }, '');
  console.log((r.ok ? 'OK  ' : 'FAIL') + ' ' + r.text.split('\n')[0]);
  terminateWorker();
}
