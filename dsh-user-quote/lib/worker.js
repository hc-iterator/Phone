/**
 * dsh-user-quote worker：把整包会话日志的 zstd 解压、JSON 解析、排序以及
 * tokens/pending/quote.log 的同步写盘留在 worker 线程，主线程不阻塞。
 *
 * applyLegacy 里的工具 execute 仍是同步实现（也继续供 selftest 直接调用）；
 * 这里用假 ctx 收集它们，在 worker 中调用，因此业务逻辑只有一份。
 */
import { parentPort } from 'node:worker_threads'
import { applyLegacy } from '../index.js'

const tools = new Map()
applyLegacy({
  tools: { register(def) { tools.set(def.name, def) } },
  effect(fn) { fn() },
})

const OP_TO_TOOL = {
  ask: 'quote_ask',
  confirm: 'quote_confirm',
  verify: 'quote_verify',
}

parentPort.on('message', async (msg) => {
  const id = msg && msg.id
  try {
    if (msg.op === 'boot') {
      parentPort.postMessage({ id, result: { ok: true } })
      return
    }
    const name = OP_TO_TOOL[msg.op]
    const def = tools.get(name)
    if (!def) throw new Error(`unknown op: ${msg.op}`)
    const result = await def.execute(msg.args || {}, { agent: { id: msg.actor || '' } })
    parentPort.postMessage({ id, result })
  } catch (error) {
    parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
})
