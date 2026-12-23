// 回归：多帧大日志由 worker 解压时，主线程定时器仍能持续运行；ask/confirm/verify 语义不变。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync } from 'node:zlib'

const here = path.dirname(fileURLToPath(import.meta.url))
const temp = fs.mkdtempSync(path.join(here, '.tmp-worker-'))
process.env.DSH_HOME = temp

const SID = 'session-worker-test'
const WS = '--test-workspace--'
const logDir = path.join(temp, 'sessions', WS, SID)
fs.mkdirSync(logDir, { recursive: true })

const FRAMES = 5000
const frames = []
for (let i = 1; i <= FRAMES; i += 1) {
  const isUser = i % 2 === 1
  const text = (isUser ? '用户原话 ' : '助手回复 ') + String(i) + ' ' + '内容'.repeat(400)
  const line = JSON.stringify({
    type: isUser ? 'user/message' : 'assistant/message',
    seq: i,
    time: Date.now() - (FRAMES - i) * 1000,
    data: {
      source: { kind: isUser ? 'user' : 'assistant' },
      content: isUser ? [{ type: 'text', text }] : [],
    },
  }) + '\n'
  frames.push(zstdCompressSync(Buffer.from(line, 'utf8')))
}
fs.writeFileSync(path.join(logDir, 'session.v4.jsonl.zstd'), Buffer.concat(frames))

const mod = await import('../index.js')
const registered = new Map()
const disposers = []
mod.apply({
  tools: { register(def) { registered.set(def.name, def) } },
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
  },
})

let ticks = 0
const timer = setInterval(() => { ticks += 1 }, 5)
const started = performance.now()
const ask = await registered.get('quote_ask').execute({ nthFromEnd: 1 }, { agent: { id: SID } })
const elapsed = performance.now() - started
clearInterval(timer)

if (!ask.ok || !ask.confirmId) throw new Error('quote_ask failed: ' + JSON.stringify(ask))
const lastUserSeq = FRAMES - 1
if (!ask.preview.startsWith('用户原话 ' + lastUserSeq + ' ')) throw new Error('wrong target: ' + ask.preview)
if (elapsed >= 150 && ticks < 5) throw new Error(`main timer starved: elapsed=${elapsed} ticks=${ticks}`)
const confirm = await registered.get('quote_confirm').execute({ confirmId: ask.confirmId })
if (!confirm.ok || !/^[0-9a-f]{2}$/.test(confirm.token)) throw new Error('quote_confirm failed: ' + JSON.stringify(confirm))
const verify = await registered.get('quote_verify').execute({ token: confirm.token })
if (!verify.ok || !verify.valid || verify.seq !== lastUserSeq) throw new Error('quote_verify failed: ' + JSON.stringify(verify))

await Promise.all(disposers.map((fn) => Promise.resolve(fn()).catch(() => {})))
fs.rmSync(temp, { recursive: true, force: true })
console.log(`PASS worker hot path; elapsed=${elapsed.toFixed(0)}ms timerTicks=${ticks}; ask/confirm/verify ok`)
