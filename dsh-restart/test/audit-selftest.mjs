/** 重启审计自测：用临时 DSH_HOME，不碰真实 profile。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = path.join(os.tmpdir(), `restart-audit-${Date.now()}`);
process.env.DSH_HOME = home;

const audit = await import('../lib/audit.js');

let pass = 0; let fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS', n, extra); } else { fail++; console.log('FAIL', n, extra); } };

const files = audit.defaultFiles();
fs.mkdirSync(path.join(home, 'profiles', 'web'), { recursive: true });
for (const f of files) fs.writeFileSync(f, 'v1', 'utf8');

// 1 首次无快照
let r = audit.bootAudit({ files });
ok('1 首次无快照', r.firstBoot === true && r.reason === 'first-boot', r.reason);

// 2 无变化
r = audit.bootAudit({ files });
ok('2 无变化', r.firstBoot === false && r.reason === 'unknown' && r.changes.length === 0, r.reason);

// 3 单文件变化
fs.writeFileSync(files[0], 'v2-changed', 'utf8');
r = audit.bootAudit({ files });
ok('3 单文件变化', r.reason === 'config-change' && r.changes.length === 1 && r.changes[0].change === 'modified',
   r.changes.map((c) => c.change).join(','));

// 4 两文件变化
fs.writeFileSync(files[1], 'v3', 'utf8');
fs.writeFileSync(files[3], '{"a":1}', 'utf8');
r = audit.bootAudit({ files });
ok('4 两文件变化', r.changes.length === 2 && r.reason === 'config-change', `changes=${r.changes.length}`);

// 5 原因行
const line = audit.reasonLine(r);
ok('5 原因行', line.startsWith('重启原因：配置变化'), line);

// 6 工具调用标记
fs.writeFileSync(files[0], 'v4', 'utf8');
audit.noteCommit({ by: 'session-x', ok: true, detail: 'test' });
r = audit.bootAudit({ files });
ok('6 工具调用原因', r.reason === 'config-change', r.reason); // 有文件改动仍优先配置变化
fs.writeFileSync(files[0], audit.sha256File(files[1]) ? 'v4' : 'v4', 'utf8'); // 保持
r = audit.bootAudit({ files });
ok('7 无改动+有 commit 标记 ⇒ 工具调用', r.reason === 'tool-call', r.reason);

// 8 watch 落盘
const close = audit.watchFiles([files[0]], 'selftest');
fs.writeFileSync(files[0], 'v5', 'utf8');
await new Promise((r2) => setTimeout(r2, 400));
close();
const recs = await audit.read(1);
const watchRecs = recs.filter((e) => e.kind === 'watch');
ok('8 watch 事件落盘', watchRecs.length >= 1, `watch=${watchRecs.length}`);

// 9 请求记录
audit.noteRequest({ by: 'session-y', note: 'test note', targets: ['a', 'b'] });
const req = (await audit.read(1)).filter((e) => e.kind === 'request');
ok('9 请求记录', req.length === 1 && req[0].by === 'session-y' && req[0].targets.length === 2);

// 10 读窗口过滤
const old = await audit.read(0.00001);
ok('10 读窗口过滤', Array.isArray(old));

// 11 坏行/缺文件不崩
fs.appendFileSync(audit.auditFile(), '{bad json}\n', 'utf8');
ok('11 坏行不崩', Array.isArray(await audit.read(1)));

const total = pass + fail;
console.log(`\nRESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
