// 回归：另一个连接持锁 900ms 时，mem_event 的 busy_timeout 等待发生在 worker，主线程计时器仍跳动。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

const here = path.dirname(fileURLToPath(import.meta.url))
const temp = fs.mkdtempSync(path.join(here, '.tmp-worker-'))
process.env.DSH_HOME = temp

const mod = await import('../index.js')
const tools = new Map()
const disposers = []
mod.apply({
  tools: { register(def) { tools.set(def.name, def); return () => {} } },
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
})
if (typeof tools.get('mem_who').execute !== 'function') throw new Error('mem tools not registered')

// 第一次调用让 worker 建库、建表。
const warm = await tools.get('mem_who').execute({}, { agent: { id: 's-warm' } })
if (!warm.ok) throw new Error('warmup failed: ' + JSON.stringify(warm))

const dbfile = path.join(temp, 'projectdb', 'project.db')
const lock = new Worker([
  "const { parentPort, workerData } = require('node:worker_threads');",
  "const { DatabaseSync } = require('node:sqlite');",
  "const db = new DatabaseSync(workerData.file);",
  "db.exec('PRAGMA busy_timeout = 0');",
  "db.exec('BEGIN IMMEDIATE');",
  "db.prepare('INSERT INTO events(kind,subject,summary,at,created_at) VALUES(?,?,?,?,?)').run('todo','lock-holder','held',Date.now(),Date.now());",
  "parentPort.postMessage('locked');",
  "setTimeout(() => { db.exec('COMMIT'); db.close(); parentPort.postMessage('released'); }, workerData.holdMs);",
].join('\n'), { eval: true, workerData: { file: dbfile, holdMs: 900 } })
await new Promise((resolve, reject) => {
  lock.on('message', (m) => { if (m === 'locked') resolve(); })
  lock.on('error', reject)
})

let ticks = 0
const timer = setInterval(() => { ticks += 1 }, 5)
const started = performance.now()
const wrote = await tools.get('mem_event').execute({ kind: 'milestone', subject: 'worker 回归', summary: '锁等待不在主线程' }, { agent: { id: 's-test' } })
const elapsed = performance.now() - started
clearInterval(timer)
if (!wrote.ok) throw new Error('mem_event failed: ' + JSON.stringify(wrote))
if (elapsed < 500) throw new Error(`lock was not exercised, elapsed=${elapsed}`)
if (ticks < 20) throw new Error(`main timer starved during lock wait: elapsed=${elapsed} ticks=${ticks}`)

const timeline = await tools.get('mem_timeline').execute({ kind: 'milestone', limit: 5 }, { agent: { id: 's-test' } })
if (!timeline.ok || !timeline.text.includes('worker 回归')) throw new Error('timeline failed: ' + JSON.stringify(timeline))

await Promise.all(disposers.map((fn) => Promise.resolve(fn()).catch(() => {})))
await lock.terminate()
fs.rmSync(temp, { recursive: true, force: true })
console.log(`PASS memdb sqlite worker; lock wait=${elapsed.toFixed(0)}ms mainTimerTicks=${ticks}`)
