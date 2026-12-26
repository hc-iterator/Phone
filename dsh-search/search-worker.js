// dsh-search 的 worker：readFileSync + zstdDecompressSync + BPE + DatabaseSync 全在这里跑。
// 主线程只 postMessage + await；工具结果形状不变。
import { parentPort } from 'node:worker_threads';
import { __ops } from './index.js';

parentPort.on('message', async (msg) => {
  try {
    const fn = __ops[msg.op];
    if (typeof fn !== 'function') throw new Error(`unknown search op: ${msg.op}`);
    const result = await fn(null, msg.args || {});
    parentPort.postMessage({ id: msg.id, ok: true, result });
  } catch (error) {
    parentPort.postMessage({ id: msg.id, ok: false, error: error && error.stack ? String(error.stack) : String(error) });
  }
});
