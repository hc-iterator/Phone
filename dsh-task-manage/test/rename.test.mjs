/** task_manage.rename 自测：改名成功 / 重名被拒 / 旧名仍可解析 / Worker 被拒 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-rename-'));
process.env.DSH_HOME = HOME;
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
const PM = 'session-pm000001';
const W = 'session-wk000001';
fs.writeFileSync(path.join(HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: PM }] }), 'utf8');

const mod = await import('../index.js');
const captured = new Map();
const ctx = {
  get: () => undefined,
  effect: (fn) => fn(),
  tools: { register: (d) => captured.set(d.name, d) },
};
mod.apply(ctx, { keepAlive: false });

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

const manage = captured.get('task_manage');
const ex = (id) => ({ agent: { id } });
const GOAL = '这是一段足够长的任务目标描述，用于满足五十字下限要求：说明本卡要做的事情是什么、验收标准是什么、以及交付物放在哪个目录下，便于后续核对。';

// 建两张卡（同 owner）
const c1 = await manage.execute({ action: 'create', name: '行为卡', goal: GOAL }, ex(PM));
check('建卡 1 成功', c1.ok === true, JSON.stringify(c1).slice(0, 120));
const c2 = await manage.execute({ action: 'create', name: '对照卡', goal: GOAL }, ex(PM));
check('建卡 2 成功', c2.ok === true, JSON.stringify(c2).slice(0, 120));

// ① 改名成功
const r1 = await manage.execute({ action: 'rename', name: '行为卡', new_name: '行为卡2' }, ex(PM));
check('① 改名成功', r1.ok === true && r1.name === '行为卡2' && r1.oldName === '行为卡', JSON.stringify(r1).slice(0, 160));
check('① 返回 id/alias/until', Boolean(r1.id) && r1.alias === '行为卡' && typeof r1.until === 'number' && r1.until > Date.now());
check('① alias 有效期约 30 天', Math.abs((r1.until - Date.now()) / 86400000 - 30) < 1, String((r1.until - Date.now()) / 86400000));

// ② 重名被拒
const r2 = await manage.execute({ action: 'rename', name: '行为卡2', new_name: '对照卡' }, ex(PM));
check('② 重名被拒', r2.ok === false && r2.code === 'name_taken', JSON.stringify(r2).slice(0, 160));
check('② 回候选名', Array.isArray(r2.candidates) && r2.candidates.includes('对照卡'), JSON.stringify(r2.candidates));

// ③ 旧名仍可解析
const r3 = await manage.execute({ action: 'state', name: '行为卡' }, ex(PM));
check('③ 旧名可解析到同一张卡', r3.ok === true && r3.name === '行为卡2', JSON.stringify(r3).slice(0, 120));
const r3b = await manage.execute({ action: 'rename', name: '对照卡', new_name: '对照卡N' }, ex(PM));
check('③ 改名后同名不重复追加 alias', r3b.ok === true && r3b.alias === '对照卡', JSON.stringify(r3b).slice(0, 120));
const r3c = await manage.execute({ action: 'rename', name: '对照卡N', new_name: '对照卡N2' }, ex(PM));
check('③ 连续改名，alias 累积两条', Array.isArray(r3c.aliases) && r3c.aliases.includes('对照卡') && r3c.aliases.includes('对照卡N'), JSON.stringify(r3c.aliases));

// ④ Worker 被拒
const r4 = await manage.execute({ action: 'rename', name: '行为卡2', new_name: '偷改名' }, ex(W));
check('④ Worker 改名被拒', r4.ok === false, JSON.stringify(r4).slice(0, 120));
check('④ 回「action 不合法」（不泄露真实原因）', String(r4.text).includes('action 不合法'), r4.text);

// ⑤ 长度校验
const r5 = await manage.execute({ action: 'rename', name: '行为卡2', new_name: 'x'.repeat(21) }, ex(PM));
check('⑤ 超 20 字被拒', r5.ok === false && String(r5.text).includes('1–20'), r5.text);

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;

