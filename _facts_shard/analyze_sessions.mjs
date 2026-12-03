// 会话日志体检：解压 session.v4.jsonl.zstd，统计事件类型，找出"只有头+策略、没有消息"的空草稿
// 用法：node analyze_sessions.mjs > out.json
import { readdirSync, statSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { join } from 'node:path'

const ROOT = 'C:/固态盘秘钥/.dsh/sessions'

function walk(dir, depth = 0) {
  let out = []
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (depth < 3) out = out.concat(walk(p, depth + 1))
    } else if (e.name.endsWith('.zstd')) {
      out.push(p)
    }
  }
  return out
}

const files = walk(ROOT)
const sessions = []
for (const p of files) {
  let text = ''
  try { text = zstdDecompressSync(statSync(p).size ? require_read(p) : Buffer.alloc(0)) } catch (e) {
    // node:fs not imported as require; use dynamic read
  }
  // 用 fs.readFileSync 重读（上面只是占位）
  sessions.push(p)
}

// 上面写法太绕，重新实现
import { readFileSync } from 'node:fs'
const rows = []
for (const p of walk(ROOT)) {
  let buf
  try { buf = readFileSync(p) } catch { continue }
  let text
  try { text = zstdDecompressSync(buf).toString('utf8') } catch { continue }
  const lines = text.split('\n').filter(x => x.trim())
  const types = {}
  let header = null
  for (const line of lines) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }
    const t = obj.type ?? obj.event ?? 'unknown'
    types[t] = (types[t] ?? 0) + 1
    if (header === null && (t === 'session/header' || obj.header)) header = obj
  }
  const msg = (types['user/message'] ?? 0) + (types['assistant/message'] ?? 0)
  const parts = p.split('/')
  const ws = parts[parts.length - 3]
  const sid = parts[parts.length - 2]
  const mtime = statSync(p).mtimeMs
  const created = header?.time ?? header?.at ?? header?.session?.createdAt ?? null
  rows.push({ ws, sid, bytes: statSync(p).size, events: lines.length, msg, types,
              mtime: new Date(mtime).toISOString(), created: created ? new Date(created).toISOString() : null })
}

const empty = rows.filter(r => r.msg === 0)
const byHour = {}
for (const r of empty) {
  const h = r.created ? r.created.slice(0, 13) : r.mtime.slice(0, 13)
  byHour[h] = (byHour[h] ?? 0) + 1
}
process.stdout.write(JSON.stringify({
  totalFiles: rows.length,
  emptyDrafts: empty.length,
  byWs: rows.reduce((a, r) => (a[r.ws] = (a[r.ws] ?? 0) + 1, a), {}),
  emptyByWs: empty.reduce((a, r) => (a[r.ws] = (a[r.ws] ?? 0) + 1, a), {}),
  emptyByHour: byHour,
  sampleEmpty: empty.slice(0, 5),
  sampleTypes: rows.slice(0, 3).map(r => ({ sid: r.sid, events: r.events, msg: r.msg, types: r.types })),
}, null, 1))
