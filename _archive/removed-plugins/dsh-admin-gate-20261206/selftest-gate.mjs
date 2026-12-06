// 闸门反转自测：自批留痕 / 一票否决 / 已消费不可追砍
// 用临时 DSH_HOME，绝不碰真实台账
import fs from 'node:fs'
import path from 'node:path'

const tmp = path.join(process.env.TEMP || '.', `gate-selftest-${Date.now()}`)
fs.mkdirSync(path.join(tmp, 'gate'), { recursive: true })
process.env.DSH_HOME = tmp

const gate = await import('./lib/gate.js')

let pass = 0
let fail = 0
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name} ${detail}`) }
}

const A = 'session-approver'
const B = 'session-supervisor'

// 1) 自批：发起者 == 审批人，台账必须记 selfApproval: true
const r1 = gate.request({ actor: A, op: 'shell.destructive', reason: '自批测试', approver: A })
check('request 成功', r1.ok && !!r1.id, JSON.stringify(r1))
const d1 = gate.decide({ id: r1.id, decision: 'approve', decider: A, reason: '我自己批' })
check('自批被允许（不再拦）', d1.ok && d1.status === 'approved', JSON.stringify(d1))
const ledger = fs.readFileSync(path.join(tmp, 'gate', 'approvals.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
const selfLine = ledger.find(l => l.decision === 'approved' && l.decider === A)
check('台账记 selfApproval=true', !!selfLine && selfLine.selfApproval === true, JSON.stringify(selfLine))

// 2) 一票否决：已批准未执行 → 可被否
const r2 = gate.request({ actor: A, op: 'shell.destructive', reason: '否决测试', approver: A })
gate.decide({ id: r2.id, decision: 'approve', decider: A, reason: '先批' })
const v = gate.veto({ id: r2.id, decider: B, reason: '我认为不该干' })
check('否决成功', v.ok && v.status === 'denied', JSON.stringify(v))
const after = gate.readPending()[r2.id]
check('否决后状态为 denied', after.status === 'denied' && after.vetoedBy === B)
const auth = gate.authorizationFor({ agentId: A, op: 'shell.destructive', token: r2.id })
check('否决后 gate_ok 失效', auth.ok === false, JSON.stringify(auth))

// 3) 已消费不可追砍
const r3 = gate.request({ actor: A, op: 'shell.destructive', reason: '追砍测试', approver: A })
gate.decide({ id: r3.id, decision: 'approve', decider: A, reason: '批' })
gate.consume(r3.id)
const v3 = gate.veto({ id: r3.id, decider: B, reason: '事后想否' })
check('已执行不可追砍', v3.ok === false, JSON.stringify(v3))

// 4) 未批准（pending）不可被否决
const r4 = gate.request({ actor: A, op: 'shell.destructive', reason: 'pending 否决', approver: A })
const v4 = gate.veto({ id: r4.id, decider: B, reason: '抢跑' })
check('pending 状态不能否决', v4.ok === false, JSON.stringify(v4))

// 5) 正常批准（非自批）仍记 selfApproval=false
const r5 = gate.request({ actor: B, op: 'shell.destructive', reason: '他人批', approver: A })
gate.decide({ id: r5.id, decision: 'approve', decider: A, reason: '我来批' })
const line5 = fs.readFileSync(path.join(tmp, 'gate', 'approvals.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(l => l.decider === A && l.actor === B).pop()
check('非自批记 selfApproval=false', !!line5 && line5.selfApproval === false, JSON.stringify(line5))

console.log(`\n结果：${pass} 过 / ${fail} 败`)
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(fail === 0 ? 0 : 1)
