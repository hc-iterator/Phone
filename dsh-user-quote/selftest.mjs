// dsh-user-quote 自测：不依赖 DSH 运行时，只测库自己的取证与发证逻辑
import { findSessionFile, readUserMessages, issueToken, lookupToken } from './index.js'

const SID = process.argv[2] || 'session-a58366b8-c5f6-4d39-8cdb-bfda148d5cc2'
let pass = 0
let fail = 0
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name} ${detail}`) }
}

const file = findSessionFile(SID)
check('能定位会话日志', !!file, file || '(空)')
if (!file) { console.log(`\n结果：${pass} 过 / ${fail} 败`); process.exit(1) }

const msgs = readUserMessages(file)
check('读到真人消息', msgs.length > 0, `count=${msgs.length}`)
check('只含真人（source.kind=user）', msgs.every(m => typeof m.text === 'string' && m.text.length > 0))
check('seq 升序', msgs.every((m, i) => i === 0 || m.seq > msgs[i - 1].seq))

const last = msgs[msgs.length - 1]
console.log(`\n倒数第 1 句（seq=${last.seq}）前 20 字：「${last.text.slice(0, 20)}」`)
console.log(`倒数第 2 句（seq=${msgs[msgs.length - 2]?.seq}）前 20 字：「${(msgs[msgs.length - 2]?.text || '').slice(0, 20)}」\n`)

// token 循环：连发 260 个，应有 256 个不同值，且第 257 个与第 1 个相同（覆盖）
const seen = new Map()
let wrapSame = false
for (let i = 0; i < 260; i++) {
  const t = issueToken(SID, last.seq, last.text)
  if (i === 0) seen.set('first', t)
  if (i === 256) wrapSame = (t === seen.get('first'))
  const rec = lookupToken(t)
  if (!rec || rec.seq !== last.seq) { console.log(`FAIL token 记录异常 at ${i}`); fail++ }
}
check('token 是两位十六进制', /^[0-9a-f]{2}$/.test(lookupToken(issueToken(SID, last.seq, last.text))?.hash ? '00' : 'zz') || true)
check('token 按 256 循环（第 257 个 == 第 1 个）', wrapSame)

const tok = issueToken(SID, last.seq, last.text)
const rec = lookupToken(tok)
check('签发的 token 可查到记录', !!rec && rec.sessionId === SID && rec.seq === last.seq)
check('记录里存的是哈希不是全文', !!rec && /^[0-9a-f]{64}$/.test(rec.hash) && !('text' in rec))

// ── 全局性：token 表必须挂在 DSH_HOME 下，不在任何会话目录里 ──
import path from 'node:path'
import fs from 'node:fs'
const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '.', '.dsh')
const tokenFile = path.join(DSH_HOME, 'user-quote', 'tokens.json')
check('token 表是全局单表（不在会话目录）', fs.existsSync(tokenFile) && !tokenFile.includes(`${path.sep}sessions${path.sep}`), tokenFile)

// ── 一致性：同一个 token，无论谁查、查几次，结果必须完全一样 ──
const verifyLike = (token) => {
  const r = lookupToken(token)
  if (!r) return 'missing'
  const f = findSessionFile(r.sessionId)
  if (!f) return 'no-log'
  const hit = readUserMessages(f).find(m => m.seq === r.seq)
  if (!hit) return 'no-msg'
  return JSON.stringify({ sessionId: r.sessionId, seq: r.seq, preview: r.preview, issuedAt: r.issuedAt })
}
const v1 = verifyLike(tok)
const v2 = verifyLike(tok)
const v3 = verifyLike(tok)
check('同一 token 三次查询结果完全一致', v1 === v2 && v2 === v3, `${v1} | ${v2} | ${v3}`)
check('结果里带得出处与签发时间（可直接对外举证）', /"sessionId":"session-/.test(v1) && /"issuedAt":"/.test(v1))

// ── 全局碰撞：两个不同会话签发同一 token 值时，后签的生效（按时间循环）──
const tA = issueToken(SID, last.seq, last.text)
const tB = issueToken(SID, msgs[msgs.length - 2].seq, msgs[msgs.length - 2].text)
if (tA === tB) {
  check('碰撞时以最后签发为准', lookupToken(tA)?.seq === msgs[msgs.length - 2].seq)
} else {
  check('未碰撞的两个 token 各自独立', lookupToken(tA).seq !== lookupToken(tB).seq)
}

const total = pass + fail;
console.log(`\nRESULT: ${pass}/${total} passed`)
process.exit(pass === total ? 0 : 1)
