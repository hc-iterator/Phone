/** task_workdir 自测：建/重名拒/绑定/重复绑定拒/转移/删除非空拒/force 删/越界拒/Worker 拒 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-wd-'));
process.env.DSH_HOME = HOME;
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
const PM = 'session-pm000010';
const W = 'session-wk000010';
fs.writeFileSync(path.join(HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: PM }] }), 'utf8');

const mod = await import('../index.js');
const captured = new Map();
mod.apply({ get: () => undefined, effect: (fn) => fn(), on: () => () => {}, tools: { register: (d) => captured.set(d.name, d) } }, { keepAlive: false });
const wd = captured.get('task_workdir');

// 每次跑用唯一目录名，避免与上次遗留的 agents 目录撞名
const S1 = 'wd-alpha-' + Date.now().toString(36);
const S2 = 'wd-beta-' + Date.now().toString(36);

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const ex = (id) => ({ agent: { id } });
const run = (args, who = PM) => wd.execute(args, ex(who));

// ① 建
const c1 = await run({ action: 'create', name: S1 });
check('① 建成功', c1.ok === true && typeof c1.path === 'string' && c1.path.includes('agents'), JSON.stringify(c1).slice(0, 160));
check('① 目录真的存在', fs.existsSync(c1.path));

// ② 重名拒
const c2 = await run({ action: 'create', name: S1 });
check('② 重名被拒', c2.ok === false && c2.code === 'exists', JSON.stringify(c2));

// ③ 绑定
const b1 = await run({ action: 'bind', name: S1, session: 'session-w1' });
check('③ 绑定成功', b1.ok === true && b1.session === 'session-w1', JSON.stringify(b1));
const db1 = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'workdirs.json'), 'utf8'));
check('③ 落盘结构含 version/items', db1.version === 1 && db1.items[S1].session === 'session-w1');

// ④ 重复绑定拒
const b2 = await run({ action: 'bind', name: S1, session: 'session-w2' });
check('④ 重复绑定被拒', b2.ok === false && b2.code === 'already_bound', JSON.stringify(b2));
check('④ 提示用 transfer', String(b2.text).includes('transfer'), b2.text);

// ⑤ 转移
await run({ action: 'create', name: S2 });
const t1 = await run({ action: 'transfer', from: S1, to: S2 });
check('⑤ 转移成功', t1.ok === true && t1.session === 'session-w1', JSON.stringify(t1));
const db2 = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'workdirs.json'), 'utf8'));
check('⑤ 原文件夹已解绑、目标已绑', (db2.items[S1].session || null) === null && db2.items[S2].session === 'session-w1');

// ⑥ 删除非空拒
fs.writeFileSync(path.join(c1.path, 'x.txt'), 'hi', 'utf8');
const d1 = await run({ action: 'delete', name: S1 });
check('⑥ 非空删除被拒', d1.ok === false && d1.code === 'not_empty', JSON.stringify(d1));
check('⑥ 拒因写明文件数', String(d1.text).includes('1 个文件'), d1.text);

// ⑦ force 删
const d2 = await run({ action: 'delete', name: S1, force: true });
check('⑦ force 删成功', d2.ok === true && d2.forced === true && d2.files === 1, JSON.stringify(d2));
check('⑦ 目录已消失', fs.existsSync(c1.path) === false);

// ⑧ 越界路径拒
const esc = await run({ action: 'create', name: '../evil' });
check('⑧ 越界被拒', esc.ok === false && esc.code === 'bad_name', JSON.stringify(esc));
const esc2 = await run({ action: 'create', name: '..' });
check('⑧ 纯 .. 被拒', esc2.ok === false, JSON.stringify(esc2));

// ⑨ 一个会话只能绑一个
const b3 = await run({ action: 'bind', name: S1, session: 'session-w1' });   // 已删，应 not_found
check('⑨ 已删文件夹绑定 ⇒ not_found', b3.ok === false && b3.code === 'not_found', JSON.stringify(b3));

// ⑩ Worker 被拒
const w1 = await run({ action: 'list' }, W);
check('⑩ Worker 被拒', w1.ok === false && w1.text === 'action 不合法', JSON.stringify(w1));

// ⑪ list
const l1 = await run({ action: 'list' });
check('⑪ list 可用且能 JSON 往返', l1.ok === true && Array.isArray(l1.items) && JSON.stringify(JSON.parse(JSON.stringify(l1))) === JSON.stringify(l1), JSON.stringify(l1).slice(0, 160));

// ⑫ 审计
const audit = fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'workdir-audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
check('⑫ 审计记录了 create/bind/transfer/delete', ['create', 'bind', 'transfer', 'delete'].every((a) => audit.some((r) => r.action === a)), JSON.stringify(audit.map((r) => r.action)));
check('⑫ 审计含 at/actor/target', audit.every((r) => r.at && r.actor && r.target));


// 收尾：删掉本次建的两个测试目录，保证连跑不残留
for (const nm of [S1, S2]) { try { await run({ action: 'delete', name: nm, force: true }); } catch { /* ignore */ } }

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
