/**
 * dsh-user-quote · 用户语言库
 *
 * 目标：任何 Agent 想证明"用户确实说过这句话"，只能走这里。
 *
 * 规则（用户 2026-11-19 定）：
 *  1. Agent **不许转述**用户的话。它只能问"倒数第几句用户消息"。
 *  2. 库**自己**去会话日志里取那一条的原文，把**前 N 个字**回给 Agent 让它确认位置对不对。
 *  3. 确认后发一个**两位十六进制**的 token，按时间自动循环（256 个一循环，旧的失效）。
 *  4. 任何 Agent 拿 token 来查，库重新读日志复核：确有其事 → 认证通过；否则作废。
 *
 * 核心约束：**只认会话日志里 source.kind === 'user' 的 user/message**，即真人发出的消息；
 * Agent 之间的转发（agent-message）一律不算。库不接受任何"文本作为证据"的输入。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { zstdDecompressSync } from 'node:zlib'
import { Worker } from 'node:worker_threads'

const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '.', '.dsh')
const WORK_DIR = path.join(DSH_HOME, 'user-quote')
const TOKENS_FILE = path.join(WORK_DIR, 'tokens.json')
const PENDING_FILE = path.join(WORK_DIR, 'pending.json')
const LOG_FILE = path.join(WORK_DIR, 'quote.log')

/** 回给 Agent 的确认字数。只够它认位置，不够它冒充全文。 */
const PREVIEW_CHARS = 20
/** 确认号的有效期：过期就得重新问。 */
const PENDING_TTL_MS = 5 * 60 * 1000
/** token 循环长度：两位十六进制 = 256。 */
const TOKEN_MOD = 256

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

// ── 小工具 ────────────────────────────────────────────────────────────

function log(line) {
  try {
    fs.mkdirSync(WORK_DIR, { recursive: true })
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch { /* 日志写不进去不影响主流程 */ }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(WORK_DIR, { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch (err) { log(`writeJson failed: ${err.message}`) }
}

function sha(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

// ── 会话日志读取（多帧 zstd）─────────────────────────────────────────

function splitFrames(buf) {
  const cuts = []
  let i = buf.indexOf(MAGIC, 0)
  while (i !== -1) { cuts.push(i); i = buf.indexOf(MAGIC, i + 4) }
  if (cuts.length === 0) return [buf]
  const frames = []
  for (let k = 0; k < cuts.length; k++) {
    frames.push(buf.subarray(cuts[k], k + 1 < cuts.length ? cuts[k + 1] : buf.length))
  }
  return frames
}

function decodeAll(file) {
  const buf = fs.readFileSync(file)
  let text = ''
  for (const f of splitFrames(buf)) {
    try { text += zstdDecompressSync(f).toString('utf8') } catch { /* 半帧跳过 */ }
  }
  return text
}

/** 在所有 workspace 目录里找这个会话的日志文件。 */
function findSessionFile(sessionId) {
  const root = path.join(DSH_HOME, 'sessions')
  let workspaces = []
  try { workspaces = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()) } catch { return '' }
  for (const ws of workspaces) {
    const f = path.join(root, ws.name, sessionId, 'session.v4.jsonl.zstd')
    if (fs.existsSync(f)) return f
  }
  return ''
}

/**
 * 读出该会话里**真人**发出的全部消息，按 seq 升序。
 * 只认 data.source.kind === 'user'；转发、系统消息、工具结果都不算。
 */
function readUserMessages(file) {
  const text = decodeAll(file)
  const out = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (o.type !== 'user/message') continue
    const kind = o?.data?.source?.kind
    if (kind !== 'user') continue
    const parts = Array.isArray(o?.data?.content) ? o.data.content : []
    const body = parts.filter(p => p && p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n')
    if (!body.trim()) continue
    out.push({ seq: Number(o.seq), time: Number(o.time) || 0, text: body })
  }
  out.sort((a, b) => a.seq - b.seq)
  return out
}

// ── 确认号（只发前 N 字，不给 token）────────────────────────────────

function prunePending() {
  const p = readJson(PENDING_FILE, {})
  const now = Date.now()
  let changed = false
  for (const [k, v] of Object.entries(p)) {
    if (!v || now - v.at > PENDING_TTL_MS) { delete p[k]; changed = true }
  }
  if (changed) writeJson(PENDING_FILE, p)
  return p
}

// ── token（两位十六进制，按时间循环）────────────────────────────────

function issueToken(sessionId, seq, text) {
  const st = readJson(TOKENS_FILE, { counter: 0, tokens: {} })
  st.counter = (Number(st.counter) || 0) + 1
  const token = (st.counter % TOKEN_MOD).toString(16).padStart(2, '0')
  st.tokens[token] = {
    sessionId,
    seq,
    hash: sha(text),
    preview: text.slice(0, PREVIEW_CHARS),
    issuedAt: new Date().toISOString(),
    serial: st.counter,
  }
  writeJson(TOKENS_FILE, st)
  return token
}

function lookupToken(token) {
  const st = readJson(TOKENS_FILE, { counter: 0, tokens: {} })
  return st.tokens[String(token || '').trim()] || null
}

// ── 工具 ──────────────────────────────────────────────────────────────

const OUTPUT = () => ({
  schema: { type: 'object', additionalProperties: true },
  render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
})

export const name = 'user-quote'
export const inject = ['tools']

// 测试用导出（selftest.mjs 直接调用，不走 ctx）
export { findSessionFile, readUserMessages, issueToken, lookupToken, PREVIEW_CHARS }

export function applyLegacy(ctx) {
  log('apply: user-quote 启动')

  const defAsk = {
    name: 'quote_ask',
    description: '用户语言库：只问“你要倒数第几句用户消息”，库自己去日志取原文，回前 20 个字供确认。不接受任何转述文本。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        nthFromEnd: { type: 'number', description: '倒数第几句真人用户消息（1 = 最新一条）。与 startsWith 二选一。' },
        startsWith: { type: 'string', description: '可选：按开头文字定位（从最新往旧找第一条开头匹配的真人消息），省得数第几句。' },
        sessionId: { type: 'string', description: '可选。取哪个会话的证据；省略 = 当前会话。' },
      },
      required: [],
    },
    output: OUTPUT(),
    async execute(args, exec) {
      const actor = String((exec?.agent?.id) || '')
      const sessionId = String(args?.sessionId || actor || '')
      const prefix = typeof args?.startsWith === 'string' ? args.startsWith.trim() : ''
      const n = Math.floor(Number(args?.nthFromEnd))
      if (!prefix && (!n || n < 1)) return { ok: false, text: 'nthFromEnd 必须是 ≥1 的整数，或改用 startsWith 按开头定位' }
      if (!sessionId) return { ok: false, text: '拿不到会话 id' }

      const file = findSessionFile(sessionId)
      if (!file) return { ok: false, text: `找不到会话日志：${sessionId}` }

      const msgs = readUserMessages(file)
      if (msgs.length === 0) return { ok: false, text: '这个会话里没有真人消息' }

      // 2026-11-21：加 startsWith —— 用户实测“数第几句”太慢（连试 7 次才对上）。
      let target = null
      let matchedNth = n
      if (prefix) {
        for (let i = msgs.length - 1; i >= 0; i -= 1) {
          if (msgs[i].text.trim().startsWith(prefix)) {
            target = msgs[i]
            matchedNth = msgs.length - i
            break
          }
        }
        if (!target) return { ok: false, text: `没有开头为「${prefix.slice(0, 20)}」的真人消息` }
      } else {
        if (n > msgs.length) return { ok: false, text: `这个会话只有 ${msgs.length} 条真人消息，倒数第 ${n} 句不存在` }
        target = msgs[msgs.length - n]
      }
      const confirmId = `q_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
      const pending = prunePending()
      pending[confirmId] = {
        sessionId,
        seq: target.seq,
        hash: sha(target.text),
        preview: target.text.slice(0, PREVIEW_CHARS),
        at: Date.now(),
      }
      writeJson(PENDING_FILE, pending)

      log(`ask: ${actor} 取 ${sessionId} 倒数第 ${matchedNth} 句 seq=${target.seq} -> ${confirmId}`)
      return {
        ok: true,
        confirmId,
        seq: target.seq,
        preview: target.text.slice(0, PREVIEW_CHARS),
        text: `倒数第 ${matchedNth} 句（seq=${target.seq}）开头是：「${target.text.slice(0, PREVIEW_CHARS)}」。位置对就调 quote_confirm("${confirmId}") 领 token；不对就换句数重问。`,
      }
    },
  }

  const defConfirm = {
    name: 'quote_confirm',
    description: '确认“倒数第几句”的位置正确后，领取一个两位十六进制的短 token（按时间循环，旧 token 会被覆盖）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { confirmId: { type: 'string', description: 'quote_ask 返回的确认号。' } },
      required: ['confirmId'],
    },
    output: OUTPUT(),
    async execute(args) {
      const confirmId = String(args?.confirmId || '').trim()
      if (!confirmId) return { ok: false, text: 'confirmId 不能为空' }
      const pending = prunePending()
      const item = pending[confirmId]
      if (!item) return { ok: false, text: '确认号不存在或已过期（5 分钟），请重新 quote_ask' }
      delete pending[confirmId]
      writeJson(PENDING_FILE, pending)

      // 发 token 前再核一次：日志里确实还有这条，且内容没变
      const file = findSessionFile(item.sessionId)
      if (!file) return { ok: false, text: '会话日志不见了，拒绝发 token' }
      const msgs = readUserMessages(file)
      const hit = msgs.find(m => m.seq === item.seq)
      if (!hit) return { ok: false, text: '日志里找不到该条消息，拒绝发 token' }
      if (sha(hit.text) !== item.hash) return { ok: false, text: '该条内容与确认时不一致，拒绝发 token' }

      const token = issueToken(item.sessionId, item.seq, hit.text)
      log(`confirm: ${confirmId} -> token=${token} seq=${item.seq}`)
      return {
        ok: true,
        token,
        seq: item.seq,
        preview: item.preview,
        text: `token = ${token}（两位十六进制，按时间循环）。凭它可向任何 Agent 证明：${item.sessionId} 的 seq=${item.seq} 确有一条真人消息，开头「${item.preview}」。`,
      }
    },
  }

  const defVerify = {
    name: 'quote_verify',
    description: '用 token 查证：这条用户消息是不是真的存在。库会重新读会话日志复核，而不是信 token 本身。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        token: { type: 'string', description: 'quote_confirm 发出的 token。' },
        full: { type: 'boolean', description: '要全文时才传 true。默认只回指纹（前 40 字 + 后 40 字 + 总字数 + 全文哈希），避免把用户原话整段外流。' },
      },
      required: ['token'],
    },
    output: OUTPUT(),
    async execute(args) {
      const token = String(args?.token || '').trim()
      const rec = lookupToken(token)
      if (!rec) return { ok: false, valid: false, text: `token「${token}」查不到（可能已被循环覆盖或从未签发）` }

      const file = findSessionFile(rec.sessionId)
      if (!file) return { ok: false, valid: false, text: '原会话日志已不存在，无法复核' }
      const msgs = readUserMessages(file)
      const hit = msgs.find(m => m.seq === rec.seq)
      if (!hit) return { ok: false, valid: false, text: `会话 ${rec.sessionId} 里已找不到 seq=${rec.seq} 的消息` }
      if (sha(hit.text) !== rec.hash) return { ok: false, valid: false, text: '内容与签发时不一致，token 作废' }

      const len = hit.text.length
      const head = hit.text.slice(0, 40)
      const tail = len > 40 ? hit.text.slice(-40) : ''
      const hash16 = rec.hash.slice(0, 16)

      // 用户规则（2026-11-21）：**只有 Agent 明确要全文时才给全文**，默认只给指纹。
      if (args?.full === true) {
        log(`verify: token=${token} ok seq=${rec.seq} full=true`)
        return {
          ok: true, valid: true, sessionId: rec.sessionId, seq: rec.seq,
          issuedAt: rec.issuedAt, length: len, hash16, preview: head, tail, full: hit.text,
          text: `确有其事：${rec.sessionId} 的 seq=${rec.seq} 有真人消息（${len} 字，hash ${hash16}），签发于 ${rec.issuedAt}。\n\n── 原文全文 ──\n${hit.text}`,
        }
      }

      log(`verify: token=${token} ok seq=${rec.seq} fingerprint-only`)
      return {
        ok: true, valid: true, sessionId: rec.sessionId, seq: rec.seq,
        issuedAt: rec.issuedAt, length: len, hash16, preview: head, tail,
        text: `确有其事：${rec.sessionId} 的 seq=${rec.seq} 有真人消息，共 **${len} 字**，开头「${head}」${tail ? `，结尾「${tail}」` : ''}，全文哈希 ${hash16}，签发于 ${rec.issuedAt}。\n要全文请再调一次并传 full:true。`,
      }
    },
  }

  for (const def of [defAsk, defConfirm, defVerify]) {
    ctx.effect(() => ctx.tools.register(def), `dsh-user-quote: ${def.name}`)
  }
  log('apply: tools registered = quote_ask,quote_confirm,quote_verify')
}

/**
 * 持久 worker RPC。会话日志扫描、整包 zstd 解压、JSON 解析、排序和
 * tokens/pending 文件读写全部在 worker 线程；主线程只等 Promise。
 * worker 的消息处理本身是串行的，所以并发工具调用不会互相踩 tokens.json。
 */
function createQuoteWorker() {
  let worker = null
  let seq = 0
  const pending = new Map()

  const failAll = (err) => {
    const error = err instanceof Error ? err : new Error(String(err || 'quote worker stopped'))
    for (const p of pending.values()) p.reject(error)
    pending.clear()
  }

  function ensure() {
    if (worker) return worker
    worker = new Worker(new URL('./lib/worker.js', import.meta.url))
    worker.on('message', (msg) => {
      const p = pending.get(msg && msg.id)
      if (!p) return
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error))
      else p.resolve(msg.result)
    })
    worker.on('error', (err) => { failAll(err); worker = null })
    worker.on('exit', (code) => {
      failAll(new Error(`quote worker exited ${code}`))
      worker = null
    })
    return worker
  }

  return {
    call(op, args, actor) {
      const target = ensure()
      const id = ++seq
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        try { target.postMessage({ id, op, args, actor }) }
        catch (err) { pending.delete(id); reject(err) }
      })
    },
    dispose() {
      const w = worker
      worker = null
      failAll(new Error('quote worker disposed'))
      return w ? w.terminate() : Promise.resolve()
    },
  }
}

export function apply(ctx) {
  const runtime = createQuoteWorker()
  const defs = [
    {
      name: 'quote_ask',
      description: '用户语言库：只问“你要倒数第几句用户消息”，库自己去日志取原文，回前 20 个字供确认。不接受任何转述文本。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          nthFromEnd: { type: 'number', description: '倒数第几句真人用户消息（1 = 最新一条）。与 startsWith 二选一。' },
          startsWith: { type: 'string', description: '可选：按开头文字定位（从最新往旧找第一条开头匹配的真人消息），省得数第几句。' },
          sessionId: { type: 'string', description: '可选：取哪个会话的证据；省略 = 当前会话。' },
        },
        required: [],
      },
      output: OUTPUT(),
      async execute(args, exec) { return runtime.call('ask', args || {}, String((exec?.agent?.id) || '')) },
    },
    {
      name: 'quote_confirm',
      description: '确认“倒数第几句”的位置正确后，领取一个两位十六进制的短 token（按时间循环，旧 token 会被覆盖）。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { confirmId: { type: 'string', description: 'quote_ask 返回的确认号。' } },
        required: ['confirmId'],
      },
      output: OUTPUT(),
      async execute(args) { return runtime.call('confirm', args || {}, '') },
    },
    {
      name: 'quote_verify',
      description: '用 token 查证：这条用户消息是不是真的存在。库会重新读会话日志复核，而不是信 token 本身。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          token: { type: 'string', description: 'quote_confirm 发出的 token。' },
          full: { type: 'boolean', description: '要全文时才传 true。默认只回指纹（前 40 字 + 后 40 字 + 总字数 + 全文哈希），避免把用户原话整段外流。' },
        },
        required: ['token'],
      },
      output: OUTPUT(),
      async execute(args) { return runtime.call('verify', args || {}, '') },
    },
  ]
  for (const def of defs) {
    ctx.effect(() => ctx.tools.register(def), `dsh-user-quote: ${def.name}`)
  }
  ctx.effect(() => () => runtime.dispose(), 'dsh-user-quote: blocking io worker')
  void runtime.call('boot', {}, '').catch(() => {})
}
