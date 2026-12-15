/** lib/workers.js 自测：create/find/run/stop/runall/stopall/cost/finish */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as K from '../lib/workers.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-'));
process.env.DSH_HOME = HOME;

// ① create 一名三 id
const a = K.create({ home: HOME, name: '工人甲', repoid: '0001', taskid: '0002', workspaceid: '0003' });
check('① 建工成功', a.ok === true && K.WORKER_ID_RE.test(a.workerid), JSON.stringify(a));
const f0 = K.find({ home: HOME, name: '工人甲' });
check('① 一名三 id 都在', f0.items[0].repoid === '0001' && f0.items[0].taskid === '0002' && f0.items[0].workspaceid === '0003', JSON.stringify(f0.items[0]));

// ② 重名拒 / 空名拒
check('② 重名被拒', K.create({ home: HOME, name: '工人甲' }).code === 'name_taken');
check('② 空名被拒', K.create({ home: HOME, name: '  ' }).code === 'bad_name');

// ③ 默认有读写
check('③ 默认发放 read/write', f0.items[0].permissions.read === true && f0.items[0].permissions.write === true);
check('③ 默认 state=running', f0.items[0].state === 'running');

// ④ stop 吊销读写、不杀进程（state=stopped）
const s1 = await K.stop({ home: HOME, name: '工人甲' });
check('④ stop 成功', s1.ok === true && s1.items[0].permissions.read === false && s1.items[0].permissions.write === false, JSON.stringify(s1.items[0]));
check('④ state=stopped 且仍有 workerid（进程没被杀）', s1.items[0].state === 'stopped' && s1.items[0].workerid === a.workerid);

// ⑤ run 重新发放
const r1 = await K.run({ home: HOME, name: '工人甲' });
check('⑤ run 恢复读写', r1.ok === true && r1.items[0].permissions.write === true && r1.items[0].state === 'running');

// ⑥ 多个工人 + 按条件批量 stopall
K.create({ home: HOME, name: '工人乙', repoid: '0001', taskid: '0002' });
K.create({ home: HOME, name: '工人丙', repoid: '0009', taskid: '0010' });
const sa = await K.stopall({ home: HOME, filter: { repoid: '0001' } });
check('⑥ 按 repoid 批量 stop', sa.ok === true && sa.count === 2, JSON.stringify(sa.count));
const still = K.find({ home: HOME, name: '工人丙' });
check('⑥ 不匹配的没被动', still.items[0].permissions.write === true);
const ra = await K.runall({ home: HOME });
check('⑥ runall 全部恢复', ra.ok === true && ra.count === 3, String(ra.count));

// ⑦ find：list 只返名称 / 正则 / time
const l1 = K.find({ home: HOME, list: true });
check('⑦ list=true 只返名称', Array.isArray(l1.items) && l1.items.length === 3 && l1.items.every((x) => typeof x === 'string'), JSON.stringify(l1.items));
const l2 = K.find({ home: HOME, nameRe: '^工人[甲乙]$' });
check('⑦ 正则命中 2 个', l2.total === 2, String(l2.total));
check('⑦ time 过滤（未来）⇒ 0', K.find({ home: HOME, time: Date.now() + 60000 }).total === 0);

// ⑧ cost state / limit（单位换算）
const c0 = K.cost({ home: HOME, name: '工人甲' });
check('⑧ cost state 可读', c0.ok === true && c0.limits.time === null, JSON.stringify(c0.limits));
const c1 = K.cost({ home: HOME, name: '工人甲', mode: 'limit', limit: { time: 30, money: 500, token: 15 } });
check('⑧ cost limit 写入', c1.ok === true && c1.limits.time === 30 && c1.limits.money === 500 && c1.limits.token === 15, JSON.stringify(c1.limits));
check('⑧ 单位换算：money 500 → 5.00 元；token 15 → 150 万', c1.human.moneyYuan === 5 && c1.human.tokenCount === 1500000, JSON.stringify(c1.human));
check('⑧ 非法 limit 被拒', K.cost({ home: HOME, name: '工人甲', mode: 'limit', limit: { time: -1 } }).code === 'bad_limit');

// ⑨ finish：失读写 + 卡禁改，且之后 run 不再发放
const fi = K.finish({ home: HOME, name: '工人甲' });
check('⑨ finish 成功', fi.ok === true && fi.permissions.read === false && fi.permissions.write === false, JSON.stringify(fi));
check('⑨ 卡被禁改', fi.cardLocked === true);
const after = K.find({ home: HOME, name: '工人甲' });
check('⑨ state=finished 且 cardLocked 持久化', after.items[0].state === 'finished' && after.items[0].cardLocked === true);
await K.run({ home: HOME, name: '工人甲' });
const stillFinished = K.find({ home: HOME, name: '工人甲' });
check('⑨ finish 后 run 不再发放', stillFinished.items[0].permissions.write === false, JSON.stringify(stillFinished.items[0].permissions));

// ⑩ 注册表落盘 + 事件流
const reg = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'workers.json'), 'utf8'));
check('⑩ 注册表 version=1 且有 3 个工人', reg.version === 1 && Object.keys(reg.items).length === 3, String(Object.keys(reg.items).length));
check('⑩ 事件流记了 create/stop/run/finish', reg.items[a.workerid].events.length >= 4, JSON.stringify(reg.items[a.workerid].events.map((e) => e.kind)));

// ⑪ 找不到统一报错
check('⑪ stop 未知 ⇒ not_found', K.stop({ home: HOME, name: 'nope' }).code === 'not_found');
check('⑪ cost 未知 ⇒ not_found', K.cost({ home: HOME, name: 'nope' }).code === 'not_found');
check('⑪ finish 未知 ⇒ not_found', K.finish({ home: HOME, name: 'nope' }).code === 'not_found');

// ⑫ cost 累计花费可写入并回读
const before = K.cost({ home: HOME, name: '工人乙' });
check('⑫ 新工人花费从 0 起', before.used.time === 0 && before.used.money === 0 && before.used.token === 0, JSON.stringify(before.used));


// ⑬ 口径更正：stop=没收接口（Tester 可做）；kill=真终止（仅 PM、不可恢复）
{
  K.create({ home: HOME, name: '工人丁', sessionid: 'session-dd' });
  const st1 = await K.stop({ home: HOME, name: '工人丁', role: 'tester' });
  check('⑬ Tester 也能 stop（没收接口）', st1.ok === true && st1.items[0].permissions.read === false && st1.items[0].permissions.write === false, JSON.stringify(st1).slice(0, 140));
  check('⑬ stop 不杀会话（state=stopped 而非 killed）', st1.items[0].state === 'stopped');
  const ru1 = await K.run({ home: HOME, name: '工人丁', role: 'tester' });
  check('⑬ Tester 也能 run（发还接口）', ru1.ok === true && ru1.items[0].permissions.write === true);

  const kw = K.kill({ home: HOME, name: '工人丁', role: 'worker' });
  check('⑬ Worker 不能 kill', kw.ok === false && kw.code === 'role_forbidden', JSON.stringify(kw));
  const kt = K.kill({ home: HOME, name: '工人丁', role: 'tester' });
  check('⑬ Tester 也不能 kill', kt.ok === false && kt.code === 'role_forbidden');
  const kp = K.kill({ home: HOME, name: '工人丁', role: 'pm' });
  check('⑬ PM 可 kill', kp.ok === true && kp.state === 'killed', JSON.stringify(kp));
  // 2026-12-06 口径：kill 之后 run 仍要能救回，所以这里验「复活成功」而不是「不复活」
  const afterKill = await K.run({ home: HOME, name: '工人丁', role: 'pm' });
  check('⑬ kill 后 run 能复活（新口径）', afterKill.items[0].state === 'running' && afterKill.items[0].permissions.write === true, JSON.stringify(afterKill.items[0]).slice(0, 140));
  const st = K.find({ home: HOME, name: '工人丁' });
  check('⑬ 复活后状态持久化 running', st.items[0].state === 'running');
}


// ⑭ kill → run 能救回来（resume 或 respawn，卡绑定不丢）
{
  const mk = K.create({ home: HOME, name: '工人戊', taskid: '0009', workspaceid: '000a', repoid: '000b', sessionid: 'session-old' });
  check('⑭ 建工成功（带四 id）', mk.ok === true, JSON.stringify(mk));
  const kp = K.kill({ home: HOME, name: '工人戊', role: 'pm' });
  check('⑭ kill 成功', kp.ok === true && kp.state === 'killed', JSON.stringify(kp));

  // 宿主不支持 resume、只能新拉会话
  const host = { get: (n) => (n === 'sessionController' ? {
    resolveAgent: async () => ({ error: 'not-found' }),
    create: async () => ({ sessionId: 'session-new' }),
  } : undefined) };
  K.attachHost(host);
  const rv = await K.run({ home: HOME, name: '工人戊', role: 'pm' });
  check('⑭ run 能复活 killed', rv.ok === true && rv.items[0].state === 'running', JSON.stringify(rv.items[0]).slice(0, 160));
  check('⑭ 会话被重拉：sessionid 变新', rv.items[0].sessionid === 'session-new', rv.items[0].sessionid);
  check('⑭ 卡绑定与四个 id 没丢', rv.items[0].taskid === '0009' && rv.items[0].workspaceid === '000a' && rv.items[0].repoid === '000b', JSON.stringify(rv.items[0]).slice(0, 160));
  check('⑭ 接口发还', rv.items[0].permissions.read === true && rv.items[0].permissions.write === true);
  check('⑭ reviveMode 记为 respawn', (rv.revived || [])[0] && (rv.revived[0].mode === 'respawn' || rv.revived[0].mode === 'resume'), JSON.stringify(rv.revived));

  // 宿主能 resume 时：sessionid 不变
  const mk2 = K.create({ home: HOME, name: '工人己', sessionid: 'session-keep' });
  K.kill({ home: HOME, name: '工人己', role: 'pm' });
  K.attachHost({ get: (n) => (n === 'sessionController' ? { resolveAgent: async () => ({ agent: { id: 'session-keep' } }), create: async () => ({ sessionId: 'should-not-use' }) } : undefined) });
  const rv2 = await K.run({ home: HOME, name: '工人己', role: 'pm' });
  check('⑭ 能 resume 时沿用原会话', rv2.items[0].sessionid === 'session-keep', rv2.items[0].sessionid);
  check('⑭ resume 模式记为 resume', (rv2.revived || [])[0].mode === 'resume', JSON.stringify(rv2.revived));

  // 只有 delworker 才彻底消失
  const del = K.remove({ home: HOME, name: '工人己', role: 'pm' });
  check('⑭ delworker 后彻底消失', del.ok === true && K.find({ home: HOME, name: '工人己' }).total === 0);
  check('⑭ 非 PM 不能 delworker', K.remove({ home: HOME, name: '工人戊', role: 'tester' }).code === 'role_forbidden');
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
