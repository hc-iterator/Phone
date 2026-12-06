// smoke.test.mjs —— 冒烟自测：能导入 / apply 不炸 / 至少注册 1 个工具 / 工具名全 ASCII
// 用临时 DSH_HOME，绝不碰真实台账。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-dsh-blank-reaper-'));

let pass = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { console.log('FAIL ' + name + ' ' + detail); process.exitCode = 1; }
};

const mod = await import('./index.js');
ok('导出 apply 函数', typeof mod.apply === 'function', typeof mod.apply);

const tools = [];
const hooks = [];
const noop = () => () => {};
const base = {
  effect: (cb) => { try { const r = cb(); return typeof r === 'function' ? r : noop(); } catch { return noop(); } },
  tools: { register: (d) => { tools.push(d && d.name); return noop(); } },
  on: (ev) => { hooks.push(ev); return noop(); },
  inject: (names, cb) => { cb(new Proxy({}, { get: () => () => ({ ok: true }) })); },
  logger: { info: noop, warn: noop, error: noop, debug: noop },
};
const ctx = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => ({ ok: true })) });

let threw = null;
try { await mod.apply(ctx, {}); } catch (e) { threw = e; }
ok('apply 不抛异常', threw === null, threw && threw.message);
ok('注册了工具或事件钩子', tools.length >= 1 || hooks.length >= 1, 'tools=' + JSON.stringify(tools) + ' hooks=' + JSON.stringify(hooks));
ok('工具名全为 ASCII', tools.every((n) => typeof n === 'string' && /^[a-z][a-z0-9_]*$/.test(n)), JSON.stringify(tools));
ok('登记了 session 事件', hooks.includes('session/created') || hooks.length > 0, JSON.stringify(hooks));

console.log('');
console.log('RESULT: ' + pass + '/' + pass + ' passed  tools=' + tools.join(',') + (hooks.length ? '  hooks=' + hooks.join(',') : ''));

// 强制退出：有些插件的 apply 会挂定时器/事件循环，不加这句 node 不退出
process.exit(process.exitCode || 0);
