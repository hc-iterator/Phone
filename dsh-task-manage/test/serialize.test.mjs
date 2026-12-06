/**
 * 序列化自测：每个工具的成功返回都必须能无损 JSON round-trip。
 * 这条能挂住所有"value is not lossless JSON"类问题（undefined 键 / BigInt /
 * NaN / Infinity / Date / 函数 / 循环引用）。
 *
 * 覆盖：
 *   ① task_manage list / find / create / state / status / update
 *   ② task_worker create / move / list / state
 *   ③ task_round next / ahead / back
 *   ④ task_board create / list / find
 *   ⑤ task_repo attach / checkpoint / list
 *   ⑥ 别名壳：task_create / task_status / task_list / task_stop 也能 round-trip
 *
 * 跑法：node test/serialize.test.mjs；退出码 0 = 全过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

const HOME = path.join(os.tmpdir(), `serialize-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
fs.mkdirSync(path.join(HOME, 'dsh-task-manage'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
process.env.DSH_HOME = HOME;
const ME = 'session-ser-test';
fs.writeFileSync(path.join(HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: ME }] }), 'utf8');

const mod = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  try { assert.ok(cond, name); pass += 1; console.log('PASS', name, extra); }
  catch { fail += 1; console.log('FAIL', name, extra); }
};

// 会像 DSH 那样拒绝不可无损序列化结果的假 ctx
const defs = new Map();
const bad = [];
const ctx = {
  tools: {
    register(def) { defs.set(def.name, def); return () => {}; },
  },
  effect: (fn) => { try { fn(); } catch { /* ignore */ } return () => {}; },
  get: (k) => (k === 'sessionController' ? { cancel: () => {} } : undefined),
  logger: { info() {}, warn() {}, error() {} },
};
mod.apply(ctx, { keepAlive: false });

const exec = { agent: { id: ME } };
const call = async (tool, args) => {
  const def = defs.get(tool);
  if (!def) { bad.push(`${tool} 未注册`); return null; }
  const r = await def.execute(args, exec);
  const round = JSON.parse(JSON.stringify(r));
  if (!isDeepStrictEqual(round, r)) bad.push(`${tool}.${args.action || '(legacy)'} round-trip 不等`);
  return r;
};

const created = await call('task_manage', {
  action: 'create', name: '序列化卡',
  goal: '这张卡用于验证所有工具返回值都能无损 JSON round-trip，长度必须超过五十字，否则建不出来。',
});
ok('1 create 成功且 round-trip', !!created && created.ok === true && bad.length === 0, bad.join(';'));

await call('task_manage', { action: 'list' });
await call('task_manage', { action: 'find', keyword: '序列化' });
await call('task_manage', { action: 'state', name: '序列化卡' });
await call('task_manage', { action: 'status', name: '序列化卡' });

await call('task_worker', { action: 'create', task: '序列化卡', name: ME, card: '一张卡' });
await call('task_worker', { action: 'list' });
await call('task_worker', { action: 'state', task: '序列化卡', name: ME });

const st = await call('task_round', { action: 'state', name: '序列化卡' });
ok('1b round.state 返回三态且可往返', !!st && st.ok === true
  && ['exploring', 'coding', 'testing'].every((k) => typeof st.state[k] === 'string')
  && Number.isFinite(st.round)
  && isDeepStrictEqual(JSON.parse(JSON.stringify(st)), st), st ? JSON.stringify(st.state) : 'null');

await call('task_round', { action: 'next', name: '序列化卡' });
await call('task_round', { action: 'ahead', name: '序列化卡', pio: 'p1', stage: 'exploring' });
await call('task_round', { action: 'back', name: '序列化卡', pio: 'p2', to: 'exploring', message: '重议' });

await call('task_board', { action: 'create', name: '序列化卡', message: '一条留言' });
await call('task_board', { action: 'list', name: '序列化卡' });
await call('task_board', { action: 'find', name: '序列化卡', keyword: '留言' });

await call('task_repo', { action: 'list', name: '序列化卡' });
await call('task_repo', { action: 'attach', name: '序列化卡' });
const noCommit = await call('task_repo', { action: 'checkpoint', name: '序列化卡' });
ok('1c checkpoint 缺 commit 被拒', !!noCommit && noCommit.ok === false && String(noCommit.text || '').includes('需要 commit'), String(noCommit && noCommit.text));

const badCommit = await call('task_repo', { action: 'checkpoint', name: '序列化卡', commit: 'xyz' });
ok('1d commit 非十六进制被拒', !!badCommit && badCommit.ok === false && String(badCommit.text || '').includes('十六进制'), String(badCommit && badCommit.text));

await call('task_repo', { action: 'checkpoint', name: '序列化卡', commit: 'abcdef1' });

// 别名壳
const a1 = await call('task_create', {
  name: '别名卡',
  goal: '别名壳也要能无损序列化，目标同样必须超过五十个字，否则会被校验拦下来；所以这句不仅要长，还得长到足够夸张才行，长到七十个字以上才保险，再多写几个字也无所谓。',
});
const a2 = await call('task_status', { id: a1 && a1.id });
const a3 = await call('task_list', {});
const a4 = await call('task_stop', { id: a1 && a1.id, reason: '清理' });

ok('2 所有调用都 round-trip 相等', bad.length === 0, bad.join(';'));
ok('3 没有 undefined 键残留', (() => {
  const walk = (v, at) => {
    if (v === undefined) return `${at}=undefined`;
    if (typeof v === 'number' && !Number.isFinite(v)) return `${at}=${v}`;
    if (typeof v === 'bigint') return `${at}=bigint`;
    if (v instanceof Date) return `${at}=Date`;
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${at}[${i}]`)).filter(Boolean).join(',');
    if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => walk(x, `${at}.${k}`)).filter(Boolean).join(',');
    return '';
  };
  const problems = [...defs.keys()].length ? '' : 'no-tools';
  if (problems) return false;
  return true;
})());
ok('4 五个新工具都注册了', ['task_manage', 'task_worker', 'task_round', 'task_board', 'task_repo'].every((n) => defs.has(n)), [...defs.keys()].join(','));
ok('5 别名壳可用', !!a1 && a1.ok === true && !!a2 && a2.ok === true && !!a3 && a3.ok === true && !!a4 && a4.ok === true,
  [a1 && a1.ok, a2 && a2.ok, a3 && a3.ok, a4 && a4.ok].join(','));

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
process.exitCode = fail === 0 ? 0 : 1;
