/**
 * dsh-account usage worker —— 把「解多帧 zstd + 同步 SQLite 索引」搬离宿主主线程。
 * 主线程通过 lib/worker.js 的协议调用：{ id, op, args, sessionId } -> { id, result } | { id, error }。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createCore } from './core.js';

const core = createCore({ home: String(workerData?.home || '') });

parentPort.on('message', async (msg) => {
  const id = msg && msg.id;
  try {
    const op = String(msg && msg.op);
    if (typeof core[op] !== 'function') throw new Error(`unknown op: ${op}`);
    const result = await core[op](msg.args || {}, msg.sessionId || '');
    parentPort.postMessage({ id, result });
  } catch (error) {
    parentPort.postMessage({ id, error: error && error.message ? error.message : String(error) });
  }
});
