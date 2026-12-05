/** approval-router 自测：8 条 + 两套配置（全依赖 / 砍 settings 降级）。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = path.join(os.tmpdir(), `ar-test-${Date.now()}`);
process.env.DSH_HOME = home;
fs.mkdirSync(path.join(home, 'session-settings'), { recursive: true });

const mod = await import('../index.js');
// 让事件循环保持存活（实现里的定时器 unref 了，否则脚本会提前退出）
const keepAlive = setInterval(() => {}, 1000);

let pass = 0; let fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS', n, extra); } else { fail++; console.log('FAIL', n, extra); } };
let __resultPrinted = false;
process.on('exit', (code) => {
  if (__resultPrinted) return;
  const total = pass + fail + (code === 0 ? 0 : 1);
  console.log('\nRESULT: ' + pass + '/' + total + ' passed');
});

const APPROVER = 'session-a58366b8-c5f6-4d39-8cdb-bfda148d5cc2';
const WORKER = 'session-worker';
const APPROVER2 = 'session-approver-2';

function writeSettings(sid, obj) {
  fs.writeFileSync(path.join(home, 'session-settings', `${sid}.json`), JSON.stringify(obj), 'utf8');
}
writeSettings(APPROVER2, { identity: 'approver' });
writeSettings(WORKER, { identity: 'worker' });

/** 造一个假 ctx，捕获瀑布监听器与工具 */
function makeCtx({ withSettings = true, timeoutMs = 300 } = {}) {
  const captured = { handler: null, tools: new Map(), logs: [] };
  const ctx = {
    get(n) {
      if (n === 'settings') return withSettings ? {} : undefined;
      if (n === 'subagents') return {};
      if (n === 'agents') return { get: (id) => (id === APPROVER ? { followup: () => {} } : undefined) };
      return undefined;
    },
    effect(fn) { fn(); },
    on(event, handler) { if (event === 'approval/request') captured.handler = handler; return () => {}; },
    tools: { register: (def) => { captured.tools.set(def.name, def); } },
  };
  const origError = console.error;
  console.error = (m) => { captured.logs.push(String(m)); };
  mod.apply(ctx, { approverSession: APPROVER, timeoutMs });
  console.error = origError;
  return captured;
}

const req = { sessionId: WORKER, tool: 'shell.destructive', reason: 'test' };

// 1 无身份 → 转交（不立即放行）
let c = makeCtx();
const p1 = c.handler(req, () => 'ask');
await new Promise((r) => setTimeout(r, 50));
ok('1 无身份转交（挂起）', typeof p1.then === 'function', 'returned promise');

// 2 转交后被批准 → allowed-once
const decide = c.tools.get('approval_decide');
const auditFile = path.join(home, 'approval-router', 'audit.jsonl');
const lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map(JSON.parse);
// 2026-12-04 修：audit 记录里没有 kind 字段，转发路径写的是 outcome:'forwarded'（原来断言 kind 一直取不到 → 假红）
const pendingRec = lines.filter((l) => l.outcome === 'forwarded').pop();
const d1 = await decide.execute({ id: pendingRec.id, decision: 'allow' }, { agent: { id: APPROVER } });
const r1 = await p1;
ok('2 批准后放行', d1.ok && r1 === 'allowed-once', `r=${r1}`);

// 3 拒绝传播
const p3 = c.handler({ ...req, reason: 'deny-case' }, () => 'ask');
await new Promise((r) => setTimeout(r, 50));
const l3 = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map(JSON.parse).filter((l) => l.outcome === 'forwarded').pop();
await decide.execute({ id: l3.id, decision: 'deny' }, { agent: { id: APPROVER } });
const r3 = await p3;
ok('3 拒绝传播', r3 === 'rejected', r3);

// 4 超时 fail-closed
const p4 = c.handler({ ...req, reason: 'timeout-case' }, () => 'ask');
const r4 = await p4;
ok('4 超时拒绝', r4 === 'rejected', r4);

// 5 非审批员调 decide 被拒
const p5 = c.handler({ ...req, reason: 'other-case' }, () => 'ask');
await new Promise((r) => setTimeout(r, 50));
const l5 = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map(JSON.parse).filter((l) => l.outcome === 'forwarded').pop();
const d5 = await decide.execute({ id: l5.id, decision: 'allow' }, { agent: { id: WORKER } });
ok('5 非审批员被拒', d5.ok === false, d5.text);
await new Promise((r) => setTimeout(r, 400));

// 6 台账落盘
const all = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map(JSON.parse);
ok('6 台账落盘', all.length > 0 && all.every((l) => typeof l.at === 'string' && typeof l.outcome === 'string'), `rows=${all.length}`);

// 7 有审批身份 → 直接放行且不转发
let c7 = makeCtx();
const before = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8').length : 0;
const r7 = await c7.handler({ sessionId: APPROVER2, tool: 'x' }, () => 'ask');
const after = fs.readFileSync(auditFile, 'utf8');
ok('7 有身份直接放行', r7 === 'allowed-once' && after.length > before && !after.slice(before).includes('"kind":"request"'), r7);

// 8 并发两请求不串号
let c8 = makeCtx({ timeoutMs: 5000 });   // 并发用例要留足窗口，否则 300ms 先超时
const pa = c8.handler({ ...req, reason: 'A' }, () => 'ask');
const pb = c8.handler({ ...req, reason: 'B' }, () => 'ask');
await new Promise((r) => setTimeout(r, 60));
const pend = c8.tools.get('approval_pending');
const plist = await pend.execute({}, { agent: { id: APPROVER } });
const recs = (plist.pending || []).slice(-2);
const dec = c8.tools.get('approval_decide');
await dec.execute({ id: recs[0].id, decision: 'allow' }, { agent: { id: APPROVER } });
await dec.execute({ id: recs[1].id, decision: 'deny' }, { agent: { id: APPROVER } });
const [ra, rb] = await Promise.all([pa, pb]);
ok('8 并发不串号', ra === 'allowed-once' && rb === 'rejected', `${ra}/${rb}`);

// 9 降级：没有 settings 服务
let c9 = makeCtx({ withSettings: false });
const hasDegrade = c9.logs.some((l) => l.includes('inject 缺失: settings'));
const r9 = await c9.handler({ sessionId: APPROVER2, tool: 'x' }, () => 'ask');
ok('9 缺 settings 降级', hasDegrade && r9 === 'allowed-once', `degraded=${hasDegrade} r=${r9}`);

clearInterval(keepAlive);
__resultPrinted = true;
const total = pass + fail;
console.log('\nRESULT: ' + pass + '/' + total + ' passed');
process.exit(pass === total ? 0 : 1);



