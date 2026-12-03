// 空草稿会话取证：zstd 多帧解压 + 统计创建时间分布
// 用法：node forensics_sessions.mjs > forensic_out.json
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { join, basename } from 'node:path'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function splitFrames(buf) {
  const cuts = []
  let i = buf.indexOf(MAGIC, 0)
  while (i !== -1) { cuts.push(i); i = buf.indexOf(MAGIC, i + 4) }
  if (cuts.length === 0) return [buf]
  const frames = []
  for (let k = 0; k < cuts.length; k++) {
    const start = cuts[k]
    const end = k + 1 < cuts.length ? cuts[k + 1] : buf.length
    frames.push(buf.subarray(start, end))
  }
  return frames
}

function decodeAll(buf) {
  const out = []
  for (const f of splitFrames(buf)) {
    try { out.push(zstdDecompressSync(f).toString('utf8')) } catch { /* 不是完整帧 */ }
  }
  return out.join('')
}

function walk(dir, depth = 0) {
  let out = []
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory() && depth < 4) out = out.concat(walk(p, depth + 1))
    else if (e.isFile() && e.name.endsWith('.zstd')) out.push(p)
  }
  return out
}

function summarize(file) {
  let buf
  try { buf = readFileSync(file) } catch { return null }
  let text
  try { text = decodeAll(buf) } catch { return null }
  const lines = text.split('\n').filter(x => x.trim())
  let header = null
  const types = {}
  for (const line of lines) {
    let o
    try { o = JSON.parse(line) } catch { continue }
    const t = o.type ?? 'unknown'
    types[t] = (types[t] ?? 0) + 1
    if (!header && t === 'session') header = o
  }
  const msgs = (types['user/message'] ?? 0) + (types['assistant/message'] ?? 0)
  return { file, bytes: statSync(file).size, events: lines.length, msgs, createdAt: header?.createdAt ?? null,
           id: header?.id ?? basename(file, '.zstd'), cwd: header?.cwd ?? null, types }
}

function hourOf(ms) {
  if (!ms) return 'unknown'
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}`
}

const SESS = 'C:/固态盘秘钥/.dsh/sessions'
const TRASH = 'C:/固态盘秘钥/.dsh/trash'

const live = walk(SESS).map(summarize).filter(Boolean)
const trashed = walk(TRASH).map(summarize).filter(Boolean)

const stats = arr => ({
  n: arr.length,
  empty: arr.filter(r => r.msgs === 0).length,
  eventsTop: Object.entries(arr.reduce((a, r) => { for (const k of Object.keys(r.types)) a[k] = (a[k] ?? 0) + 1; return a }, {}))
    .sort((a, b) => b[1] - a[1]).slice(0, 12),
})

const hourHist = arr => {
  const h = {}
  for (const r of arr) h[hourOf(r.createdAt)] = (h[hourOf(r.createdAt)] ?? 0) + 1
  return h
}

const out = {
  live: { ...stats(live), byHour: hourHist(live), sampleEmpty: live.filter(r => r.msgs === 0).slice(0, 3) },
  trash: { ...stats(trashed), byHour: hourHist(trashed), sampleEmpty: trashed.filter(r => r.msgs === 0).slice(0, 3) },
}
process.stdout.write(JSON.stringify(out, null, 1))
