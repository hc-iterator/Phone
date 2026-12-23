/**
 * dsh-memory-primer worker：负责唯一的快照读取与 mtime/size 指纹检查。
 * main 线程发 refresh（强制重读）或 check（指纹变了才重读）。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { collectPrimer, sourceSignature } from '../index.js';

const home = String(workerData && workerData.home || '');
const opts = workerData && workerData.opts ? workerData.opts : {};
let last = null;

function refresh() {
  const r = collectPrimer({ home, opts });
  const signature = sourceSignature(home);
  last = { ...r, signature, at: Date.now() };
  return last;
}

let chain = Promise.resolve();
parentPort.on('message', (msg) => {
  const id = msg && msg.id;
  chain = chain.then(async () => {
    try {
      let snapshot;
      if (msg.op === 'refresh') snapshot = refresh();
      else {
        const signature = sourceSignature(home);
        snapshot = last && last.signature === signature ? last : refresh();
      }
      parentPort.postMessage({ id, snapshot });
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
