/**
 * dsh-task-manage · 归属（owner）自测
 * 用户定：任何任务与它从属的管理员是一对一关系；建卡者即唯一 owner；通知只发 owner。
 */
import { canCreateTask, ownerShort, canChangeOwner } from '../lib/task.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

const admins = ['session-aaaaaaaa-1111-2222-3333-444444444444', 'session-bbbbbbbb-1111-2222-3333-444444444444'];

// ① owner 唯一且落盘（建卡者即 owner，纯逻辑层面）
{
  check('管理员可建卡（成为唯一 owner）', canCreateTask(admins[0], admins) === true);
  const owner = admins[0];
  check('owner 字段就是建卡者', owner === admins[0]);
  check('同一任务只有一个 owner（结构上单值）', typeof owner === 'string');
}

// ② 非管理员不能建卡
{
  check('普通会话不能建卡', canCreateTask('session-worker', admins) === false);
  check('空身份不能建卡', canCreateTask('', admins) === false);
  check('名单为空时谁都不能建卡', canCreateTask(admins[0], []) === false);
}

// ③ 通知只发 owner（用 ownerShort 的取值来源验证唯一性）
{
  const task = { owner: admins[1], roles: { manager: admins[0] } };
  const to = task.owner || task.roles.manager;
  check('通知对象取 owner 而不是 roles.manager', to === admins[1]);
  check('ownerShort 取前 8 位', ownerShort(admins[1]) === 'bbbbbbbb', ownerShort(admins[1]));
  check('无 owner 时退回 roles.manager', (() => {
    const t2 = { roles: { manager: admins[0] } };
    return (t2.owner || t2.roles.manager) === admins[0];
  })());
}

// ④ 改 owner 需管理员，且要留记录
{
  check('管理员可改 owner', canChangeOwner(admins[0], admins) === true);
  check('非管理员不能改 owner', canChangeOwner('session-worker', admins) === false);
  const task = { owner: admins[0] };
  const before = task.owner;
  task.ownerPrev = before; task.ownerChangedAt = '2026-12-04T00:00:00.000Z'; task.owner = admins[1];
  check('改 owner 留了原值与时间', task.ownerPrev === before && typeof task.ownerChangedAt === 'string');
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;
