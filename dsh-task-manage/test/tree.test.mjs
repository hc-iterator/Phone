/**
 * 侧边栏层级树 · 数据推导自测（只测 lib/tree.js，不碰 React）
 * 跑法：node test/tree.test.mjs
 */
import {
  buildTree, defaultExpanded, toggleExpanded, visibleRows, isDimmed,
  moveNode, diffTree, classifySession, nodeId,
} from '../lib/tree.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('PASS', name); }
  else { fail += 1; console.log('FAIL', name, extra); }
};

const PM = 'session-pm000000-1111-2222-3333-444444444444';
const T1 = 'session-t1000000-1111-2222-3333-444444444444';
const W1 = 'session-w1000000-1111-2222-3333-444444444444';
const W2 = 'session-w2000000-1111-2222-3333-444444444444';

const sessions = [
  { id: PM, title: 'PicoMode', role: 'manager' },
  { id: T1, title: '测试员甲', role: 'tester' },
  { id: W1, title: 'Worker_High1', role: 'worker' },
  { id: W2, title: 'Worker_High2', role: 'worker' },
];

const tasks = [
  {
    id: 'task-aaaa', name: '迁移脚本', owner: PM, lifecycle: 'active',
    roles: { manager: PM, tester: T1, worker: W1 },
    members: [W1, W2],
  },
  {
    id: 'task-bbbb', name: '未绑项目', owner: PM, lifecycle: 'active',
    roles: { manager: PM, tester: null, worker: null },
    members: [],
  },
];

// 1 结构：工作区 → PM → 项目 → 成员
{
  const tree = buildTree({ sessions, tasks }, { workspaceLabel: 'PicoPhone' });
  const ws = tree.workspaces[0];
  ok('1 顶层是工作区', ws.kind === 'workspace' && ws.label === 'PicoPhone');
  const pm = ws.children[0];
  ok('1b 工作区下是 PM', pm.kind === 'pm' && pm.sessionId === PM && pm.label === 'PicoMode');
  ok('1c PM 下两个项目', pm.children.length === 2, JSON.stringify(pm.children.map((c) => c.label)));
  const proj = pm.children.find((c) => c.taskId === 'task-aaaa');
  ok('1d 项目下是 1 个 Tester + 2 个 Worker（按 members 展开）',
    proj.children.length === 3
    && proj.children[0].kind === 'tester'
    && proj.children.filter((c) => c.kind === 'worker').length === 2,
    JSON.stringify(proj.children.map((c) => c.kind)));
}

// 2 「能不能进」与「有没有绑 Tester」是两件事（2026-12-08 用户纠正）
{
  const tree = buildTree({ sessions, tasks });
  const pm = tree.workspaces[0].children[0];
  const noTester = pm.children.find((c) => c.taskId === 'task-bbbb');
  // 核心断言：**没有 tester 字段的卡 unbound=false、可以进入**——旧判据会把整面侧边栏做废
  ok('2 无 tester 字段的卡 unbound=false 且可进入',
    noTester.unbound === false && noTester.canEnter === true && noTester.testerBound === false,
    JSON.stringify({ unbound: noTester.unbound, canEnter: noTester.canEnter, testerBound: noTester.testerBound }));
  ok('2b 有 tester 的卡 testerBound=true 且可进入',
    pm.children.find((c) => c.taskId === 'task-aaaa').testerBound === true);

  // 只有显式标记不可入才禁
  const lockedByField = buildTree({ sessions, tasks: [{ ...tasks[0], id: 'task-lock1', name: '显式锁', entryLocked: true }] })
    .workspaces[0].children[0].children[0];
  ok('2c entryLocked=true 才 unbound=true、禁入', lockedByField.unbound === true && lockedByField.canEnter === false);
  const lockedByRole = buildTree({ sessions, tasks: [{ ...tasks[0], id: 'task-lock2', roles: { ...tasks[0].roles, entryAllowed: false } }] })
    .workspaces[0].children[0].children[0];
  ok('2d roles.entryAllowed=false 也判禁入', lockedByRole.unbound === true && lockedByRole.canEnter === false);

  // 归档项目仍出现在树里，但不可进入（unbound 仍为 false：它不是"没绑 Tester"）
  const archived = buildTree({
    sessions,
    tasks: [{ ...tasks[0], id: 'task-ccc', name: '已归档项目', lifecycle: 'closed' }],
  });
  const p2 = archived.workspaces[0].children[0].children[0];
  ok('2e 归档项目仍在树中', p2.label === '已归档项目', JSON.stringify(p2));
  ok('2f 归档项目不可进入但 unbound=false', p2.canEnter === false && p2.unbound === false, JSON.stringify({ canEnter: p2.canEnter, unbound: p2.unbound }));
}

// 3 折叠/展开
{
  const tree = buildTree({ sessions, tasks });
  const exp = defaultExpanded(tree);
  ok('3 默认展开到 PM 层', exp.has(tree.workspaces[0].id) && exp.has(tree.workspaces[0].children[0].id));
  ok('3b 默认不展开项目层（成员折叠）', !exp.has(nodeId('project', 'task-aaaa')));

  const collapsed = toggleExpanded(exp, tree.workspaces[0].children[0].id);
  ok('3c 折叠后 PM 不在集合里', !collapsed.has(tree.workspaces[0].children[0].id));
  ok('3d toggle 不改入参', exp.has(tree.workspaces[0].children[0].id));

  const rowsExpanded = visibleRows(tree, exp);
  const rowsCollapsed = visibleRows(tree, collapsed);
  ok('3e 折叠后可见行变少', rowsCollapsed.length < rowsExpanded.length,
    `${rowsCollapsed.length} < ${rowsExpanded.length}`);
  ok('3f 可见行带 depth 与 dimmed 标记',
    rowsExpanded.every((r) => typeof r.depth === 'number' && typeof r.dimmed === 'boolean'));
}

// 4 移动（宿主实时改树）
{
  const tree = buildTree({ sessions, tasks });
  const moved = moveNode(tree, { workerSessionId: W2, fromTaskId: 'task-aaaa', toTaskId: 'task-bbbb' });
  const pm = moved.workspaces[0].children[0];
  const a = pm.children.find((c) => c.taskId === 'task-aaaa');
  const b = pm.children.find((c) => c.taskId === 'task-bbbb');
  ok('4 移动后原项目少一个 worker', a.children.filter((c) => c.kind === 'worker').length === 1,
    JSON.stringify(a.children.map((c) => c.label)));
  ok('4b 移动后目标项目多了该 worker', b.children.some((c) => c.sessionId === W2));
  ok('4c moveNode 不改原树', tree.workspaces[0].children[0].children
    .find((c) => c.taskId === 'task-aaaa').children.length === 3);
  const noop = moveNode(tree, { workerSessionId: 'session-none', fromTaskId: 'task-aaaa', toTaskId: 'task-bbbb' });
  ok('4d 移动不存在的会话时原样返回', noop === tree);
}

// 5 刷新：差异
{
  const before = buildTree({ sessions, tasks });
  const after = buildTree({ sessions, tasks: [...tasks, { id: 'task-dddd', name: '新项目', owner: PM, roles: {}, members: [] }] });
  const d = diffTree(before, after);
  ok('5 新增项目被识别', d.added.some((id) => id.includes('task-dddd')) && d.same === false, JSON.stringify(d.added));
  const same = diffTree(before, buildTree({ sessions, tasks }));
  ok('5b 完全没变时 same=true', same.same === true && same.added.length === 0);
}

// 6 归类和边界
{
  ok('6 角色归类', classifySession({ role: 'manager' }) === 'pm'
    && classifySession({ role: 'tester' }) === 'tester'
    && classifySession({ role: 'worker' }) === 'worker'
    && classifySession({}) === 'other');
  const empty = buildTree({});
  ok('6b 空输入不崩，仍返回一个工作区', empty.workspaces.length === 1 && empty.workspaces[0].children.length === 0);
  const noTester = buildTree({ sessions, tasks: [] });
  ok('6c 只有会话没有任务时，PM 仍出现在树上', noTester.workspaces[0].children.some((c) => c.sessionId === PM));
  ok('6d isDimmed 只对未绑项目为真', isDimmed({ kind: 'project', unbound: true }) === true && isDimmed({ kind: 'pm' }) === false);
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exit(fail === 0 ? 0 : 1);
