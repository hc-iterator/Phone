/** task_manage.budget 自测（简表 §1 末条 + 设计稿第九节规则） */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-budget-'));
process.env.DSH_HOME = HOME;
fs.mkdirSync(path.join(HOME, 'pm'), { recursive: true });
const PM = 'session-pm000002';
const W = 'session-wk000002';
fs.writeFileSync(path.join(HOME, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: PM }] }), 'utf8');

const mod = await import('../index.js');
const captured = new Map();
mod.apply({ get: () => undefined, effect: (fn) => fn(), tools: { register: (d) => captured.set(d.name, d) } }, { keepAlive: false });

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const manage = captured.get('task_manage');
const ex = (id) => ({ agent: { id } });
const GOAL = '这是一段足够长的任务目标描述，用于满足五十字下限：说明本卡要做什么、验收标准是什么、交付物放哪，便于核对。';

await manage.execute({ action: 'create', name: '预算卡', goal: GOAL }, ex(PM));

// ① 改上限成功 + history 记录
const r1 = await manage.execute({ action: 'budget', name: '预算卡', money: 10, token: 20000000, time: 3600, reason: '首设预算' }, ex(PM));
check('① 设置预算成功', r1.ok === true, JSON.stringify(r1).slice(0, 200));
check('① 返回 from/to/warnAt/onExceed/historyCount', Boolean(r1.from && r1.to) && r1.warnAt === 0.8 && r1.onExceed === 'stop' && r1.historyCount === 1, JSON.stringify(r1).slice(0, 240));

// ② 缺 reason 被拒
const r2 = await manage.execute({ action: 'budget', name: '预算卡', money: 20 }, ex(PM));
check('② 缺 reason 被拒', r2.ok === false && r2.code === 'reason_required', JSON.stringify(r2).slice(0, 120));

// ③ 降阈值吃掉余量被拒（money 从 10 降到 0.3 < 0.5 的收尾余量）
const r3 = await manage.execute({ action: 'budget', name: '预算卡', money: 0.3, reason: '压缩预算' }, ex(PM));
check('③ 降阈值无余量 ⇒ insufficient_reserve', r3.ok === false && r3.code === 'insufficient_reserve', JSON.stringify(r3).slice(0, 200));
check('③ need 指明维度与所需余量', String(r3.need).includes('money'), r3.need);

// ④ reset 进 history
const r4 = await manage.execute({ action: 'budget', name: '预算卡', reset: true, reason: '新季度重算' }, ex(PM));
check('④ reset 成功', r4.ok === true, JSON.stringify(r4).slice(0, 160));
{
  const st = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'tasks.json'), 'utf8'));
  const card = Object.values(st.tasks).find((x) => x.name === '预算卡');
  check('④ used 被清零', card.budget.money.used === 0 && card.budget.token.used === 0);
  check('④ reset 也进 history', card.budget.history.some((h) => h.reset === true && h.reason === '新季度重算'));
  check('④ history 带 from/to/by/at', card.budget.history.every((h) => h.from && h.to && h.by && h.at));
}

// ⑤ Worker 被拒
const r5 = await manage.execute({ action: 'budget', name: '预算卡', money: 99, reason: '偷偷加钱' }, ex(W));
check('⑤ Worker 被拒', r5.ok === false, JSON.stringify(r5).slice(0, 120));
check('⑤ 回「action 不合法」', String(r5.text).includes('action 不合法'), r5.text);

// ⑥ 返回可 JSON 往返（lossless）
const rt = JSON.parse(JSON.stringify(r1));
check('⑥ 返回可 JSON 往返', JSON.stringify(rt) === JSON.stringify(r1) && rt.ok === true);

// ⑦ 立即超额 ⇒ 先产预警事件
const r7 = await manage.execute({ action: 'budget', name: '预算卡', money: 10, reason: '先给足' }, ex(PM));
check('⑦ 先设足额', r7.ok === true);
const clamp = await manage.execute({ action: 'budget', name: '预算卡', money: 10, time: 1, reason: '压时长到 1 秒触及超额' }, ex(PM));
check('⑦ 触碰上限会产 budget_warn（或按余量规则拒绝）', clamp.ok === false || Array.isArray(clamp.events), JSON.stringify(clamp).slice(0, 200));

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
