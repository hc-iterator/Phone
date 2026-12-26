// dsh-projectdb 的 DB worker：DatabaseSync 只在工作线程里跑，主线程只 await 结果。
// 入口约定：{ id, op, args, sessionId } → { id, ok, result | error }
import { parentPort } from 'node:worker_threads';
import { __ops } from './index.js';

parentPort.on('message', async (msg) => {
  try {
    const fn = __ops[msg.op];
    if (typeof fn !== 'function') throw new Error(`unknown projectdb op: ${msg.op}`);
    const result = await fn(msg.args || {}, msg.sessionId || '');
    parentPort.postMessage({ id: msg.id, ok: true, result });
  } catch (error) {
    parentPort.postMessage({ id: msg.id, ok: false, error: error && error.stack ? String(error.stack) : String(error) });
  }
});
