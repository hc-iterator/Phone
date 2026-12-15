/** lib/rounds.js 自测：分域 ahead/back + round new/back/find/delete + pio state */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as R from '../lib/rounds.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rds-'));
process.env.DSH_HOME = HOME;

// ① round new：以 commitname 为单位
const n1 = R.createRound({ home: HOME, commitname: 'c-0001', name: '第一轮' });
check('① 新建轮成功', n1.ok === true && n1.commitname === 'c-0001', JSON.stringify(n1));
check('① 三态初始为 not_started', R.state({ home: HOME, commitname: 'c-0001' }).stages.exploring === 'not_started');
check('① 重名 commitname 被拒', R.createRound({ home: HOME, commitname: 'c-0001' }).code === 'commitname_taken');
check('① 空 commitname 被拒', R.createRound({ home: HOME, commitname: '' }).code === 'bad_commitname');

// ② ahead 分域：PM 推 exploring / Worker 不能推 exploring
check('② PM 可推 exploring', R.ahead({ home: HOME, commitname: 'c-0001', stage: 'exploring', role: 'pm' }).ok === true);
const wExplr = R.ahead({ home: HOME, commitname: 'c-0001', stage: 'coding', role: 'worker' });
check('② Worker 可推 coding', wExplr.ok === true, JSON.stringify(wExplr));
check('② ahead 后自动把 testing 点起来', wExplr.stages.testing === 'running', JSON.stringify(wExplr.stages));
const tCoding = R.ahead({ home: HOME, commitname: 'c-0001', stage: 'coding', role: 'tester' });
check('② Tester 不能推 coding', tCoding.ok === false && tCoding.code === 'domain_forbidden', JSON.stringify(tCoding));
const wTesting = R.ahead({ home: HOME, commitname: 'c-0001', stage: 'testing', role: 'worker' });
check('② Worker 不能推 testing', wTesting.ok === false && wTesting.code === 'domain_forbidden');
const tTesting = R.ahead({ home: HOME, commitname: 'c-0001', stage: 'testing', role: 'tester' });
check('② Tester 可推 testing，且全完成', tTesting.ok === true && tTesting.stages.testing === 'completed', JSON.stringify(tTesting.stages));
check('② PM 例外：可推任意域（新轮验证）', (() => {
  R.createRound({ home: HOME, commitname: 'c-0002' });
  return R.ahead({ home: HOME, commitname: 'c-0002', stage: 'exploring', role: 'pm' }).ok === true
    && R.ahead({ home: HOME, commitname: 'c-0002', stage: 'coding', role: 'pm' }).ok === true
    && R.ahead({ home: HOME, commitname: 'c-0002', stage: 'testing', role: 'pm' }).ok === true;
})());

// ③ ahead 不能跳格
R.createRound({ home: HOME, commitname: 'c-0003' });
const skip = R.ahead({ home: HOME, commitname: 'c-0003', stage: 'testing', role: 'pm' });
check('③ 跳过前置阶段被拒', skip.ok === false && skip.code === 'stage_blocked', JSON.stringify(skip));

// ④ back 分域：Worker 可退 coding 与 exploring（自己域 + 向前域）
const b1 = R.back({ home: HOME, commitname: 'c-0001', stage: 'coding', role: 'worker' });
check('④ Worker 可退 coding', b1.ok === true && b1.stages.coding === 'running', JSON.stringify(b1));
check('④ 退 coding 时 testing 回到 not_started', b1.stages.testing === 'not_started');
const b2 = R.back({ home: HOME, commitname: 'c-0001', stage: 'exploring', role: 'worker' });
check('④ Worker 可退 exploring（向前域）', b2.ok === true, JSON.stringify(b2));
const b3 = R.back({ home: HOME, commitname: 'c-0001', stage: 'testing', role: 'worker' });
check('④ Worker 不能退 testing', b3.ok === false && b3.code === 'domain_forbidden', JSON.stringify(b3));
const b4 = R.back({ home: HOME, commitname: 'c-0001', stage: 'coding', role: 'tester' });
check('④ Tester 可退 coding（向前域）', b4.ok === true);
const b5 = R.back({ home: HOME, commitname: 'c-0001', stage: 'testing', role: 'other' });
check('④ 无关角色不能退任何域', b5.ok === false && b5.code === 'role_forbidden');

// ⑤ round back：整轮回退到另一个 commitname
R.createRound({ home: HOME, commitname: 'c-0004' });
R.ahead({ home: HOME, commitname: 'c-0004', stage: 'exploring', role: 'pm' });
const rb = R.rollback({ home: HOME, commitname: 'c-0001', to: 'c-0004' });
check('⑤ 整轮回退成功', rb.ok === true && rb.restoredFrom === 'c-0004', JSON.stringify(rb));
check('⑤ 回退后三态等于目标轮（目标轮 exploring 已 ahead ⇒ coding 被点成 running）', rb.stages.exploring === 'completed' && rb.stages.coding === 'running', JSON.stringify(rb.stages));
check('⑤ 缺 to 被拒', R.rollback({ home: HOME, commitname: 'c-0001' }).code === 'bad_target');
check('⑤ 目标不存在被拒', R.rollback({ home: HOME, commitname: 'c-0001', to: 'nope' }).code === 'not_found');

// ⑥ round find：name / 正则 / time
R.createRound({ home: HOME, commitname: 'c-0005', name: '第五轮' });
check('⑥ 按 name 找到', R.find({ home: HOME, name: '第五轮' }).total === 1);
check('⑥ 正则至少命中 1 个', R.find({ home: HOME, nameRe: '第.*轮' }).total >= 1);
check('⑥ time 过滤（未来）⇒ 0', R.find({ home: HOME, time: Date.now() + 60000 }).total === 0);
check('⑥ 非法正则被拒', R.find({ home: HOME, nameRe: '[' }).code === 'bad_regex');

// ⑦ round delete：仅 PM
const delworker = R.remove({ home: HOME, commitname: 'c-0005', role: 'worker' });
check('⑦ Worker 不能删轮', delworker.ok === false && delworker.code === 'role_forbidden');
const delpm = R.remove({ home: HOME, commitname: 'c-0005', role: 'pm' });
check('⑦ PM 可删轮', delpm.ok === true && delpm.commitname === 'c-0005', JSON.stringify(delpm));
check('⑦ 删完就找不到', R.state({ home: HOME, commitname: 'c-0005' }).code === 'not_found');

// ⑧ pio state
const st = R.state({ home: HOME, commitname: 'c-0001' });
check('⑧ state 返回三态', st.ok === true && typeof st.stages.exploring === 'string', JSON.stringify(st));
check('⑧ state 带 history 行数', typeof st.historyRows === 'number' && st.historyRows > 0, String(st.historyRows));

// ⑨ 落盘与事件流
const reg = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'rounds.json'), 'utf8'));
check('⑨ 注册表 version=1 且有轮次', reg.version === 1 && Object.keys(reg.rounds).length >= 3, String(Object.keys(reg.rounds).length));
check('⑨ ahead/back 都进了 history', reg.rounds['c-0001'].history.some((h) => h.kind === 'ahead') && reg.rounds['c-0001'].history.some((h) => h.kind === 'back'));

// ⑩ 非法 stage
check('⑩ 非法 stage 被拒（ahead）', R.ahead({ home: HOME, commitname: 'c-0001', stage: 'nope', role: 'pm' }).code === 'bad_stage');
check('⑩ 非法 stage 被拒（back）', R.back({ home: HOME, commitname: 'c-0001', stage: 'nope', role: 'pm' }).code === 'bad_stage');
check('⑩ 找不到轮次统一 not_found', R.ahead({ home: HOME, commitname: 'zzz', stage: 'coding', role: 'pm' }).code === 'not_found');

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
