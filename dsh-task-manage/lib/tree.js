/**
 * 侧边栏层级树（纯数据推导，零 IO、零 React）
 * ===========================================================================
 * 手稿 P05 的结构：工作区 → PM → 项目（Tester / Worker）。
 *
 * 三条硬约定：
 *   1. **不新建数据源**：只把"现有会话列表 + 现有任务卡列表"这两份已有数据
 *      重新组织成树。树不是真相，它只是同一批数据的另一种视图——多存一份就会
 *      出现"树说有、卡里没有"的分叉。
 *   2. **未绑 Tester 的项目**：浅色 + 禁止进入（`unbound:true, canEnter:false`），
 *      且**不继承"归档隐藏"**——归档是列表的折叠规则，不该让它从树上消失，
 *      否则你会看到"项目还在、卡也没删，但树里不见了"这种鬼故事。
 *   3. **移动/刷新**由宿主调 `moveNode` / `diffTree` 完成，前端只负责按返回值重绘，
 *      不自己在本地改结构（本地改会和下一轮推导打架）。
 */

/** 一个节点的稳定 id（用于展开状态与移动）。 */
export function nodeId(kind, key) {
  return `${kind}:${key}`;
}

/**
 * 把一个会话归到 PM 还是项目成员。
 * 认不出的就当普通成员——宁可多显示一个节点，也不要悄悄吞掉一个会话。
 */
export function classifySession(session) {
  const role = String((session && (session.role || session.identity)) || '').toLowerCase();
  if (role === 'manager' || role === 'pm' || role === 'approver') return 'pm';
  if (role === 'tester') return 'tester';
  if (role === 'worker') return 'worker';
  return 'other';
}

/**
 * 构建树。
 *
 * @param {{sessions?:Array, tasks?:Array}} input
 *   sessions: [{ id, title, role?, workspace? }]
 *   tasks:    [{ id, name, owner, roles:{manager,tester,worker}, members:[], boundSession, lifecycle }]
 * @param {{workspaceLabel?:string}} opts
 * @returns {{workspaces:Array, index:Map}}
 */
export function buildTree(input = {}, opts = {}) {
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const tasks = Array.isArray(input.tasks) ? input.tasks : [];
  const byId = new Map(sessions.map((s) => [String(s.id), s]));
  const index = new Map();

  /** PM（任务卡的 owner）→ 其名下项目 */
  const pmMap = new Map();
  for (const t of tasks) {
    const owner = String(t.owner || t.roles?.manager || '');
    if (!pmMap.has(owner)) pmMap.set(owner, []);
    pmMap.get(owner).push(t);
  }

  // 没有任务的会话也要能出现在树上（否则"新建的会话"会像丢了）
  for (const s of sessions) {
    if (classifySession(s) === 'pm' && !pmMap.has(String(s.id))) pmMap.set(String(s.id), []);
  }

  const pmNodes = [];
  for (const [pmId, ownedTasks] of pmMap) {
    const pmSession = byId.get(pmId);
    const pmNode = {
      id: nodeId('pm', pmId),
      kind: 'pm',
      label: (pmSession && pmSession.title) || pmId || '（未命名 PM）',
      sessionId: pmId,
      exists: Boolean(pmSession),
      children: [],
    };
    index.set(pmNode.id, pmNode);

    for (const t of ownedTasks) {
      const projectId = String(t.id || t.name || '');
      const testerId = String((t.roles && t.roles.tester) || '');
      const members = Array.isArray(t.members) ? t.members.map(String) : [];
      const workerIds = members.filter((m) => m !== testerId && m !== pmId);

      /*
       * 「能不能进」与「有没有绑 Tester」是两件事，2026-12-08 用户纠正：
       *   · 旧判据"roles.tester 为空 = unbound = 禁入"是错的——现有卡本来就没有 tester
       *     字段，于是一整面侧边栏全禁，等于把这个功能做废；
       *   · 新判据：**只有显式标记不可入才禁**（entryLocked / locked / roles.entryAllowed=false），
       *     外加 lifecycle 非 active（closed / cancelled / paused 之外）也不可入；
       *   · 没绑 Tester 只是"还没配检查者"，标 testerBound=false 给界面做提示，
       *     不影响进入。
       */
      const lifecycle = String(t.lifecycle || 'active');
      const locked = t.entryLocked === true
        || t.locked === true
        || Boolean(t.roles && t.roles.entryAllowed === false);
      const testerBound = testerId !== '';

      const project = {
        id: nodeId('project', projectId),
        kind: 'project',
        label: String(t.name || projectId || '（未命名项目）'),
        taskId: projectId,
        pmId,
        lifecycle,
        // unbound 现在只表示"被显式锁住、点不进"，不再是"没绑 Tester"
        unbound: locked,
        // 没绑 Tester：仅作界面提示（例如灰字"待绑 Tester"），不阻断进入
        testerBound,
        canEnter: !locked && lifecycle === 'active',
        children: [],
      };

      if (testerId !== '') {
        const ts = byId.get(testerId);
        const testerNode = {
          id: nodeId('tester', `${projectId}/${testerId}`),
          kind: 'tester',
          label: (ts && ts.title) || testerId,
          sessionId: testerId,
          exists: Boolean(ts),
          children: [],
        };
        index.set(testerNode.id, testerNode);
        project.children.push(testerNode);
      }
      for (const wid of workerIds) {
        const ws = byId.get(wid);
        const workerNode = {
          id: nodeId('worker', `${projectId}/${wid}`),
          kind: 'worker',
          label: (ws && ws.title) || wid,
          sessionId: wid,
          exists: Boolean(ws),
          children: [],
        };
        index.set(workerNode.id, workerNode);
        project.children.push(workerNode);
      }
      index.set(project.id, project);
      pmNode.children.push(project);
    }
    pmNodes.push(pmNode);
  }

  const workspace = {
    id: nodeId('workspace', opts.workspaceLabel || 'default'),
    kind: 'workspace',
    label: opts.workspaceLabel || '工作区',
    children: pmNodes,
  };
  index.set(workspace.id, workspace);

  return { workspaces: [workspace], index };
}

/** 默认全部展开到"项目"这一层，成员节点折叠（项目一多会太长）。 */
export function defaultExpanded(tree) {
  const set = new Set();
  for (const ws of (tree && tree.workspaces) || []) {
    set.add(ws.id);
    for (const pm of ws.children) set.add(pm.id);
  }
  return set;
}

/** 折叠/展开一个节点（返回新集合，不改入参）。 */
export function toggleExpanded(expanded, id) {
  const next = new Set(expanded || []);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/**
 * 只保留"可进入"的路径：给"禁止进入"的项目用。
 * 返回该节点及其子孙是否应当被置灰（仅当被显式锁住）。
 */
export function isDimmed(node) {
  if (!node) return false;
  if (node.kind === 'project') return node.unbound === true;
  return false;
}

/** 拍平成可见行（按展开状态过滤），供渲染层直接 map。 */
export function visibleRows(tree, expanded, depth = 0, out = []) {
  const set = expanded instanceof Set ? expanded : new Set(expanded || []);
  const walk = (node, d) => {
    out.push({ id: node.id, kind: node.kind, label: node.label, depth: d, dimmed: isDimmed(node), canEnter: node.kind === 'project' ? node.canEnter : true, raw: node });
    if (!set.has(node.id)) return;
    for (const child of node.children || []) walk(child, d + 1);
  };
  for (const ws of (tree && tree.workspaces) || []) walk(ws, depth);
  return out;
}

/**
 * 移动节点（供 task-manage 实时改树）：把某 Worker 从一个项目挪到另一个项目。
 * 纯函数：返回新树，不动入参。
 */
export function moveNode(tree, { workerSessionId, fromTaskId, toTaskId } = {}) {
  if (!tree || !workerSessionId || !toTaskId) return tree;
  const moved = [];
  const next = {
    ...tree,
    workspaces: tree.workspaces.map((ws) => ({
      ...ws,
      children: ws.children.map((pm) => ({
        ...pm,
        children: pm.children.map((project) => {
          const kids = (project.children || []).filter((c) => {
            const hit = c.kind === 'worker' && c.sessionId === workerSessionId
              && (fromTaskId === undefined || project.taskId === fromTaskId);
            if (hit) moved.push(c);
            return !hit;
          });
          return { ...project, children: kids };
        }),
      })),
    })),
  };
  if (moved.length === 0) return tree;
  for (const ws of next.workspaces) {
    for (const pm of ws.children) {
      for (const project of pm.children) {
        if (project.taskId === toTaskId) project.children = [...project.children, ...moved];
      }
    }
  }
  return next;
}

/**
 * 结构差异（供"刷新"用）：比较新旧树，返回需要重绘的最少信息。
 * 只比 id 集合与关键字段，不深度比较 label 之类容易抖的东西。
 */
export function diffTree(before, after) {
  const idsOf = (tree) => {
    const s = new Map();
    const walk = (n) => { s.set(n.id, n); for (const c of n.children || []) walk(c); };
    for (const ws of (tree && tree.workspaces) || []) walk(ws);
    return s;
  };
  const a = idsOf(before);
  const b = idsOf(after);
  const added = [...b.keys()].filter((k) => !a.has(k));
  const removed = [...a.keys()].filter((k) => !b.has(k));
  const changed = [...b.keys()].filter((k) => a.has(k) && (
    a.get(k).label !== b.get(k).label
    || a.get(k).canEnter !== b.get(k).canEnter
    || a.get(k).dimmed !== b.get(k).dimmed
  ));
  return { added, removed, changed, same: added.length === 0 && removed.length === 0 && changed.length === 0 };
}
