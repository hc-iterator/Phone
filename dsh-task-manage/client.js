/**
 * 侧边栏层级树（Client 半）
 * ===========================================================================
 * 手稿 P05：工作区 → PM → 项目（Tester / Worker），可展开折叠。
 *
 * 分工（刻意如此）：
 *   · **结构由宿主算**：GET /.dsh-task-tree/data 返回已经建好的树
 *     （宿主侧 lib/tree.js，唯一一份推导逻辑）；
 *   · **前端只负责画**：本文件里那点 walkTree 只做"按展开状态拍平"，
 *     不改结构、不判断归属——避免前后端各有一套分类规则。
 *
 * 把数据适配器挂到 `window.__dshTaskTree`，宿主若要推送变更可直接调 `refresh()`。
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-task-manage/tree',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo } = React;

    const API = '/.dsh-task-tree/data';

    /** 取树快照；失败返回 {ok:false, error}，界面如实显示原因。 */
    async function fetchSnapshot() {
      try {
        const res = await fetch(API, { headers: { accept: 'application/json' } });
        const body = await res.json();
        if (!body || body.ok === false) return { ok: false, error: (body && body.error) || `HTTP ${res.status}` };
        return body;
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
    }

    /**
     * 按展开集合把树拍平成可见行。
     * 只读树、只挑行，**不修改**任何节点。
     */
    function walkTree(tree, expanded) {
      const out = [];
      const walk = (node, depth) => {
        const dim = node.kind === 'project' && node.unbound === true;
        out.push({
          id: node.id,
          kind: node.kind,
          label: node.label,
          depth,
          dimmed: dim,
          canEnter: node.kind === 'project' ? node.canEnter !== false : true,
          hasChildren: Array.isArray(node.children) && node.children.length > 0,
        });
        if (!expanded.has(node.id)) return;
        for (const child of node.children || []) walk(child, depth + 1);
      };
      for (const ws of (tree && tree.workspaces) || []) walk(ws, 0);
      return out;
    }

    function Caret(props) {
      return h('span', {
        style: {
          display: 'inline-block',
          width: '12px',
          textAlign: 'center',
          transition: 'transform .12s',
          transform: props.open ? 'rotate(90deg)' : 'none',
          color: 'var(--dsw-alias-label-tertiary)',
        },
      }, '▶');
    }

    const KIND_ICON = { workspace: '▣', pm: '◆', project: '▤', tester: '✓', worker: '·' };

    /** 单行：未绑 Tester 的项目整行变浅且不可点，但**仍然显示**。 */
    function Row(props) {
      const { row, open, onToggle } = props;
      const dim = row.dimmed === true;
      return h('div', {
        role: 'treeitem',
        'aria-expanded': row.hasChildren ? open : undefined,
        'aria-disabled': row.canEnter === false ? 'true' : undefined,
        title: dim ? '未绑定 Tester：入口尚未建立，暂不可进入' : undefined,
        onClick: () => { if (row.hasChildren) onToggle(row.id); },
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          padding: '4px 8px',
          paddingLeft: `${8 + row.depth * 14}px`,
          borderRadius: '6px',
          cursor: row.hasChildren ? 'pointer' : 'default',
          fontSize: row.depth === 0 ? '13px' : '12px',
          fontWeight: row.depth <= 1 ? 500 : 400,
          color: dim ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-label-primary)',
          opacity: dim ? 0.55 : 1,
          userSelect: 'none',
        },
        onMouseEnter: (e) => { e.currentTarget.style.background = 'var(--dsw-alias-interactive-bg-hover)'; },
        onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent'; },
      },
        row.hasChildren ? h(Caret, { open }) : h('span', { style: { width: '12px' } }),
        h('span', { style: { width: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, KIND_ICON[row.kind] || '·'),
        h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.label),
        dim ? h('span', { style: { fontSize: '10px', color: 'var(--dsw-alias-label-tertiary)' } }, '未绑 Tester') : null);
    }

    function TaskTree() {
      const [snap, setSnap] = useState(null);
      const [expanded, setExpanded] = useState(() => new Set());
      const [err, setErr] = useState('');
      const [ready, setReady] = useState(false);

      const load = useCallback(async () => {
        const body = await fetchSnapshot();
        if (!body.ok) { setErr(body.error || '读取失败'); setReady(true); return; }
        setSnap(body);
        setExpanded((prev) => (prev.size === 0 ? new Set(body.expanded || []) : prev));
        setErr('');
        setReady(true);
      }, []);

      useEffect(() => { load(); }, [load]);

      // 宿主可随时调 window.__dshTaskTree.refresh() 让树重取
      useEffect(() => {
        if (typeof window === 'undefined') return () => {};
        window.__dshTaskTree = {
          refresh: () => { load(); },
          getData: fetchSnapshot,
          last: () => snap,
        };
        const timer = setInterval(() => { load(); }, 30000); // 30 秒兜底刷新
        return () => { clearInterval(timer); };
      }, [load, snap]);

      const rows = useMemo(() => (snap ? walkTree(snap.tree, expanded) : []), [snap, expanded]);
      const toggle = (id) => setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });

      if (!ready) return h('div', { style: { padding: '12px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, '读取中…');
      if (err) {
        return h('div', { style: { padding: '12px' } },
          h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, '层级树暂不可用'),
          h('div', { style: { marginTop: '4px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, err));
      }
      if (rows.length === 0) return h('div', { style: { padding: '12px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, '还没有项目');
      return h('div', { role: 'tree', style: { padding: '4px 0' } },
        rows.map((row) => h(Row, { key: row.id, row, open: expanded.has(row.id), onToggle: toggle })));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          ctx.slots.inject('sidebar.section', () => ctx.slots.register(
            { name: 'sidebar.section', id: 'task-tree', order: 70, label: '项目层级' }, TaskTree));
        } catch { /* 没有该槽位就静默跳过，别影响别人的侧边栏 */ }
      },
      TaskTree,
    };
  },
});
