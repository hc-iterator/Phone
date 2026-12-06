/** approval-router v0.2 自测：8 条。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = path.join(os.tmpdir(), `ar2-${Date.now()}`);
process.env.DSH_HOME = home;
fs.mkdirSync(path.join(home, 'session-settings'), { recursive: true });
fs.mkdirSync(path.join(home, 'user-quote'), { recursive: true });

const APPROVER = 'session-approver';
const MANAGER = 'session-manager';
const WORKER = 'session-worker';
const write = (sid, obj) => fs.writeFileSync(path.join(home, 'session-settings', `${sid}.json`), JSON.stringify(obj), 'utf8');
write(APPROVER, { identity: 'approver' });
write(MANAGER, { identity: 'manager' });
write(WORKER, { identity: 'worker' });
fs.writeFileSync(path.join(home, 'user-quote', 'tokens.json'), JSON.stringify({ tokens: { ab: { sessionId: 'human', seq: 1, preview: '原话' } } }), 'utf8');

const mod = await import('../index.js');
const keepAlive = setInterval(() => {}, 1000);
let pass = 0, fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS', n, extra); } else { fail++; console.log('FAIL', n, extra); } };

function makeCtx() {
  const cap = { handler: null, tools: new Map() };
  const ctx = {
    get: (n) => (n === 'settings' ? {} : (n === 'agents' ? { get: () => ({ followup: () => {} }) } : undefined)),
    effect: (fn) => fn(),
    on: (e, h) => { if (e === 'approval/request') cap.handler = h; return () => {}; },
    tools: { register: (t) => cap.tools.set(t.name, t) },
  };
  const orig = console.error; console.error = () => {}; mod.apply(ctx, { approverSession: APPROVER, managerSession: MANAGER, timeoutMs: 250 }); console.error = orig;
  return cap;
}
const AUDIT = path.join(home, 'approval-router', 'audit.jsonl');
const rows = () => fs.readFileSync(AUDIT, 'utf8').trim().split('\n').map(JSON.parse);

const c = makeCtx();

// 1 worker 无编号 → 拒
ok('1 worker 无编号被拒', await c.handler({ sessionId: WORKER, tool: 'shell' }, () => 'ask') === 'rejected');

// 2 编号无效 → 拒
const r2 = await c.handler({ sessionId: WORKER, tool: 'shell', reason: 'quote:ff' }, () => 'ask');
ok('2 编号无效被拒', r2 === 'rejected' && rows().some((x) => x.verifier === 'missing' && x.reason === 'quote-invalid'));

// 3 有效编号 → 转交，等审批员批准 → allowed-once
const p3 = c.handler({ sessionId: WORKER, tool: 'shell', reason: 'quote:ab' }, () => 'ask');
await new Promise((r) => setTimeout(r, 60));
const fwd = rows().filter((x) => x.outcome === 'forwarded').pop();
const d3 = await c.tools.get('approval_decide').execute({ id: fwd.id, decision: 'allow' }, { agent: { id: APPROVER } });
ok('3 有效编号转交并放行', d3.ok && (await p3) === 'allowed-once');

// 4 approver 自批
const r4 = await c.handler({ sessionId: APPROVER, tool: 'x' }, () => 'ask');
ok('4 approver 自批', r4 === 'allowed-once' && rows().some((x) => x.selfApproval === true && x.requester === APPROVER));

// 5 manager 自批
const r5 = await c.handler({ sessionId: MANAGER, tool: 'x' }, () => 'ask');
ok('5 manager 自批', r5 === 'allowed-once' && rows().some((x) => x.selfApproval === true && x.requester === MANAGER));

// 6 否决生效
const p6 = c.handler({ sessionId: WORKER, tool: 'shell', reason: 'quote:ab' }, () => 'ask');
await new Promise((r) => setTimeout(r, 60));
const f6 = rows().filter((x) => x.outcome === 'forwarded').pop();
const v6 = await c.tools.get('approval_veto').execute({ id: f6.id, reason: '不批准' }, { agent: { id: MANAGER } });
ok('6 否决立即生效', v6.ok && (await p6) === 'rejected' && rows().some((x) => x.outcome === 'vetoed' && x.vetoedBy === MANAGER));

// 7 超时拒绝
const p7 = c.handler({ sessionId: WORKER, tool: 'shell', reason: 'quote:ab' }, () => 'ask');
ok('7 超时拒绝', (await p7) === 'rejected' && rows().some((x) => x.outcome === 'timeout'));

// 8 台账字段齐全
const need = ['at', 'id', 'requester', 'identity', 'tool', 'target', 'quote', 'verifier', 'approver', 'decidedBy', 'vetoedBy', 'outcome'];
const last = rows().pop();
ok('8 台账字段齐全', need.every((k) => k in last) || rows().every((r) => need.every((k) => k in r)), JSON.stringify(Object.keys(last)));

clearInterval(keepAlive);
const total = pass + fail;
console.log(`\nRESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
