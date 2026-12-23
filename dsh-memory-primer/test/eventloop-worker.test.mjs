// 回归：大量任务卡由 worker 读，主线程 text() 立即返回且计时器持续跳动；同大小/同内容变化的卡能触发快照刷新。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const temp = fs.mkdtempSync(path.join(here, '.tmp-worker-'))
process.env.DSH_HOME = temp
const tasks = path.join(temp, 'task-memory', 'tasks')
fs.mkdirSync(tasks, { recursive: true })
const N = 600
for (let i = 0; i < N; i += 1) {
  fs.writeFileSync(path.join(tasks, `tm-${String(i).padStart(4, '0')}.json`), JSON.stringify({
    id: `tm-${i}`, kind: 'task-card', level: 'L1', status: 'open', pinned: false,
    goal: (i === 0 ? 'FIRST-' : 'goal-') + 'x'.repeat(40000),
  }))
}

const mod = await import('../index.js')
let def = null
const disposers = []
let runtime = null
mod.apply({
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d) },
  systemPrompt: { context(x) { def = x; return () => {} } },
}, { maxChars: 200000, cards: N, refreshMs: 60000 })

let maxGap = 0
let last = performance.now()
const timer = setInterval(() => {
  const now = performance.now()
  maxGap = Math.max(maxGap, now - last - 5)
  last = now
}, 5)
const t0 = performance.now()
const immediate = def.text({})
const textMs = performance.now() - t0
if (typeof immediate !== 'string' || immediate instanceof Promise) throw new Error('text() must be synchronous string')
if (textMs > 30) throw new Error(`text() did work on main thread: ${textMs}ms`)

let ready = false
for (let i = 0; i < 1000; i += 1) {
  // 这里看不到 apply 的返回 cache；直接反复读 text，等待 worker 快照经缓存注入。
  if (def.text({}).includes('FIRST-')) { ready = true; break }
  await new Promise((resolve) => setTimeout(resolve, 10))
}
clearInterval(timer)
if (!ready) throw new Error('worker snapshot never arrived')
if (maxGap > 100) throw new Error(`main timer gap too large: ${maxGap.toFixed(0)}ms`)

// 文件名、数量均不变，只改文件大小（旧指纹只看数量+名字长度会漏掉）。
fs.writeFileSync(path.join(tasks, 'tm-0000.json'), JSON.stringify({
  id: 'tm-0', kind: 'task-card', level: 'L1', status: 'open', pinned: false, goal: 'CHANGED-内容',
}))
// text() 只负责发起异步 check；轮询到新快照即可。
let changed = false
for (let i = 0; i < 300; i += 1) {
  if (def.text({}).includes('CHANGED-内容')) { changed = true; break }
  await new Promise((resolve) => setTimeout(resolve, 10))
}
if (!changed) throw new Error('same-name content change was not picked up')

await Promise.all(disposers.map((fn) => Promise.resolve(fn()).catch(() => {})))
fs.rmSync(temp, { recursive: true, force: true })
console.log(`PASS memory-primer worker; text()=${textMs.toFixed(2)}ms maxTimerGap=${maxGap.toFixed(0)}ms; content-change refresh ok`)
