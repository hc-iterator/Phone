/**
 * dsh-memdb worker：独占 node:sqlite DatabaseSync 连接。
 * 所有查询、事务、锁等待都在这个线程里，DSH 主线程只收发消息。
 */
import { parentPort } from 'node:worker_threads';
import { applyLegacy } from '../index.js';

const tools = new Map();
applyLegacy({
  tools: { register(def) { tools.set(def.name, def); return () => {}; } },
  effect(fn) { return fn(); },
});

let chain = Promise.resolve();
parentPort.on('message', (msg) => {
  const id = msg && msg.id;
  chain = chain.then(async () => {
    try {
      const def = tools.get(msg.name);
      if (!def) throw new Error(`unknown memdb tool: ${msg.name}`);
      const result = await def.execute(msg.args || {}, { agent: { id: String(msg.sessionId || '') } });
      parentPort.postMessage({ id, result });
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
