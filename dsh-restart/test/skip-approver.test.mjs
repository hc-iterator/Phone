/** dsh-restart 自测：恢复/重启通知不得发给 approver（2026-12-05 用户规则） */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-skip-'));
process.env.DSH_HOME = HOME;
fs.mkdirSync(path.join(HOME, 'session-settings'), { recursive: true });

const { identityOfSession, skipRestartNotice } = await import('../index.js');
const { noteNoticeSkipped, read } = await import('../lib/audit.js');

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

const APPROVER = 'session-apv';
const WORKER = 'session-wrk';
const NOSET = 'session-noset';

fs.writeFileSync(path.join(HOME, 'session-settings', `${APPROVER}.json`), JSON.stringify({ identity: 'approver' }), 'utf8');
fs.writeFileSync(path.join(HOME, 'session-settings', `${WORKER}.json`), JSON.stringify({ identity: 'worker' }), 'utf8');

// ① approver 被跳过
check('approver 身份识别为 approver', identityOfSession(APPROVER) === 'approver');
check('approver 通知被跳过', skipRestartNotice(APPROVER) === true);

// ② worker 正常
check('worker 不跳过', skipRestartNotice(WORKER) === false);

// ③ 无身份设置者按旧逻辑（照发）
check('无设置文件者不跳过', skipRestartNotice(NOSET) === false);
check('无设置时 identity 为空串', identityOfSession(NOSET) === '');

// ④ 审计留痕
noteNoticeSkipped(APPROVER, 'notice');
const rows = read(3);
const hit = rows.find((r) => r.kind === 'notice-skipped');
check('审计写了 notice-skipped', Boolean(hit), JSON.stringify(rows.slice(-2)));
check('审计写明「已跳过 approver」', hit && String(hit.reason).includes('已跳过 approver'), hit && hit.reason);

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
