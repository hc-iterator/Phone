/** gate_veto 回归：脚本类请求被否决后必须拒跑，且台账带 id 与 vetoed 状态。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = path.join(os.tmpdir(), `veto-${Date.now()}`);
process.env.DSH_HOME = home;
const g = await import('../lib/script-gate.js');
fs.mkdirSync(g.SCRIPTS_DIR, { recursive: true });

let pass = 0; let fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS', n, extra); } else { fail++; console.log('FAIL', n, extra); } };
const A = 'session-tester';
const f = path.join(g.SCRIPTS_DIR, 'veto.ps1');
fs.writeFileSync(f, 'Write-Output "should-not-run"\n', 'utf8');

const r = g.requestScript({ actor: A, scriptPath: f, purpose: 'veto 回归' });
g.decideScript({ id: r.id, decision: 'approve', decider: 'approver' });
const v = g.vetoScript({ id: r.id, decider: 'supervisor', reason: '测试否决' });
ok('14 否决成功', v.ok === true && v.status === 'vetoed', v.text);

const run = await g.runScript({ id: r.id, actor: A });
ok('15 否决后执行被拒', run.ok === false && run.status === 'vetoed', run.text);

const led = g.readLedger(200);
ok('16 台账全部带 id', led.every((e) => typeof e.id === 'string' && e.id.length > 0), `rows=${led.length}`);
const vrec = led.find((e) => e.status === 'vetoed');
ok('17 台账 vetoed + 原因', !!vrec && vrec.decisionReason === '测试否决', JSON.stringify(vrec || null).slice(0, 120));

console.log(`\n合计 ${pass} 通过 / ${fail} 失败；台账 ${g.LEDGER}`);
process.exit(fail === 0 ? 0 : 1);
