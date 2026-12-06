/**
 * @local/dsh-session-trash —— 会话回收站（Client 半）
 * ======================================================================
 * 只做 UI：侧栏更多菜单里的「删除」，以及设置页里的「回收站」。
 * 数据与清理全在 Host 半；这里通过 /plugin/session-trash 读写。
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-session-trash',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo } = React;

    const API = '/plugin/session-trash';

    // ---------------------------------------------------------------- i18n
    const DICTS = {
      zh: {
        menuDelete: '删除',
        menuDeleteHint: '移入回收站，可恢复',
        sectionLabel: '回收站',
        title: '回收站',
        intro: '删除的会话会在这里保留 30 天，之后自动清除。',
        empty: '回收站是空的。',
        loading: '正在读取…',
        restoreSelected: '恢复选中',
        purgeSelected: '清空选中',
        purgeAll: '一键清空',
        colName: '会话',
        colDeleted: '删除时间',
        colLeft: '剩余',
        daysLeft: (n) => `剩余 ${n} 天`,
        confirmDeleteTitle: '删除这个会话？',
        confirmDeleteBody: (name) => `「${name || '未命名会话'}」将移入回收站，30 天内可以恢复。`,
        confirmPurgeTitle: '永久清空？',
        confirmPurgeBody: (n) => `选中的 ${n} 个会话将被永久删除，无法恢复。`,
        confirmPurgeAllTitle: '清空整个回收站？',
        confirmPurgeAllBody: '回收站里的所有会话将被永久删除，无法恢复。',
        confirmRestore: '恢复',
        cancel: '取消',
        delete: '删除',
        purge: '永久清空',
        failed: '操作失败：',
        refresh: '刷新',
        gateLabel: '允许 Agent 删除会话',
        gateOpenUntil: (time) => `Agent 已获准删除，${time} 自动收回`,
        gateClosedHint: 'Agent 已被封死：菜单里的删除对你照常可用，Agent 调用会被拒绝',
        gateOn: 'Agent 已获准',
        gateOff: 'Agent 被封死',
        gateOpenBtn: '打开删除通道',
        gateCloseBtn: '立即关闭',
      },
      en: {
        menuDelete: 'Delete',
        menuDeleteHint: 'Move to recycle bin (restorable)',
        sectionLabel: 'Recycle Bin',
        title: 'Recycle Bin',
        intro: 'Deleted conversations stay here for 30 days, then are removed automatically.',
        empty: 'The recycle bin is empty.',
        loading: 'Loading…',
        restoreSelected: 'Restore selected',
        purgeSelected: 'Delete selected',
        purgeAll: 'Empty bin',
        colName: 'Conversation',
        colDeleted: 'Deleted',
        colLeft: 'Retention',
        daysLeft: (n) => `${n} days left`,
        confirmDeleteTitle: 'Delete this conversation?',
        confirmDeleteBody: (name) => `“${name || 'Untitled'}” moves to the recycle bin and can be restored within 30 days.`,
        confirmPurgeTitle: 'Delete permanently?',
        confirmPurgeBody: (n) => `${n} selected conversation(s) will be permanently deleted and cannot be restored.`,
        confirmPurgeAllTitle: 'Empty the recycle bin?',
        confirmPurgeAllBody: 'Every conversation in the recycle bin will be permanently deleted and cannot be restored.',
        confirmRestore: 'Restore',
        cancel: 'Cancel',
        delete: 'Delete',
        purge: 'Delete permanently',
        failed: 'Failed: ',
        refresh: 'Refresh',
        gateLabel: 'Allow the agent to delete conversations',
        gateOpenUntil: (time) => `Agent may delete until ${time}`,
        gateClosedHint: 'Agent sealed: the menu deletion still works for you, but the agent call is refused',
        gateOn: 'Agent allowed',
        gateOff: 'Agent sealed',
        gateOpenBtn: 'Open the delete channel',
        gateCloseBtn: 'Close now',
      },
    };
    let LANG = 'zh';
    function t(key, ...args) {
      const dict = DICTS[LANG] || DICTS.zh;
      const value = dict[key] !== undefined ? dict[key] : DICTS.zh[key];
      if (typeof value === 'function') return value(...args);
      return value !== undefined ? value : key;
    }

    // ------------------------------------------------------------- confirm
    // 菜单项在下拉里，弹窗不能渲染在它内部（菜单一关就没了），
    // 所以放模块级 store，由 shell.overlay 里的 ConfirmHost 渲染。
    const confirmListeners = new Set();
    let confirmSpec = null;
    function notifyConfirm() {
      for (const listener of confirmListeners) listener(confirmSpec);
    }
    function openConfirm(spec) {
      confirmSpec = spec;
      notifyConfirm();
    }
    function closeConfirm() {
      confirmSpec = null;
      notifyConfirm();
    }

    // ----------------------------------------------------------------- api
    async function api(method, sub, body) {
      const res = await fetch(API + (sub || ''), {
        method,
        credentials: 'same-origin',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      // Host 的失败是「200 + {ok:false,error}」，不抛就会静默成功，必须翻成异常。
      if (data && data.ok === false) throw new Error(data.error || '操作失败');
      return data;
    }

    /**
     * 删除/恢复之后让客户端知道这条会话变了。
     *
     * 注意：不能刷新页面——删除一个项目让整个界面重载是不可接受的代价。
     * Host 的 listSessions() 每次都扫盘（无缓存），所以服务端状态是新的；
     * 卡住的是客户端快照，而 harness 没有公开的"重取列表"接口。
     * 这里尽力调 refreshProjections：会话已被搬走时它通常失败/返回空，
     * 期望 store 因此把这条键作废，侧栏随之重算。
     */
    /**
     * 把"已删除"的会话 id 发布到进程内全局集合。
     *
     * 侧栏的可见性闸门 `sessionVisible()`（dsh-client-ui-workspace）已经打了一行补丁：
     * 命中 `__DSH_TRASH_HIDDEN__` 的会话直接返回 false，且不受「显示已归档」过滤器影响。
     * 这就是三种状态的落地：正常显示 / 归档（由全局开关决定）/ 已删除（永远不显示）。
     */
    async function publishHidden() {
      try {
        const res = await api('GET', '/deleted');
        const ids = Array.isArray(res && res.ids) ? res.ids : [];
        globalThis.__DSH_TRASH_HIDDEN__ = new Set(ids);
        return ids;
      } catch {
        return [];
      }
    }

    let pluginCtx = null;

    function nudgeList(sessionId) {
      try {
        const sessions = pluginCtx && pluginCtx.get ? pluginCtx.get('sessions') : undefined;
        if (sessions && typeof sessions.refreshProjections === 'function') {
          Promise.resolve(sessions.refreshProjections(sessionId)).catch(() => {});
        }
      } catch {}
    }

    // 归档集合 + 删除闸门状态：菜单项要两个条件同时满足才出现。
    // 侧栏可能一次挂出很多行，所以带 2 秒 TTL + 并发去重。
    let metaCache = { at: 0, ids: new Set(), gate: { open: false, until: 0 } };
    let metaPending = null;
    function sessionMeta() {
      if (Date.now() - metaCache.at < 2000) return Promise.resolve(metaCache);
      if (metaPending) return metaPending;
      metaPending = api('GET', '/archived')
        .then((res) => {
          metaCache = {
            at: Date.now(),
            ids: new Set(res.ids || []),
            gate: res.gate || { open: false, until: 0 },
          };
          return metaCache;
        })
        .finally(() => {
          metaPending = null;
        });
      return metaPending;
    }

    // ----------------------------------------------------------------- css
    const CSS = `
.stx-page{display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary);font-size:13px}
.stx-head{display:flex;flex-direction:column;gap:4px}
.stx-title{font-size:15px;font-weight:600}
.stx-intro{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
.stx-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.stx-spacer{flex:1 1 auto}
.stx-btn{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 12px;font-family:inherit;font-size:12px;line-height:1.4;cursor:pointer}
.stx-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
.stx-btn:disabled{opacity:.45;cursor:default}
.stx-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-border-l1)}
.stx-btn-danger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-state-error-primary)}
.stx-list{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden}
.stx-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1)}
.stx-row:first-child{border-top:0}
.stx-row:hover{background:var(--dsw-alias-bg-layer-2)}
.stx-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stx-sub{color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}
.stx-empty{padding:22px 12px;text-align:center;color:var(--dsw-alias-label-secondary)}
.stx-err{padding:10px 12px;border-radius:8px;color:var(--dsw-alias-state-error-primary);border:1px solid var(--dsw-alias-border-l1)}
.stx-gate{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.stx-gate-label{display:inline-flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;white-space:nowrap}
.stx-gate-hint{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.5}
.stx-gate[data-open="true"]{border-color:var(--dsw-alias-state-warn-primary)}
.stx-gate[data-open="true"] .stx-gate-hint{color:var(--dsw-alias-state-warn-primary)}
.stx-overlay{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)}
.stx-dialog{position:relative;width:min(480px,calc(100vw - 32px));background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:14px;padding:24px;box-shadow:0 20px 48px rgba(0,0,0,.28);display:flex;flex-direction:column;gap:14px}
.stx-dialog-title{font-size:16px;font-weight:600;padding-right:34px}
.stx-dialog-close{position:absolute;top:14px;right:14px;width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:8px;cursor:pointer;font-size:16px;line-height:1}
.stx-dialog-close:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.stx-dialog-body{font-size:14px;line-height:1.65;color:var(--dsw-alias-label-secondary);word-break:break-word}
.stx-dialog-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:8px}
.stx-dialog .stx-btn{height:36px;padding:0 20px;font-size:14px;border-radius:8px}
.stx-btn-primary{background:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-base)}
.stx-btn-primary:hover:not(:disabled){background:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary);filter:brightness(.9)}
.stx-btn-danger{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:#fff}
.stx-btn-danger:hover:not(:disabled){background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);filter:brightness(.92)}
/* 数值照抄 host 的 ._menuItem_（padding 4px 7px / 字号 13-1 / 无固定高度 / radius-md），
   hover 也用同一个 interactive-bg-hover，别用 bg-layer-2。 */
.stx-menu-item{display:flex;align-items:center;gap:6px;width:100%;min-height:30px;box-sizing:border-box;appearance:none;-webkit-appearance:none;padding:4px 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;font-weight:400;line-height:20px;text-align:left;cursor:pointer}
.stx-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.stx-menu-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.stx-menu-item-icon{display:inline-flex;flex:none;width:14px;height:14px;align-items:center;justify-content:center;line-height:0;color:var(--dsw-alias-menu-icon,var(--dsw-alias-label-secondary))}
/* 内联 SVG 默认按文字基线对齐，会在下方留 descender 空隙，图标看着上飘；块级化后才真正居中。 */
.stx-menu-item-icon svg{display:block;width:14px;height:14px}
.stx-menu-item-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stx-menu-item[data-danger="true"] .stx-menu-item-icon,.stx-menu-item[data-danger="true"] .stx-menu-item-label{color:var(--dsw-alias-state-error-primary)}
`;

    function Style() {
      return h('style', null, CSS);
    }

    // ------------------------------------------------------------ confirm UI
    // 一个可复用的对话框，**由触发方就地渲染**。
    // 为什么不做成全局唯一一个：shell.overlay 是给 toast 用的可穿透层，它压在设置弹窗
    // **之下**——从设置页唤起的确认框会被捂住看不见。所以设置页在自己子树里画（天然在其上），
    // 侧栏菜单那一路继续交给 shell.overlay（已验证可见）。
    function ConfirmDialog({ spec, onClose }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);

      // spec 变了就清掉上一轮的忙碌/错误
      useEffect(() => {
        setBusy(false);
        setError(null);
      }, [spec]);

      useEffect(() => {
        const onKey = (e) => {
          if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [onClose]);

      const run = async () => {
        setBusy(true);
        setError(null);
        try {
          await spec.run();
          onClose();
        } catch (e) {
          setError(String((e && e.message) || e));
          setBusy(false);
        }
      };

      return h(React.Fragment, null,
        h(Style),
        h('div', {
          className: 'stx-overlay',
          role: 'presentation',
          onMouseDown: (e) => {
            if (e.target === e.currentTarget) onClose();
          },
        }, h('div', {
          className: 'stx-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'stx-dialog-title',
        },
          h('button', {
            type: 'button',
            className: 'stx-dialog-close',
            onClick: onClose,
            'aria-label': t('cancel'),
            disabled: busy,
          }, '×'),
          h('div', { className: 'stx-dialog-title', id: 'stx-dialog-title' }, spec.title),
          h('div', { className: 'stx-dialog-body' }, spec.message),
          error ? h('div', { className: 'stx-err' }, t('failed') + error) : null,
          h('div', { className: 'stx-dialog-actions' },
            h('button', { type: 'button', className: 'stx-btn', onClick: onClose, disabled: busy }, t('cancel')),
            h('button', {
              type: 'button',
              className: spec.danger ? 'stx-btn stx-btn-danger' : 'stx-btn stx-btn-primary',
              onClick: run,
              disabled: busy,
            }, spec.confirmLabel || t('delete')),
          ),
        )),
      );
    }

    /** 侧栏菜单那一路：读全局 store，挂到 shell.overlay。 */
    function ConfirmHost() {
      const [spec, setSpec] = useState(confirmSpec);
      useEffect(() => {
        confirmListeners.add(setSpec);
        return () => confirmListeners.delete(setSpec);
      }, []);
      if (!spec) return null;
      return h(ConfirmDialog, { spec, onClose: closeConfirm });
    }

    // ------------------------------------------------------- sidebar menu item
    function noop() {
      return null;
    }

    /**
     * 垃圾桶图标：**直接复制宿主的 IconTrashOutlineRegular 矢量数据**（不是手绘复刻）。
     * 来源：dsh-web-frontend/dist/assets/index-CN7NIWNw.js 中 `ay=` 基座组件，
     * viewBox 16×16、strokeWidth 1；宿主的 ._itemIcon_ 容器是 14×14，这里同样按 14 渲染。
     */
    function TrashIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1,
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('path', { d: 'M1.28149 3.88831H14.7187' }),
        h('path', { d: 'M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833' }),
        h('path', { d: 'M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831' }),
        h('path', { d: 'M6.44946 6.98926V11.1238' }),
        h('path', { d: 'M9.55054 6.98926V11.1238' }),
      );
    }

    function DeleteRow(props) {
      const sessionId = props.sessionId;
      const title = props.displayTitle || '';
      // 注入的 useMenuOpenState 负责关掉下拉；缺失时退回空 hook。
      const useMenuOpenState = props.useMenuOpenState || noop;
      const menu = useMenuOpenState();

      // 只有"已归档（侧栏浅色）"且"删除通道已被你本人打开"时才给删除入口。
      // null = 尚未取到，先按"不显示"处理，宁可不露也不误露。
      const [meta, setMeta] = useState(null);
      useEffect(() => {
        let alive = true;
        sessionMeta().then(
          (next) => {
            if (alive) setMeta(next);
          },
          () => {
            if (alive) setMeta({ ids: new Set(), gate: { open: false } });
          },
        );
        return () => {
          alive = false;
        };
      }, [sessionId]);

      const onClick = () => {
        // useMenuOpenState() 返回元组 [open, setOpen]（官方用法），没有 close()。
        try {
          if (Array.isArray(menu) && typeof menu[1] === 'function') menu[1](false);
          else if (menu && typeof menu.close === 'function') menu.close();
        } catch {}
        openConfirm({
          title: t('confirmDeleteTitle'),
          message: t('confirmDeleteBody', title),
          confirmLabel: t('delete'),
          danger: true,
          run: async () => {
            // 先同步把 id 加进隐藏集合：Host 广播一到、侧栏重算时它就已经不可见了。
            // 若等 publishHidden() 的异步往返，会出现"重渲染先到、集合后到"的竞态。
            const set = globalThis.__DSH_TRASH_HIDDEN__ || new Set();
            set.add(sessionId);
            globalThis.__DSH_TRASH_HIDDEN__ = set;

            await api('POST', '/delete', { items: [{ sessionId, title }] });
            await publishHidden();
            nudgeList(sessionId);
          },
        });
      };

      // 只要求"已归档"；删除通道封的是 Agent，不是你手点。
      if (!meta || !meta.ids.has(sessionId)) return null;

      // 必须自己带一份 <Style>：菜单项是独立渲染的，设置页/弹窗里的那份不会加载，
      // 少了它就会掉回浏览器默认按钮样式（默认边框、内容居中、默认字号）。
      return h(React.Fragment, null,
        h(Style),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'stx-menu-item',
          'data-danger': 'true',
          title: t('menuDeleteHint'),
          onClick,
        },
          h('span', { className: 'stx-menu-item-icon' }, TrashIcon()),
          h('span', { className: 'stx-menu-item-label' }, t('menuDelete')),
        ),
      );
    }

    // ---------------------------------------------------------- settings page
    function formatTime(ms) {
      try {
        return new Date(ms).toLocaleString();
      } catch {
        return '';
      }
    }

    function BinPage() {
      const [data, setData] = useState({ entries: [], retainDays: 30 });
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState(null);
      const [selected, setSelected] = useState(() => new Set());
      // 设置页里的确认框就地渲染（见 ConfirmDialog 的注释），不用全局 overlay：
      // shell.overlay 压在设置弹窗之下，会看不见。
      const [pending, setPending] = useState(null);

      const refresh = useCallback(async () => {
        setLoading(true);
        try {
          const next = await api('GET', '');
          setData({
            entries: next.entries || [],
            retainDays: next.retainDays || 30,
            gate: next.gate || { open: false, until: 0 },
          });
          setSelected(new Set());
          setError(null);
        } catch (e) {
          setError(String((e && e.message) || e));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        refresh();
      }, [refresh]);

      // 只有这个开关能打开删除通道；它由你点，不由 Agent。
      const toggleGate = async (open) => {
        try {
          await api('POST', '/gate', open ? { open: true, minutes: 10 } : { open: false });
          metaCache = { at: 0, ids: new Set(), gate: { open: false, until: 0 } };
          await refresh();
        } catch (e) {
          setError(String((e && e.message) || e));
        }
      };

      const entries = data.entries;
      const retainDays = data.retainDays;
      const gateOpen = !!(data.gate && data.gate.open);
      const allSelected = entries.length > 0 && selected.size === entries.length;

      const toggle = (id) => {
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      };
      const toggleAll = () => {
        setSelected((prev) => (prev.size === entries.length ? new Set() : new Set(entries.map((e) => e.sessionId))));
      };

      const picked = useMemo(
        () => entries.filter((e) => selected.has(e.sessionId)),
        [entries, selected],
      );

      const doRestore = () => {
        const items = picked.map((e) => ({ sessionId: e.sessionId, title: e.title }));
        setPending({
          title: t('confirmRestore'),
          message: (LANG === 'en' ? 'Restore ' : '恢复这 ') + items.length + (LANG === 'en' ? ' conversation(s)?' : ' 个会话？'),
          confirmLabel: t('confirmRestore'),
          run: async () => {
            // 同理：先同步把 id 从隐藏集合里移除，Host 广播触发重渲染时它立刻回到列表。
            const set = globalThis.__DSH_TRASH_HIDDEN__ || new Set();
            for (const it of items) set.delete(it.sessionId);
            globalThis.__DSH_TRASH_HIDDEN__ = set;

            await api('POST', '/restore', { items });
            await publishHidden();
            for (const it of items) nudgeList(it.sessionId);
            await refresh();
          },
        });
      };

      const doPurgeSelected = () => {
        const items = picked.map((e) => ({ sessionId: e.sessionId, title: e.title }));
        setPending({
          title: t('confirmPurgeTitle'),
          message: t('confirmPurgeBody', items.length),
          confirmLabel: t('purge'),
          danger: true,
          run: async () => {
            await api('POST', '/purge', { items });
            await refresh();
          },
        });
      };

      const doPurgeAll = () => {
        setPending({
          title: t('confirmPurgeAllTitle'),
          message: t('confirmPurgeAllBody'),
          confirmLabel: t('purge'),
          danger: true,
          run: async () => {
            await api('POST', '/purge-all', {});
            await refresh();
          },
        });
      };

      return h('div', { className: 'stx-page' },
        h(Style),
        pending ? h(ConfirmDialog, { spec: pending, onClose: () => setPending(null) }) : null,
        h('div', { className: 'stx-head' },
          h('div', { className: 'stx-title' }, t('title')),
          h('div', { className: 'stx-intro' }, t('intro')),
        ),
        h('div', { className: 'stx-gate', 'data-open': gateOpen ? 'true' : 'false' },
          h('label', { className: 'stx-gate-label' },
            h('input', {
              type: 'checkbox',
              checked: gateOpen,
              onChange: (e) => toggleGate(e.target.checked),
            }),
            t('gateLabel'),
          ),
          h('div', { className: 'stx-gate-hint' },
            gateOpen ? t('gateOpenUntil', new Date(data.gate.until).toLocaleTimeString()) : t('gateClosedHint'),
          ),
        ),
        h('div', { className: 'stx-bar' },
          h('label', { className: 'stx-btn', style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: allSelected, onChange: toggleAll, disabled: entries.length === 0 }),
            LANG === 'en' ? 'Select all' : '全选',
          ),
          h('button', { type: 'button', className: 'stx-btn', onClick: doRestore, disabled: picked.length === 0 }, t('restoreSelected')),
          h('button', { type: 'button', className: 'stx-btn stx-btn-danger', onClick: doPurgeSelected, disabled: picked.length === 0 }, t('purgeSelected')),
          h('div', { className: 'stx-spacer' }),
          h('button', { type: 'button', className: 'stx-btn', onClick: refresh, disabled: loading }, t('refresh')),
          h('button', { type: 'button', className: 'stx-btn stx-btn-danger', onClick: doPurgeAll, disabled: entries.length === 0 }, t('purgeAll')),
        ),
        error ? h('div', { className: 'stx-err' }, t('failed') + error) : null,
        loading
          ? h('div', { className: 'stx-empty' }, t('loading'))
          : entries.length === 0
            ? h('div', { className: 'stx-empty' }, t('empty'))
            : h('div', { className: 'stx-list' }, entries.map((entry) => {
                const left = Math.max(0, retainDays - Math.floor((Date.now() - entry.deletedAt) / 86400000));
                return h('div', { className: 'stx-row', key: entry.sessionId },
                  h('input', {
                    type: 'checkbox',
                    checked: selected.has(entry.sessionId),
                    onChange: () => toggle(entry.sessionId),
                  }),
                  h('div', { className: 'stx-name', title: entry.title || entry.sessionId }, entry.title || entry.sessionId),
                  h('div', { className: 'stx-sub' }, formatTime(entry.deletedAt)),
                  h('div', { className: 'stx-sub' }, t('daysLeft', left)),
                );
              })),
      );
    }

    // ---------------------------------------------------------------- apply
    // Cordis 里未声明 inject 的服务，直接 `ctx.locale` 会抛
    // `cannot get property "locale" without inject`，整条 client fiber 会挂掉。
    // 本插件的 inject 只有 slots，所以一律从这个带兜底的读取点取。
    function localeOf(ctx) {
      try {
        return ctx.locale;
      } catch {
        return undefined;
      }
    }

    function pickLanguage(ctx) {
      try {
        const locale = localeOf(ctx);
        const snap = locale && typeof locale.getLocale === 'function' ? locale.getLocale() : null;
        const id = String((snap && (snap.id || snap.locale)) || '');
        LANG = id.toLowerCase().startsWith('en') ? 'en' : 'zh';
      } catch {
        LANG = 'zh';
      }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        pluginCtx = ctx;
        publishHidden();
        pickLanguage(ctx);
        const locale = localeOf(ctx);
        if (locale && typeof locale.subscribe === 'function') {
          ctx.effect(() => locale.subscribe(() => pickLanguage(ctx)), 'session-trash: locale');
        }

        // inject 的 key 是**槽名**：槽在时注册，槽收起时自动撤销。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'session-trash',
          order: 55,
          label: () => t('sectionLabel'),
        }, BinPage));

        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'session-trash-delete',
          order: 500,
          label: () => t('menuDelete'),
        }, DeleteRow));

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'session-trash-confirm',
        }, ConfirmHost));
      },
    };
  },
});
