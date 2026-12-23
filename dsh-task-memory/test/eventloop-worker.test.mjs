// 回归：tools/pre-execute 的代办事全部进 worker，主线程定时器持续运行；任务工具与提示缓存语义不变。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const temp = fs.mkdtempSync(path.join(here, '.tmp-worker-'))
process.env.DSH_HOME = temp

const mod = await import('../index.js')
const tools = new Map()
const hooks = new Map()
const disposers = []
const ctx = {
  logger: { info() {}, warn() {} },
  tools: { register(def) { tools.set(def.name, def); return () => {} } },
  on(event, handler) { hooks.set(event, handler); return () => {} },
  effect(fn) {
    const d = fn()
    if (typeof d === 'function') disposers.push(d)
    return d
  },
  get() { return undefined },
}
mod.apply(ctx, { requireActiveTask: false })

const SID = 'session-task-worker-test'
const open = await tools.get('task_open').execute({ goal: 'worker 回归', level: 'L1' }, { agent: { id: SID } })
if (!open.ok) throw new Error('task_open failed: ' + JSON.stringify(open))

// 系统提示：agent/created 注册同步 text()，内容由 worker 异步算好放内存缓存。
let promptConfig = null
hooks.get('agent/created')({
  agent: {
    id: SID,
    ctx: {
      get(name) {
        if (name !== 'systemPrompt') return undefined
        return { context(opts) { promptConfig = opts; return () => {} } }
      },
    },
  },
})
for (let i = 0; i < 100; i += 1) {
  if (promptConfig.text().includes(open.id)) break
  await new Promise((resolve) => setTimeout(resolve, 10))
}
if (!promptConfig.text().includes(open.id)) throw new Error('prompt cache did not receive worker text')

// 8 MiB 工具参数：旧实现同步估算约数百毫秒；新实现 worker 算，主线程计时器必须持续跳动。
let ticks = 0
const timer = setInterval(() => { ticks += 1 }, 5)
let nextCalled = false
const started = performance.now()
const verdict = await hooks.get('tools/pre-execute')({
  agent: { id: SID },
  name: 'write',
  arguments: { content: 'a'.repeat(8 * 1024 * 1024) },
}, async () => { nextCalled = true; return { kind: 'allow' } })
const elapsed = performance.now() - started
clearInterval(timer)
if (!nextCalled || !verdict || verdict.kind !== 'allow') throw new Error('pre-execute next was not called')
if (elapsed >= 150 && ticks < 5) throw new Error(`main timer starved: elapsed=${elapsed} ticks=${ticks}`)
if (!fs.existsSync(path.join(temp, 'task-memory', 'raw', open.id + '.jsonl'))) throw new Error('raw log not written by worker')

const listed = await tools.get('taskmem_list').execute({}, { agent: { id: SID } })
if (!listed.ok || listed.active !== open.id) throw new Error('taskmem_list failed: ' + JSON.stringify(listed))
const closed = await tools.get('task_close').execute({ result: 'worker 回归通过', keyFacts: ['状态留在 worker'] }, { agent: { id: SID } })
if (!closed.ok || !closed.evicted) throw new Error('task_close failed: ' + JSON.stringify(closed))

await Promise.all(disposers.map((fn) => Promise.resolve(fn()).catch(() => {})))
fs.rmSync(temp, { recursive: true, force: true })
console.log(`PASS task worker hot path; elapsed=${elapsed.toFixed(0)}ms timerTicks=${ticks}; tools+prompt+raw ok`)
