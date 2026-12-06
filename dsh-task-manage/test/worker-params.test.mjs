/**
 * task_worker 参数口径 + 五工具参数名一致性自测。
 *
 * 定法（2026-12-05 冻结）：
 *   任务定位参数 = name（五个工具全一致），task 仅为兼容别名；
 *   worker 会话     = session，worker 仅为兼容别名。
 *
 * 覆盖：
 *   ① name + session 正常
 *   ② 传 task 仍可用，且返回带「task 参数已废弃，请用 name」
 *   ③ 五个工具 schema 一致性：都有 name 属性、required 里没有 task、description 都写死了那句口径
 *   ④ 缺 session 报错
 *   ⑤ 任务不存在报错
 *
 * 跑法：node test/worker-params.test.mjs；退出码 0 = 全过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const HOME = path.join(os.tmpdir(), `worker-params-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
fs.mkdirSync(path.join(HOME, 'dsh-task-manage'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
process.env.DSH_HOME = HOME;
const ME = 'session-wp-test';
fs.writeFileSync(path.join(HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: ME }] }), 'utf8');

const mod = await import('../index.js');
const defs = new Map();
mod.apply({
  tools: { register: (d) => { defs.set(d.name, d); return () => {}; } },
  effect: (fn) => { try { fn(); } catch {} return () => {}; },
  get: () => undefined,
  logger: { info() {}, warn() {}, error() {} },
}, { keepAlive: false });

const exec = { agent: { id: ME } };
const GOAL = '这张卡用于验证参数口径冻结后的行为；目标必须写满五十个字以上，否则建卡会被校验直接拦下来，所以这里刻意写得很长很长，长到一定能过校验为止。';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  try { assert.ok(cond, name); pass += 1; console.log('PASS', name, extra); }
  catch { fail += 1; console.log('FAIL', name, extra); }
};

const worker = defs.get('task_worker');
await defs.get('task_manage').execute({ action: 'create', name: '甲卡', goal: GOAL }, exec);
await defs.get('task_manage').execute({ action: 'create', name: '乙卡', goal: GOAL }, exec);

// ① name + session
const r1 = await worker.execute({ action: 'create', name: '甲卡', session: 'session-w1', card: '卡A' }, exec);
ok('1 name+session 正常', r1.ok === true && r1.task === '甲卡' && r1.worker === 'session-w1' && r1.deprecated === false,
  JSON.stringify({ ok: r1.ok, task: r1.task, worker: r1.worker }));
ok('1b 新写法无废弃提示', !String(r1.text || '').includes('废弃'), String(r1.text || ''));

// ② task 兼容别名
const r2 = await worker.execute({ action: 'create', task: '乙卡', session: 'session-w2', card: '卡B' }, exec);
ok('2 task 仍可用', r2.ok === true && r2.task === '乙卡', JSON.stringify({ ok: r2.ok, task: r2.task }));
ok('2b 带「task 参数已废弃，请用 name」', r2.deprecated === true && String(r2.text || '').includes('task 参数已废弃，请用 name'), String(r2.text || ''));

// ③ 五工具参数名一致性
const FIVE = ['task_manage', 'task_worker', 'task_round', 'task_board', 'task_repo'];
const schemaIssues = [];
for (const nm of FIVE) {
  const d = defs.get(nm);
  if (!d) { schemaIssues.push(`${nm} 未注册`); continue; }
  const props = (d.parameters && d.parameters.properties) || {};
  const req = (d.parameters && d.parameters.required) || [];
  if (!props.name) schemaIssues.push(`${nm} 缺 name 属性`);
  if (req.includes('task')) schemaIssues.push(`${nm} 仍把 task 设为必填`);
  if (!String(d.description || '').includes('任务定位参数统一为 name；task 仅为兼容别名')) schemaIssues.push(`${nm} description 缺统一口径句`);
}
ok('3 五工具参数名一致（name 权威、task 非必填、description 统一）', schemaIssues.length === 0, schemaIssues.join(';'));

// ④ 缺 session：2026-12-05 起语义变了——不传 session = 自动开新会话（不再是报错）。
//    宿主没有 sessionController 时必须明确回 spawn_unsupported，不许静默。
const r4 = await worker.execute({ action: 'create', name: '甲卡', card: '卡C' }, exec);
ok('4 缺 session = 自动开新会话（无宿主服务时回 spawn_unsupported）',
  (r4.ok === true && Boolean(r4.sessionId)) || (r4.code === 'spawn_unsupported'),
  JSON.stringify({ ok: r4.ok, code: r4.code, sessionId: r4.sessionId, text: r4.text }));

// ⑤ 任务不存在
const r5 = await worker.execute({ action: 'create', name: '不存在的卡', session: 'session-w5' }, exec);
ok('5 任务不存在报错', r5.ok === false && String(r5.text || '').includes('找不到任务'), String(r5.text || ''));

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
process.exitCode = fail === 0 ? 0 : 1;
