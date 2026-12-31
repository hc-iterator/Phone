// dsh-search 的 worker：readFileSync + zstdDecompressSync + BPE + DatabaseSync 全在这里跑。
// 主线程只 postMessage + await；工具结果形状不变。
// 2026-12-31：reindex 增加协作式取消（op:'cancel'）与进度上报（{type:'reindex-progress'}）。
import { parentPort } from 'node:worker_threads';
import { __ops } from './index.js';

let cancelled = false;

parentPort.on('message', async (msg) => {
  if (msg && msg.op === 'cancel') { cancelled = true; return; }
  try {
    const fn = __ops[msg.op];
    if (typeof fn !== 'function') throw new Error(`unknown search op: ${msg.op}`);
    cancelled = false;
    const ctl = {
      isCancelled: () => cancelled,
      onProgress: (p) => { try { parentPort.postMessage({ type: 'reindex-progress', ...p }); } catch { /* ignore */ } },
    };
    const result = await fn(null, msg.args || {}, ctl);
    parentPort.postMessage({ id: msg.id, ok: true, result });
  } catch (error) {
    parentPort.postMessage({ id: msg.id, ok: false, error: error && error.stack ? String(error.stack) : String(error) });
  }
});
