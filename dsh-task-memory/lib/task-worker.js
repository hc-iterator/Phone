/**
 * dsh-task-memory 持久 worker。
 * 复用 applyLegacy 的同一套工具与 pre-execute 逻辑（用假 ctx 收集），所以
 * 豁免、冷却、USAGE 和换出状态仍只有一份；这些状态全部留在这个线程里。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { applyLegacy } from '../index.js';

const tools = new Map();
const hooks = new Map();
const agentTexts = new Map();

const ctx = {
  tools: {
    register(def) { tools.set(def.name, def); return () => {}; },
  },
  on(event, handler) {
    hooks.set(event, handler);
    return () => {};
  },
  effect(fn) {
    try { return fn(); } catch { return undefined; }
  },
  get() { return undefined; },
  logger: { info() {}, warn() {}, error() {} },
};

applyLegacy(ctx, workerData && workerData.config ? workerData.config : {});

function textOf(agentId) {
  const fn = agentTexts.get(agentId);
  return typeof fn === 'function' ? fn() : '';
}

function registerAgent(agentId) {
  if (!agentTexts.has(agentId)) {
    const handler = hooks.get('agent/created');
    if (handler) {
      handler({
        agent: {
          id: agentId,
          ctx: {
            get(name) {
              if (name !== 'systemPrompt') return undefined;
              return {
                context(opts) {
                  agentTexts.set(agentId, opts.text);
                  return () => {};
                },
              };
            },
          },
        },
      });
    }
  }
  return textOf(agentId);
}

async function handle(msg) {
  const op = String(msg.op || '');
  const agentId = String(msg.agentId || '');
  if (op === 'tool') {
    const def = tools.get(msg.name);
    if (!def) throw new Error(`unknown task tool: ${msg.name}`);
    const result = await def.execute(msg.args || {}, { agent: { id: agentId }, arguments: msg.args || {} });
    return { result, out: textOf(agentId) };
  }
  if (op === 'preExecute') {
    const handler = hooks.get('tools/pre-execute');
    if (!handler) return { result: { __taskMemoryNext: true }, out: textOf(agentId) };
    const result = await handler(msg.exec, async () => ({ __taskMemoryNext: true }));
    return { result, out: textOf(agentId) };
  }
  if (op === 'agentCreated') return { result: null, out: registerAgent(agentId) };
  if (op === 'promptText') return { result: null, out: textOf(agentId) };
  throw new Error(`unknown task worker op: ${op}`);
}

let chain = Promise.resolve();
parentPort.on('message', (msg) => {
  const id = msg && msg.id;
  chain = chain.then(async () => {
    try {
      const reply = await handle(msg);
      parentPort.postMessage({ id, ...reply });
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
