/** gate_script 自测：真跑 pwsh 子进程，用临时 DSH_HOME。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = path.join(os.tmpdir(), `script-gate-${Date.now()}`);
process.env.DSH_HOME = home;

const g = await import('../lib/script-gate.js');
const dir = g.SCRIPTS_DIR;
fs.mkdirSync(dir, { recursive: true });

let pass = 0; let fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS', n, extra); } else { fail++; console.log('FAIL', n, extra); } };
const mk = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body, 'utf8'); return f; };

const A = 'session-tester';

// 1 请求登记
const f1 = mk('ok.ps1', 'Write-Output "hello"\nexit 0\n');
let r = g.requestScript({ actor: A, scriptPath: f1, purpose: '自测正常执行' });
ok('1 请求登记', r.ok === true && r.status === 'pending' && !!r.id, r.text);

// 2 未批不能跑
let run = await g.runScript({ id: r.id, actor: A });
ok('2 未批拒绝执行', run.ok === false && run.status === 'pending', run.text);
const id1 = r.id;

// 3 批准
let d = g.decideScript({ id: id1, decision: 'approve', decider: 'approver' });
ok('3 批准', d.ok === true && d.status === 'approved');

// 4 正常执行
run = await g.runScript({ id: id1, actor: A });
ok('4 正常执行', run.ok === true && run.exitCode === 0 && run.stdout.includes('hello'), run.text);

// 5 二次执行被拒（一次性）
run = await g.runScript({ id: id1, actor: A });
ok('5 二次执行被拒', run.ok === false && run.status === 'consumed', run.text);

// 6 批准后改文件 → hash-mismatch
const f2 = mk('tamper.ps1', 'Write-Output "v1"\n');
let r2 = g.requestScript({ actor: A, scriptPath: f2, purpose: '篡改测试' });
g.decideScript({ id: r2.id, decision: 'approve', decider: 'approver' });
fs.writeFileSync(f2, 'Write-Output "v2-evil"\n', 'utf8');
run = await g.runScript({ id: r2.id, actor: A });
ok('6 改文件后拒绝', run.ok === false && run.status === 'hash-mismatch', run.text);

// 7 拒绝后不可跑
const f3 = mk('denied.ps1', 'Write-Output "x"\n');
let r3 = g.requestScript({ actor: A, scriptPath: f3, purpose: '拒绝测试' });
g.decideScript({ id: r3.id, decision: 'deny', decider: 'approver' });
run = await g.runScript({ id: r3.id, actor: A });
ok('7 拒绝后不可跑', run.ok === false && run.status === 'denied', run.text);

// 8 非零退出码
const f4 = mk('fail.ps1', 'Write-Output "boom"\nexit 3\n');
let r4 = g.requestScript({ actor: A, scriptPath: f4, purpose: '非零退出' });
g.decideScript({ id: r4.id, decision: 'approve', decider: 'approver' });
run = await g.runScript({ id: r4.id, actor: A });
ok('8 非零退出码', run.ok === false && run.exitCode === 3 && run.status === 'nonzero-exit', run.text);

// 9 输出截断（> 8KB）
const f5 = mk('big.ps1', '1..4000 | ForEach-Object { "line-$_" }\n');
let r5 = g.requestScript({ actor: A, scriptPath: f5, purpose: '输出截断' });
g.decideScript({ id: r5.id, decision: 'approve', decider: 'approver' });
run = await g.runScript({ id: r5.id, actor: A });
ok('9 输出截断', run.ok === true && run.truncated === true, `len=${(run.stdout||'').length}`);

// 10 超时
const f6 = mk('slow.ps1', 'Start-Sleep -Seconds 5\nWrite-Output "done"\n');
let r6 = g.requestScript({ actor: A, scriptPath: f6, purpose: '超时' });
g.decideScript({ id: r6.id, decision: 'approve', decider: 'approver' });
run = await g.runScript({ id: r6.id, actor: A, timeoutMs: 800 });
ok('10 超时被终止', run.ok === false && run.status === 'timeout', run.text);

// 11 路径守卫：系统目录
const bad = g.checkPath('C:\\Windows\\System32\\notepad.exe');
ok('11 系统目录被拒', bad.ok === false, bad.error);

// 12 路径守卫：允许目录之外
const outside = path.join(os.tmpdir(), 'outside.ps1');
fs.writeFileSync(outside, 'x', 'utf8');
const bad2 = g.checkPath(outside);
ok('12 目录外被拒', bad2.ok === false, bad2.error);

// 13 台账落盘
const led = g.readLedger(50);
const hasReq = led.some((e) => e.status === 'pending');
const hasOk = led.some((e) => e.status === 'ok');
const hasMismatch = led.some((e) => e.status === 'hash-mismatch');
ok('13 台账字段齐全', hasReq && hasOk && hasMismatch && led.every((e) => typeof e.seq === 'number' && !!e.at && !!e.op), `rows=${led.length}`);

console.log(`\n合计 ${pass} 通过 / ${fail} 失败；台账 ${g.LEDGER}`);
process.exit(fail === 0 ? 0 : 1);

// ── veto 回归（追加）─────────────────────────────────────────────
{
  const fv = mk('veto.ps1', 'Write-Output "should-not-run"\n');
  const rv = g.requestScript({ actor: A, scriptPath: fv, purpose: 'veto 回归' });
  g.decideScript({ id: rv.id, decision: 'approve', decider: 'approver' });
  const v = g.vetoScript({ id: rv.id, decider: 'supervisor', reason: '测试否决' });
  const runV = await g.runScript({ id: rv.id, actor: A });
  const led = g.readLedger(200);
  const hasIdField = led.every((e) => typeof e.id === 'string' && e.id.length > 0);
  const vetoedRec = led.find((e) => e.status === 'vetoed');
  console.log(v.ok && v.status === 'vetoed' ? 'PASS 14 否决成功' : 'FAIL 14 否决 ' + JSON.stringify(v));
  console.log(runV.ok === false && runV.status === 'vetoed' ? 'PASS 15 否决后执行被拒' : 'FAIL 15 ' + JSON.stringify(runV));
  console.log(hasIdField ? 'PASS 16 台账全部带 id' : 'FAIL 16 台账缺 id');
  console.log(vetoedRec && vetoedRec.decisionReason === '测试否决' ? 'PASS 17 台账记录 vetoed+原因' : 'FAIL 17 ' + JSON.stringify(vetoedRec || null));
}
