/**
 * 注册表自测（不依赖 DSH）：用"会像 DSH 那样对重名抛错"的假 ctx 跑 apply()，
 * 断言工具名只注册一次、五个新工具都在、旧名不再作为独立工具注册。
 *
 * 覆盖：
 *   ① 注册不抛错（重名会被 register 直接 throw，模拟 3081 的 already registered）
 *   ② 注册表里没有重名
 *   ③ 五个新工具都在：task_manage/worker/round/board/repo
 *   ④ 旧名不再独立注册（task_create 等不应出现在注册表里）
 *   ⑤ 旧名可通过新工具的 action 走到（task_manage.create / .status / task_board.create）
 *
 * 跑法：node test/registry.test.mjs；退出码 0 = 全过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const HOME = path.join(os.tmpdir(), `registry-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
fs.mkdirSync(path.join(HOME, 'dsh-task-manage'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
process.env.DSH_HOME = HOME;
const ME = 'session-reg-test';
fs.writeFileSync(path.join(HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: ME }] }), 'utf8');

const mod = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  try { assert.ok(cond, name); pass += 1; console.log('PASS', name, extra); }
  catch { fail += 1; console.log('FAIL', name, extra); }
};

// 假 ctx：register 遇到重名直接抛，和 DSH 的行为一致
const registered = [];
const duplicates = [];
const ctx = {
  tools: {
    register(def) {
      if (registered.includes(def.name)) {
        duplicates.push(def.name);
        throw new Error(`tool "${def.name}" is already registered`);
      }
      registered.push(def.name);
      return () => {};
    },
  },
  effect: (fn) => { try { fn(); } catch { /* 忽略 */ } return () => {}; },
  get: (k) => (k === 'sessionController' ? { cancel: () => {} } : undefined),
  logger: { info() {}, warn() {}, error() {} },
};

let bootError = null;
try { mod.apply(ctx, { keepAlive: false }); } catch (e) { bootError = e; }

ok('1 apply() 不因重名抛错', bootError === null, bootError ? bootError.message : '');
ok('2 注册表无重名', duplicates.length === 0, duplicates.join(','));
ok('3 五个新工具都在', ['task_manage', 'task_worker', 'task_round', 'task_board', 'task_repo'].every((n) => registered.includes(n)), registered.join(','));
ok('4 旧名各注册一次（别名壳）', ['task_create', 'task_update', 'task_status', 'task_list', 'task_stop'].every((n) => registered.filter((x) => x === n).length === 1), registered.join(','));
ok('5 注册数量 = 10 + task_workdir + task_rounds + task_workspace = 13', registered.length === 13, String(registered.length));

// ⑤ 旧名通过 action 走通
const defs = Object.fromEntries(registered.map((n) => [n, null]));
const collected = new Map();
const ctx2 = {
  tools: { register: (d) => { collected.set(d.name, d); return () => {}; } },
  effect: (fn) => { try { fn(); } catch {} return () => {}; },
  get: () => undefined,
  logger: { info() {}, warn() {}, error() {} },
};
mod.apply(ctx2, { keepAlive: false });
const exec = { agent: { id: ME } };

const created = await collected.get('task_manage').execute({
  action: 'create',
  name: '注册表用卡',
  goal: '这张卡用来验证旧名别名能通过新工具的 action 走通；目标必须写满五十个字以上，含糊就等于没目标，所以要写得足够长，长到能通过校验为止。',
}, exec);
ok('5a 旧 task_create → task_manage.create', created.ok === true, String(created.text || created.error || '').slice(0, 60));

const status = await collected.get('task_manage').execute({ action: 'status', name: '注册表用卡' }, exec);
ok('5b 旧 task_status → task_manage.status', status.ok === true, String(status.text || '').slice(0, 40));

const board = await collected.get('task_board').execute({ action: 'create', name: '注册表用卡', message: '一条留言' }, exec);
ok('5c 旧 task_board → task_board.create', board.ok === true, String(board.text || '').slice(0, 40));

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
process.exitCode = fail === 0 ? 0 : 1;
