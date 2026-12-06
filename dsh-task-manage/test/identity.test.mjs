/** 身份提示词注入自测（2026-12-05 从 admin-gate 并入 task-manage） */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-ident-'));
process.env.DSH_HOME = HOME;
const DIR = path.join(HOME, 'session-settings');
fs.mkdirSync(DIR, { recursive: true });

const mod = await import('../index.js');
const I = mod._identity;

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const write = (sid, obj) => fs.writeFileSync(path.join(DIR, `${sid}.json`), JSON.stringify(obj), 'utf8');

write('session-a', { identity: 'worker', identityPrompt: '你是转写工人，只做转写。' });
write('session-b', { identity: 'manager' });          // 无提示词 ⇒ 用默认句
write('session-c', { identity: 'approver' });
write('session-d', { identity: 'other' });

// ① 有 identityPrompt 时优先用它
{
  const text = I.identityTextFor('session-a');
  check('① 有提示词时用提示词', text.includes('你是转写工人'), text);
  check('① 文本带身份前缀', text.includes('【会话设置·身份：worker】'), text);
}

// ② 无提示词时按身份给默认句
{
  const mgr = I.identityTextFor('session-b');
  check('② manager 用默认句', mgr.includes(I.IDENTITY_DEFAULTS.manager), mgr);
  check('② approver 用默认句', I.identityTextFor('session-c').includes(I.IDENTITY_DEFAULTS.approver));
  check('② other 用默认句', I.identityTextFor('session-d').includes(I.IDENTITY_DEFAULTS.other));
}

// ③ 设置不存在 ⇒ 空串，不崩
{
  let threw = false;
  let text = '';
  try { text = I.identityTextFor('session-not-exist'); } catch { threw = true; }
  check('③ 文件不存在不抛错', threw === false);
  check('③ 返回空串', text === '');
}

// ④ 启动快照：apply 之后改文件不影响快照
{
  const captured = [];
  const ctx = {
    get: () => undefined,
    effect: (fn) => { try { fn(); } catch { /* ignore */ } },
    on: (ev, fn) => { if (ev === 'agent/created') captured.push(fn); return () => {}; },
    tools: { register: () => {} },
  };
  mod.apply(ctx, { keepAlive: false });
  check('④ apply 时建了快照', I.BOOT_IDENTITY.size >= 4, String(I.BOOT_IDENTITY.size));
  const before = I.BOOT_IDENTITY.get('session-a');
  write('session-a', { identity: 'worker', identityPrompt: '改过了' });
  const after = I.BOOT_IDENTITY.get('session-a');
  check('④ 改文件后快照不变', before === after, `${before} | ${after}`);

  // ⑤ 真正注册给 systemPrompt 的文本也从快照取
  let registered = null;
  const agent = { id: 'session-a', ctx: { get: (n) => (n === 'systemPrompt' ? { context: (o) => { registered = o; return () => {}; } } : undefined) } };
  captured[0]({ agent });
  check('⑤ 注册名是 task-manage-identity', registered && registered.name === 'task-manage-identity', JSON.stringify(registered && registered.name));
  check('⑤ order 仍为 10', registered && registered.order === 10, String(registered && registered.order));
  check('⑤ text() 返回快照内容（不是新文件内容）', registered.text() === before, registered.text());
  const agentUnknown = { id: 'session-zzz', ctx: { get: () => ({ context: (o) => { registered = o; return () => {}; } }) } };
  captured[0]({ agent: agentUnknown });
  check('⑤ 无身份会话返回空串（不注入）', registered.text() === '', registered.text());
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
