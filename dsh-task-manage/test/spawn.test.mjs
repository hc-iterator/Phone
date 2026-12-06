/** task_worker.spawn 自测：自动开会话 + 绑卡 + 投递（假 ctx 打桩 sessionController） */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-spawn-'));
process.env.DSH_HOME = HOME;
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
const PM = 'session-pm000003';
const W = 'session-wk000003';
fs.writeFileSync(path.join(HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: PM }] }), 'utf8');

const mod = await import('../index.js');
const GOAL = '这是一段足够长的任务目标描述，用于满足五十字下限：说明本卡要做什么、验收标准是什么、交付物放哪，便于核对。';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

function mkApp(scOverride) {
  const captured = new Map();
  const ctx = {
    get: (n) => (n === 'sessionController' ? scOverride : undefined),
    effect: (fn) => fn(),
    tools: { register: (d) => captured.set(d.name, d) },
  };
  mod.apply(ctx, { keepAlive: false });
  return { tools: captured, manage: captured.get('task_manage'), worker: captured.get('task_worker') };
}
const ex = (id) => ({ agent: { id } });

// 用第一个实例建卡
const first = mkApp(undefined);
await first.manage.execute({ action: 'create', name: '自动卡', goal: GOAL }, ex(PM));

// ① 正常 spawn
{
  const calls = { create: 0, prompt: 0, lastPrompt: null };
  const sc = {
    create: async (o) => { calls.create++; return { sessionId: 'session-new0001', cwd: o && o.cwd }; },
    prompt: async (o) => { calls.prompt++; calls.lastPrompt = o; return { ok: true }; },
  };
  const app = mkApp(sc);
  const r = await app.worker.execute({ action: 'create', name: '自动卡' }, ex(PM));
  check('① create 不带 session 自动开会话', r.ok === true && r.promptSent === true, JSON.stringify(r).slice(0, 200));
  check('① 返回 sessionId', r.sessionId === 'session-new0001', r.sessionId);
  check('① 调用了 create 与 prompt 各一次', calls.create === 1 && calls.prompt === 1);
  check('① prompt 带 mode=queue 与文本', calls.lastPrompt.mode === 'queue' && calls.lastPrompt.content[0].type === 'text' && calls.lastPrompt.content[0].text.includes('自动卡'));
  const st = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'tasks.json'), 'utf8'));
  const card = Object.values(st.tasks).find((x) => x.name === '自动卡');
  check('① 卡已绑定新会话', card.boundSession === 'session-new0001' && typeof card.boundAt === 'number' && card.members.includes('session-new0001'));
}

// ② 缺 sessionController
{
  const app = mkApp(undefined);
  const r = await app.worker.execute({ action: 'create', name: '自动卡' }, ex(PM));
  check('② 缺服务 ⇒ spawn_unsupported', r.ok === false && r.code === 'spawn_unsupported', JSON.stringify(r));
}

// ③ create 失败
{
  const app = mkApp({ create: async () => { throw new Error('boom'); }, prompt: async () => ({}) });
  const r = await app.worker.execute({ action: 'create', name: '自动卡' }, ex(PM));
  check('③ create 抛错 ⇒ create_failed', r.ok === false && r.code === 'create_failed', JSON.stringify(r));
  const app2 = mkApp({ create: async () => ({}), prompt: async () => ({}) });
  const r2 = await app2.worker.execute({ action: 'create', name: '自动卡' }, ex(PM));
  check('③ create 没给 sessionId ⇒ create_failed', r2.ok === false && r2.code === 'create_failed', JSON.stringify(r2));
}

// ④ prompt 失败（但已绑卡）
{
  const app = mkApp({ create: async () => ({ sessionId: 'session-new0002' }), prompt: async () => { throw new Error('nope'); } });
  const r = await app.worker.execute({ action: 'create', name: '自动卡' }, ex(PM));
  check('④ prompt 抛错 ⇒ prompt_failed', r.ok === false && r.code === 'prompt_failed', JSON.stringify(r));
  check('④ 仍返回 sessionId 便于人工接手', r.sessionId === 'session-new0002', r.sessionId);
  const app2 = mkApp({ create: async () => ({ sessionId: 'session-new0003' }) });
  const r2 = await app2.worker.execute({ action: 'create', name: '自动卡' }, ex(PM));
  check('④ 没有 prompt 方法 ⇒ prompt_failed', r2.ok === false && r2.code === 'prompt_failed', JSON.stringify(r2));
}

// ⑤ 参数非法：卡名不存在
{
  const app = mkApp({ create: async () => ({ sessionId: 'x1' }), prompt: async () => ({}) });
  const r = await app.worker.execute({ action: 'create', name: '不存在的卡' }, ex(PM));
  check('⑤ 卡不存在 ⇒ 找不到', r.ok === false && String(r.text).includes('找不到任务'), r.text);
}

// ⑥ 权限：Worker 被拒
{
  const app = mkApp({ create: async () => ({ sessionId: 'x2' }), prompt: async () => ({}) });
  const r = await app.worker.execute({ action: 'create', name: '自动卡' }, ex(W));
  check('⑥ Worker 被拒', r.ok === false, JSON.stringify(r).slice(0, 120));
  check('⑥ 回「action 不合法」', String(r.text).includes('action 不合法'), r.text);
}


// ⑦ create 带 session：绑定已有会话（不应开会话）
{
  const calls = { create: 0, prompt: 0 };
  const sc = { create: async () => { calls.create++; return { sessionId: 'session-should-not' }; }, prompt: async () => { calls.prompt++; return {}; } };
  const app = mkApp(sc);
  const r = await app.worker.execute({ action: 'create', name: '自动卡', session: 'session-old0001' }, ex(PM));
  check('⑦ create 带 session ⇒ 绑已有会话', r.ok === true && r.worker === 'session-old0001', JSON.stringify(r).slice(0, 160));
  check('⑦ 不调用 create/prompt', calls.create === 0 && calls.prompt === 0, JSON.stringify(calls));
}

// ⑧ spawn 作废弃别名：仍然可用，且回提示
{
  const sc = { create: async () => ({ sessionId: 'session-alias0001' }), prompt: async () => ({}) };
  const app = mkApp(sc);
  const r = await app.worker.execute({ action: 'spawn', name: '自动卡' }, ex(PM));
  check('⑧ spawn 别名仍可用', r.ok === true && r.sessionId === 'session-alias0001', JSON.stringify(r).slice(0, 160));
  check('⑧ 返回带废弃提示', String(r.text).includes('spawn 已废弃'), r.text);
  check('⑧ 字段 deprecated 说明改法', String(r.deprecated || '').includes('省略 session'), String(r.deprecated));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;

