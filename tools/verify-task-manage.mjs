/**
 * 离线验证 harness：用假 ctx 加载 dsh-task-manage 的 apply()，
 * 把五个工具 + 五个别名都调用一遍，检查两件事：
 *   ① 注册表无重名、工具名齐全；
 *   ② 每个工具的返回都能 JSON 往返且深度相等（DSH 要求 lossless JSON）。
 *
 * 用法：node tools/verify-task-manage.mjs
 * 退出码 0 = 全通过；1 = 有问题。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 用临时 DSH_HOME，绝不碰真实任务库
const TMP_HOME = path.join(os.tmpdir(), `tm-verify-${process.pid}`);
fs.mkdirSync(path.join(TMP_HOME, 'dsh-task-manage'), { recursive: true });
fs.mkdirSync(path.join(TMP_HOME, 'session-settings'), { recursive: true });
fs.writeFileSync(path.join(TMP_HOME, 'session-settings', 'session-pm-verify.json'), JSON.stringify({ identity: 'manager' }), 'utf8');
fs.mkdirSync(path.join(TMP_HOME, 'pm'), { recursive: true });
fs.writeFileSync(path.join(TMP_HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: 'session-pm-verify', title: 'verify' }] }), 'utf8');
process.env.DSH_HOME = TMP_HOME;

const mod = await import('../dsh-plugins/dsh-task-manage/index.js');

const registered = [];
const keys = [];
const ctx = {
  tools: { register: (def) => { registered.push(def); return () => {}; } },
  effect: (fn) => { const d = fn(); return () => (typeof d === 'function' ? d() : undefined); },
  on: () => () => {},
  get: () => undefined,
  inject: () => {},
};
ctx.on = () => () => {};
ctx.effect = (fn) => { try { const d = fn && fn(); if (typeof d === 'function') keys.push(d); } catch { /* ignore */ } return () => {}; };

try {
  mod.apply(ctx, { keepAlive: false });
} catch (e) {
  console.log(`✗ apply() 抛错：${e.message}`);
  process.exit(1);
}

const names = registered.map((d) => d.name);
const dup = names.filter((n, i) => names.indexOf(n) !== i);
console.log(`注册工具 ${names.length} 个：${names.join(', ')}`);
if (dup.length) { console.log(`✗ 存在重名：${[...new Set(dup)].join(', ')}`); process.exit(1); }

const want = ['task_manage', 'task_worker', 'task_round', 'task_board', 'task_repo',
  'task_create', 'task_update', 'task_status', 'task_list', 'task_stop'];
const missing = want.filter((w) => !names.includes(w));
if (missing.length) { console.log(`✗ 缺少工具：${missing.join(', ')}`); process.exit(1); }

const byName = Object.fromEntries(registered.map((d) => [d.name, d]));
const exec = { agent: { id: 'session-pm-verify' }, signal: undefined };

function roundTrip(v) {
  const s = JSON.stringify(v);
  if (s === undefined) return { ok: false, why: 'stringify 返回 undefined' };
  const back = JSON.parse(s);
  const deepEq = (a, b) => {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null) return false;
    if (typeof a !== 'object') return Number.isNaN(a) && Number.isNaN(b);
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => deepEq(a[k], b[k]));
  };
  return { ok: deepEq(v, back), why: deepEq(v, back) ? '' : '往返不等（可能含 undefined/BigInt/Date）' };
}

const calls = [
  ['task_manage', { action: 'create', name: '验证卡', goal: '这是一个用于验证序列化与注册的测试任务卡，目标字数需要超过五十个字，所以这里再多写一点内容凑够长度要求。', category: '验证', steps: ['第一步'], checks: ['检查一'], urgency: '一般' }],
  ['task_manage', { action: 'list' }],
  ['task_manage', { action: 'status', name: '验证卡' }],
  ['task_board', { action: 'create', name: '验证卡', message: '留言一条' }],
  ['task_board', { action: 'list', name: '验证卡' }],
  ['task_round', { action: 'state', name: '验证卡' }],
  ['task_round', { action: 'next', name: '验证卡', pio: 'exploring', state: 'running', message: '开始探查' }],
  ['task_repo', { action: 'list', name: '验证卡' }],
  ['task_list', {}],
];

let bad = 0;
for (const [tool, args] of calls) {
  const def = byName[tool];
  if (!def || typeof def.execute !== 'function') { console.log(`✗ ${tool} 没有 execute`); bad++; continue; }
  let out;
  try { out = await def.execute(args, exec); } catch (e) { console.log(`✗ ${tool}(${args.action || ''}) 抛错：${e.message}`); bad++; continue; }
  const rt = roundTrip(out);
  const brief = JSON.stringify(out).slice(0, 110);
  if (!rt.ok) { console.log(`✗ ${tool}(${args.action || ''}) ${rt.why}\n    ${brief}`); bad++; }
  else { console.log(`✓ ${tool}(${args.action || ''}) OK  ${brief}`); }
}

// 别名壳：应该与主工具等价
for (const alias of ['task_create', 'task_list', 'task_status', 'task_stop', 'task_update']) {
  const d = byName[alias];
  let out;
  try { out = await d.execute(alias === 'task_create'
    ? { name: '别名卡', goal: '这是别名壳验证用的任务目标，需要凑够五十个字以上，所以再补一些说明文字以确保长度足够通过校验。' }
    : {}, exec); } catch (e) { console.log(`✗ 别名 ${alias} 抛错：${e.message}`); bad++; continue; }
  const rt = roundTrip(out);
  if (!rt.ok) { console.log(`✗ 别名 ${alias} ${rt.why}`); bad++; } else { console.log(`✓ 别名 ${alias} OK`); }
}

console.log(bad ? `\n未通过：${bad} 处` : '\n全部通过');
fs.rmSync(TMP_HOME, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
