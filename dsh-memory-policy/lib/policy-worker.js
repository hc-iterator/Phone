/**
 * dsh-memory-policy worker：复用 applyLegacy 的业务工具定义，所有
 * blocks/tombstones/bodies 文件读写与 token 估算都只在这个线程执行。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { applyLegacy } from '../index.js';

const tools = new Map();
applyLegacy({
  tools: { register(def) { tools.set(def.name, def); return () => {}; } },
  effect(fn) { return fn(); },
  logger: { info() {} },
}, workerData && workerData.config ? workerData.config : {});

let chain = Promise.resolve();
parentPort.on('message', (msg) => {
  const id = msg && msg.id;
  chain = chain.then(async () => {
    try {
      const def = tools.get(msg.name);
      if (!def) throw new Error(`unknown memory-policy tool: ${msg.name}`);
      const result = await def.execute(msg.args || {}, { agent: { id: msg.agentId || '' } });
      parentPort.postMessage({ id, result });
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
