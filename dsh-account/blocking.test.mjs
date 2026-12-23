// blocking.test.mjs —— 事件循环阻塞回归：dsh-account 的重活必须在 worker / 异步里跑，不堵主线程。
// 2026-12-23（审计 P0 修复的验证）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const N_SESSIONS = 6;
const N_FRAMES = 120; // 每帧一条 assistant/message
const BIG_LINE = JSON.stringify({ pad: 'x'.repeat(4000) }); // 让每帧解出来带点体积

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-account-block-'));
  for (let s = 0; s < N_SESSIONS; s++) {
    const ws = path.join(home, 'sessions', `--ws-${s}--`, `session-${String(s).padStart(8, '0')}`);
    fs.mkdirSync(ws, { recursive: true });
    const file = path.join(ws, 'session.v4.jsonl.zstd');
    const frames = [];
    for (let f = 0; f < N_FRAMES; f++) {
      const ev = {
        type: 'assistant/message',
        time: 1_700_000_000_000 + s * 100000 + f,
        data: { usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, totalTokens: 15 } },
      };
      const line = JSON.stringify(ev) + '\n' + BIG_LINE + '\n';
      // 多帧：每帧独立 zstd 流，追加写（和真实会话日志一致）
      frames.push(zlib.zstdCompressSync(Buffer.from(line, 'utf8')));
    }
    fs.writeFileSync(file, Buffer.concat(frames));
  }
  return home;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function measureLag(fn) {
  let maxGap = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const gap = now - last - 10;
    if (gap > maxGap) maxGap = gap;
    last = now;
  }, 10);
  const t0 = performance.now();
  const result = await fn();
  const elapsed = performance.now() - t0;
  clearInterval(timer);
  await sleep(20);
  return { maxGap, elapsed, result };
}

let pass = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { console.log('FAIL ' + name + ' ' + detail); process.exitCode = 1; }
};

// ── 1. 直调异步核心（模拟宿主主线程退化路径）─────────────────────────────────
{
  const home = makeHome();
  const { createCore } = await import('./lib/core.js');
  const core = createCore({ home });
  // 注意：这一路是 worker 起不来时的退化路径；node:sqlite 的 DatabaseSync 打开/建表本身是同步的
  // （实测一次 ~200ms，见下文）。先预热 DB，再量真正的解码/索引是否让出事件循环。
  const tInit = performance.now();
  core.db();
  console.log(`async-core db init (one-time, sync): ${(performance.now() - tInit).toFixed(0)}ms`);
  await sleep(30);
  const r = await measureLag(() => core.opReindex({}));
  console.log(`async-core opReindex: elapsed=${r.elapsed.toFixed(0)}ms maxGap=${r.maxGap.toFixed(0)}ms`);
  ok('async-core opReindex 成功', r.result.ok === true, r.result.text);
  ok('async-core opReindex 结果正确', r.result.text.includes(`${N_SESSIONS * N_FRAMES} 次调用`), r.result.text);
  ok('async-core opReindex 期间事件循环不堵 (maxGap<150ms)', r.maxGap < 150, `maxGap=${r.maxGap}`);

  const u = await measureLag(() => core.opUsage({ scope: 'all' }, ''));
  console.log(`async-core opUsage: elapsed=${u.elapsed.toFixed(0)}ms maxGap=${u.maxGap.toFixed(0)}ms`);
  ok('async-core opUsage 正确', u.result.ok === true && u.result.text.includes(`${N_SESSIONS * N_FRAMES} 次模型调用`), u.result.text);
  ok('async-core opUsage 期间事件循环不堵', u.maxGap < 150, `maxGap=${u.maxGap}`);
}

// ── 2. 走插件工具 + worker_threads 路径 ──────────────────────────────────────
{
  const home = makeHome();
  process.env.DSH_HOME = home;
  const mod = await import('./index.js');
  const tools = new Map();
  const noop = () => () => {};
  const base = {
    effect: (cb) => { try { const r = cb(); return typeof r === 'function' ? r : noop(); } catch { return noop(); } },
    tools: { register: (d) => { tools.set(d.name, d); return noop(); } },
    on: noop,
    logger: { info: noop, warn: noop, error: noop, debug: noop },
  };
  const ctx = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => ({ ok: true })) });
  await mod.apply(ctx, {});
  ok('注册 4 个工具', tools.size === 4 && tools.has('usage_reindex') && tools.has('usage_tokens') && tools.has('usage_cost') && tools.has('account_balance'), [...tools.keys()].join(','));

  const r = await measureLag(() => tools.get('usage_reindex').execute({}, { agent: { id: 'session-test' } }));
  console.log(`worker opReindex: elapsed=${r.elapsed.toFixed(0)}ms maxGap=${r.maxGap.toFixed(0)}ms`);
  ok('worker usage_reindex 成功', r.result.ok === true, r.result.text);
  ok('worker usage_reindex 结果正确', r.result.text.includes(`${N_SESSIONS * N_FRAMES} 次调用`), r.result.text);
  ok('worker 期间事件循环不堵 (maxGap<100ms)', r.maxGap < 100, `maxGap=${r.maxGap}`);

  const u = await measureLag(() => tools.get('usage_tokens').execute({ scope: 'all' }, { agent: { id: 'session-test' } }));
  console.log(`worker opUsage: elapsed=${u.elapsed.toFixed(0)}ms maxGap=${u.maxGap.toFixed(0)}ms`);
  ok('worker usage_tokens 正确', u.result.ok === true && u.result.text.includes(`${N_SESSIONS * N_FRAMES} 次模型调用`), u.result.text);
  ok('worker usage_tokens 期间事件循环不堵', u.maxGap < 100, `maxGap=${u.maxGap}`);
  ok('worker usage_tokens 第二次不重解 (增量)', u.result.text.includes('本轮重解了 0 个会话文件'), u.result.text);
}

console.log('');
console.log('RESULT: ' + pass + ' passed');
process.exit(process.exitCode || 0);
