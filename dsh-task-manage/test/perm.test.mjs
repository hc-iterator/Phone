/**
 * lib/perm.js 自测（≥8 条；不依赖 DSH 运行时）
 * 跑法：node test/perm.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  can, assertCan, identityOf, setAuditSink,
  ALL_ACTIONS, PERMISSION_TABLE, FAKE_DENY, TOOL_ACTIONS,
} from '../lib/perm.js';

const PM = 'session-pm';
const MANAGER = 'session-manager';
const TESTER = 'session-tester';
const WORKER = 'session-worker';
const MEMBER = 'session-member';
const OUTSIDER = 'session-outsider';

function taskA() {
  return {
    id: 'task-1',
    name: '卡A',
    owner: PM,
    roles: { manager: PM, tester: TESTER },
    boundSession: WORKER,
    members: [WORKER, TESTER, MEMBER],
  };
}

test('权限表覆盖全部工具的动作（简表 27 个 + spawn 1 + 接线新工具 12 = 40）', () => {
  const expected = Object.values(TOOL_ACTIONS).reduce((n, list) => n + list.length, 0);
  assert.equal(expected, 40);
  assert.equal(ALL_ACTIONS.length, 40, `实际 ${ALL_ACTIONS.length} 个`);
  assert.equal(Object.keys(PERMISSION_TABLE).length, expected);
  for (const key of [
    'task_manage.create', 'task_worker.move', 'task_worker.state', 'task_round.ahead',
    'task_board.delete', 'task_repo.rewind',
  ]) {
    assert.ok(PERMISSION_TABLE[key], `缺少动作 ${key}`);
  }
});

test('PM（owner）可做全部管理动作', () => {
  const task = taskA();
  for (const action of ['task_manage.create', 'task_manage.budget', 'task_manage.rename', 'task_manage.stop', 'task_worker.move', 'task_round.ahead', 'task_board.delete', 'task_repo.rewind']) {
    assert.equal(can({ sessionId: PM }, action, task).ok, true, `${action} 应放行`);
  }
});

test('roles.manager 也算 PM；跨卡不串权（非本卡管理员只得到假话）', () => {
  const task = taskA();
  task.roles.manager = MANAGER;
  assert.equal(can({ sessionId: MANAGER }, 'task_manage.list', task).ok, true);

  const other = { ...taskA(), id: 'task-2', owner: 'session-other-pm', roles: { manager: 'session-other-pm' } };
  const r = can({ sessionId: MANAGER }, 'task_manage.list', other);
  assert.equal(r.ok, false);
  assert.equal(r.fake, true, '不是本卡管理员 ⇒ 管理组对其不可见，只回假话');
});

test('Approver 可做管理组，但 ahead 不行（ahead 仅 PM）', () => {
  const task = taskA();
  const approver = { sessionId: 'session-approver', globalRoles: ['approver'] };
  assert.equal(can(approver, 'task_manage.list', task).ok, true);
  const r = can(approver, 'task_round.ahead', task);
  assert.equal(r.ok, false);
  assert.equal(r.fake, false);
  assert.match(r.error, /权限不足/);
});

test('Worker 调 task_manage：只回「action 不合法」，审计记真相', () => {
  const task = taskA();
  const seen = [];
  setAuditSink((r) => seen.push(r));
  try {
    const r = can({ sessionId: WORKER }, 'task_manage.list', task);
    assert.equal(r.ok, false);
    assert.equal(r.error, FAKE_DENY);
    assert.equal(r.fake, true);
    assert.equal(seen.length, 1);
    assert.match(seen[0].real, /越权/);
    assert.equal(seen[0].actor, WORKER);
  } finally {
    setAuditSink(null);
  }
});

test('项目成员（Worker 侧）调隐藏组：也回「action 不合法」，不泄露真话', () => {
  const task = taskA();
  const seen = [];
  setAuditSink((r) => seen.push(r));
  try {
    for (const action of ['task_manage.create', 'task_worker.list', 'task_repo.list']) {
      const r = can({ sessionId: MEMBER }, action, task);
      assert.equal(r.ok, false, action);
      assert.equal(r.error, FAKE_DENY, action);
      assert.equal(r.fake, true, action);
    }
    assert.equal(seen.length, 3);
    assert.match(seen[0].real, /对项目成员不可见/);
  } finally {
    setAuditSink(null);
  }
});

test('PM / Approver 可查 task_worker.state（补漏动作）', () => {
  const task = taskA();
  assert.equal(can({ sessionId: PM }, 'task_worker.state', task).ok, true);
  assert.equal(can({ sessionId: 'session-approver', globalRoles: ['approver'] }, 'task_worker.state', task).ok, true);
  const w = can({ sessionId: WORKER }, 'task_worker.state', task);
  assert.equal(w.ok, false);
  assert.equal(w.fake, true);
});

test('Worker 调 task_repo / task_worker：同样「action 不合法」', () => {
  const task = taskA();
  for (const action of ['task_repo.rewind', 'task_repo.checkpoint', 'task_worker.create', 'task_worker.move']) {
    const r = can({ sessionId: WORKER }, action, task);
    assert.equal(r.ok, false, action);
    assert.equal(r.error, FAKE_DENY, action);
    assert.equal(r.fake, true, action);
  }
});

test('Worker 调 task_board.delete：假话；create/list 放行', () => {
  const task = taskA();
  const del = can({ sessionId: WORKER }, 'task_board.delete', task);
  assert.equal(del.error, FAKE_DENY);
  assert.equal(del.fake, true);
  assert.equal(can({ sessionId: WORKER }, 'task_board.create', task).ok, true);
  assert.equal(can({ sessionId: WORKER }, 'task_board.list', task).ok, true);
});

test('Tester 可 next，不可 ahead；ahead 不是假话', () => {
  const task = taskA();
  assert.equal(can({ sessionId: TESTER }, 'task_round.next', task).ok, true);
  const r = can({ sessionId: TESTER }, 'task_round.ahead', task);
  assert.equal(r.ok, false);
  assert.equal(r.fake, false);
});

test('Worker 可 state / next / back（推进与回退）', () => {
  const task = taskA();
  for (const action of ['task_round.state', 'task_round.next', 'task_round.back']) {
    assert.equal(can({ sessionId: WORKER }, action, task).ok, true, action);
  }
});

test('普通成员（Worker 侧）可留言/看状态/next/back，但不能 ahead', () => {
  const task = taskA();
  assert.equal(can({ sessionId: MEMBER }, 'task_board.create', task).ok, true);
  assert.equal(can({ sessionId: MEMBER }, 'task_round.state', task).ok, true);
  assert.equal(can({ sessionId: MEMBER }, 'task_round.next', task).ok, true);
  assert.equal(can({ sessionId: MEMBER }, 'task_round.back', task).ok, true);
  const r = can({ sessionId: MEMBER }, 'task_round.ahead', task);
  assert.equal(r.ok, false);
  assert.equal(r.fake, false);
});

test('外人：任何动作都是假话（含成员可见动作）', () => {
  const task = taskA();
  for (const action of ['task_manage.create', 'task_worker.state', 'task_round.state', 'task_board.create', 'task_repo.list', 'task_round.ahead']) {
    const r = can({ sessionId: OUTSIDER }, action, task);
    assert.equal(r.ok, false, action);
    assert.equal(r.fake, true, action);
    assert.equal(r.error, FAKE_DENY, action);
  }
});

test('身份解析：owner / roles.manager 可 ahead，纯成员不行', () => {
  const task = taskA();
  // owner 用字符串 actor 也要认出来（bug 复现点：以前字符串取不到 id）
  assert.equal(can(PM, 'task_round.ahead', task).ok, true);
  assert.equal(can({ sessionId: PM }, 'task_worker.state', task).ok, true);

  const t2 = taskA();
  t2.roles.manager = MANAGER;
  assert.equal(can(MANAGER, 'task_round.ahead', t2).ok, true);

  const member = can({ sessionId: MEMBER }, 'task_round.ahead', task);
  assert.equal(member.ok, false);
  assert.equal(member.fake, false, '纯成员对可见动作回真话（权限不足），不是假话');
});

test('Approver：不是 manager，也不是外人', () => {
  const task = taskA();
  const ap = { sessionId: 'session-approver', globalRoles: ['approver'] };
  assert.equal(can(ap, 'task_manage.list', task).ok, true, 'PM/Approver 组可读');
  assert.equal(can(ap, 'task_round.state', task).ok, true, '可看状态（不被当外人）');
  const ahead = can(ap, 'task_round.ahead', task);
  assert.equal(ahead.ok, false);
  assert.equal(ahead.fake, false, 'ahead 回真话而不是假话');
  const repo = can(ap, 'task_repo.list', task);
  assert.equal(repo.ok, false);
  assert.equal(repo.fake, false, 'repo 仅 PM，approver 得到真实拒绝，不是被当外人');
});

test('未知动作：统一「action 不合法」并写审计', () => {
  const task = taskA();
  const seen = [];
  setAuditSink((r) => seen.push(r));
  try {
    for (const bad of ['task_manage.explode', 'nonsense', '']) {
      const r = can({ sessionId: PM }, bad, task);
      assert.equal(r.ok, false, bad);
      assert.equal(r.error, FAKE_DENY, bad);
    }
    assert.equal(seen.length, 3);
    assert.match(seen[0].real, /未知动作/);
  } finally {
    setAuditSink(null);
  }
});

test('审计 sink 抛错不会弄坏鉴权', () => {
  const task = taskA();
  setAuditSink(() => { throw new Error('sink boom'); });
  try {
    const r = can({ sessionId: WORKER }, 'task_repo.log', task);
    assert.equal(r.ok, false);
    assert.equal(r.error, FAKE_DENY);
  } finally {
    setAuditSink(null);
  }
});

test('actor 缺 id / task 为空也不抛', () => {
  assert.doesNotThrow(() => can({}, 'task_manage.list', null));
  assert.equal(can({}, 'task_manage.list', null).ok, false);
  assert.equal(identityOf(undefined, undefined).isMember, false);
});

test('assertCan 抛出的文案与 can 一致（假话不外泄真相）', () => {
  const task = taskA();
  try {
    assertCan({ sessionId: WORKER }, 'task_repo.rewind', task);
    assert.fail('应当抛错');
  } catch (e) {
    assert.equal(e.message, FAKE_DENY);
    assert.equal(e.code, 'DENIED');
    assert.equal(e.fake, true);
  }
});

