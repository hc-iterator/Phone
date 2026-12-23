// 回归：大正文的全文件读写+逐字符估算在 worker；主线程计时器持续运行，语义仍是超预算拒绝。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const temp = fs.mkdtempSync(path.join(here, '.tmp-worker-'))
process.env.DSH_HOME = temp
const dir = path.join(temp, 'memory-policy')
fs.mkdirSync(path.join(dir, 'bodies'), { recursive: true })
fs.writeFileSync(path.join(dir, 'blocks.jsonl'), JSON.stringify({ id: 'big-policy', index: 0, recalled: 0 }) + '\n')
fs.writeFileSync(path.join(dir, 'bodies', 'big-policy.txt'), 'a'.repeat(6 * 1024 * 1024))

const mod = await import('../index.js')
const tools = new Map()
const disposers = []
mod.apply({
  tools: { register(def) { tools.set(def.name, def); return () => {} } },
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
}, {})

let ticks = 0
const timer = setInterval(() => { ticks += 1 }, 5)
const started = performance.now()
const r = await tools.get('memory_recall').execute({ id: 'big-policy' })
const elapsed = performance.now() - started
clearInterval(timer)
if (r.ok !== false || r.tokens !== 1572864 || !r.text.includes('超过单次预算')) throw new Error('recall contract changed: ' + JSON.stringify(r).slice(0, 200))
if (elapsed >= 150 && ticks < 5) throw new Error(`main timer starved: elapsed=${elapsed} ticks=${ticks}`)

await Promise.all(disposers.map((fn) => Promise.resolve(fn()).catch(() => {})))
fs.rmSync(temp, { recursive: true, force: true })
console.log(`PASS memory-policy worker; recall 6MiB elapsed=${elapsed.toFixed(0)}ms timerTicks=${ticks}`)
