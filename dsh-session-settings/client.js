/**
 * dsh-session-settings · 客户端半（Web UI）
 * 从 dsh-admin-gate 拆出的「会话设置」页（只搬 UI 与设置读写，不含任何权限逻辑）。
 * 样式**照抄官方设置页**（数值取自 dsh-client-ui-settings-general 的 CSS）：
 *   panel 800px / nav 188px / 行 padding 16px 0、分隔线 .5px border-l2
 *   标题 14/20、说明 12/18(label-secondary)
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-settings',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // 官方图标组件（若模块表里没有则回退到内联 SVG）
    let primitives = null;
    try { primitives = require('@deepseek-ai/dsh-client-ui-primitives'); } catch { primitives = null; }
    const renderIcon = (name, size, fallback) => {
      const C = primitives && primitives[name];
      if (C) return h(C, { size });
      return fallback;
    };
    const API = '/.dsh-session-settings';
    const IDENTITIES = [
      ['manager', 'Manager（指挥调度）'],
        ['approver', 'Approver（权限管理员）'],
      ['worker', 'Worker（干活）'],
      ['other', 'Other（其它）'],
    ];
    const DEFAULTS = { identity: 'worker', identityPrompt: '', maxToolCallsPerStep: 0, subagentModels: [], maxSubagents: 3 };

    const ui = {
      open: false, sessionId: null, listeners: new Set(),
      set(patch) { Object.assign(ui, patch); for (const fn of ui.listeners) fn(); },
      subscribe(fn) { ui.listeners.add(fn); return () => ui.listeners.delete(fn); },
    };

    async function readJson(r) {
      const text = await r.text();
      try { return JSON.parse(text); } catch {
        return { ok: false, error: r.status === 404 ? '接口 404（插件后端未就绪，需重启加载）' : `后端返回非 JSON（HTTP ${r.status}）` };
      }
    }
    const get = async (p) => { try { return await readJson(await fetch(`${API}${p}`, { headers: { accept: 'application/json' } })); } catch (e) { return { ok: false, error: String(e) }; } };
    const post = async (p, b) => { try { return await readJson(await fetch(`${API}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) })); } catch (e) { return { ok: false, error: String(e) }; } };

    function toast(text) {
      try {
        const el = document.createElement('div');
        el.textContent = text;
        el.style.cssText = ['position:fixed', 'left:50%', 'bottom:56px', 'transform:translateX(-50%)',
          'background:var(--dsw-alias-bg-overlay)', 'color:var(--dsw-alias-label-primary)',
          'border:1px solid var(--dsw-alias-border-l2)', 'padding:8px 14px', 'border-radius:var(--dsw-radius-md)',
          'font-size:13px', 'z-index:99999', 'pointer-events:none', 'box-shadow:var(--dsw-elevation-prominent)'].join(';');
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 2400);
      } catch { /* ignore */ }
    }

    // 与官方同一批 token / 同一批数值
    const CSS = `
      .ssg-mask{position:fixed;inset:var(--dsh-frame-chrome-top,0px) 0 0;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur);display:flex;align-items:center;justify-content:center;z-index:1000}
      .ssg-panel{width:800px;max-width:calc(100vw - 48px);height:min(800px,calc(100vh - 2*max(24px,var(--dsh-frame-overlay-top,24px))));border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);display:flex;overflow:hidden;position:relative}
      .ssg-nav{box-sizing:border-box;width:188px;flex:none;display:flex;flex-direction:column;gap:18px;padding:22px 12px 0}
      .ssg-navTitle{color:var(--dsw-alias-label-primary);padding:0 12px;font-size:16px;font-weight:500;line-height:24px}
      .ssg-navList{display:flex;flex-direction:column;gap:4px;overflow-y:auto}
      .ssg-navCell{box-sizing:border-box;height:40px;border-radius:var(--dsw-radius-md);border:none;background:transparent;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;text-align:left;padding:0 12px;cursor:pointer;font-family:inherit;display:flex;align-items:center;gap:8px}
      .ssg-navIcon{width:16px;height:16px;min-width:16px;min-height:16px;flex:0 0 16px;display:block}
      .ssg-actions{display:flex;align-items:center;gap:8px;height:32px}
      .ssg-x{width:32px;height:32px;border-radius:var(--dsw-radius-md);border:none;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;display:flex;align-items:center;justify-content:center;padding:4px}
      .ssg-x:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .ssg-navCell:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ssg-navCell[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:500}
      .ssg-body{flex:1;min-width:0;display:flex;flex-direction:column;padding:22px 28px 0}
      .ssg-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:12px;padding-right:0}
      .ssg-title{font-size:16px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary)}
      .ssg-scroll{flex:1;overflow-y:auto;padding-bottom:16px;padding-right:8px}
      .ssg-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:.5px solid var(--dsw-alias-border-l3)}
      .ssg-row:last-child{border-bottom:none}
      .ssg-rowText{flex:1;min-width:0}
      .ssg-rowTitle{font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
      .ssg-rowDesc{color:var(--dsw-alias-label-tertiary);margin-top:2px;font-size:12px;line-height:1.5}
      .ssg-control{flex:none;display:flex;align-items:center;gap:8px}
      .ssg-select,.ssg-input{box-sizing:border-box;height:32px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:0 8px;font-size:13px;font-family:inherit}
      .ssg-input[type=number]{width:96px}
      .ssg-textarea{box-sizing:border-box;width:100%;min-height:140px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:8px;font-size:13px;line-height:20px;font-family:inherit;resize:vertical}
      .ssg-btn{box-sizing:border-box;height:32px;line-height:1;display:inline-flex;align-items:center;padding:0 14px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;cursor:pointer;font-family:inherit}
      .ssg-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ssg-btnPrimary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
      .ssg-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 0;border-top:.5px solid var(--dsw-alias-border-l2)}
      .ssg-chip{font-size:12px;color:var(--dsw-alias-label-secondary)}
      .ssg-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5;margin:0}
      /* 模型列表：对齐官方 dsh-client-ui-settings-subagent 的 .models 结构
         （.5px 外框 + 10px 内边距 + 分组间 .5px 分隔 + 行内 auto/1fr/auto 三列） */
      .ssg-models{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg);gap:6px;min-width:0;max-height:280px;margin:0;padding:10px;display:grid;overflow:auto}
      .ssg-modelsLegend{color:var(--dsw-alias-label-secondary);padding:0 4px;font-size:12px}
      .ssg-modelGroup{gap:6px;display:grid}
      .ssg-modelGroup+.ssg-modelGroup{border-top:.5px solid var(--dsw-alias-border-l3);margin-top:4px;padding-top:10px}
      .ssg-providerName{color:var(--dsw-alias-label-tertiary);padding:0 6px;font-size:11px;font-weight:500}
      .ssg-model{border-radius:var(--dsw-radius-md);cursor:pointer;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0;padding:6px;display:grid}
      .ssg-model:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ssg-modelName,.ssg-route{text-overflow:ellipsis;white-space:nowrap;display:block;overflow:hidden}
      .ssg-modelName{color:var(--dsw-alias-label-primary);font-size:13px}
      .ssg-route{color:var(--dsw-alias-label-tertiary);margin-top:2px;font-size:11px}
      .ssg-err{color:var(--dsw-alias-state-error-primary);font-size:12px;margin-top:6px}
    `;

    function useCss() {
      React.useEffect(() => {
        const id = 'ssg-style';
        if (document.getElementById(id)) return undefined;
        const el = document.createElement('style');
        el.id = id; el.textContent = CSS;
        document.head.appendChild(el);
        return () => { const n = document.getElementById(id); if (n) n.remove(); };
      }, []);
    }

    function Row(props) {
      return h('div', { className: 'ssg-row' },
        h('div', { className: 'ssg-rowText' },
          h('div', { className: 'ssg-rowTitle' }, props.title),
          props.description ? h('div', { className: 'ssg-rowDesc' }, props.description) : null),
        props.children ? h('div', { className: 'ssg-control' }, props.children) : null);
    }

    function SessionSettingsPage(props) {
      const [sid, setSid] = React.useState(props.sessionId || '');
      const [tab, setTab] = React.useState('identity');
      const [data, setData] = React.useState(null);
      const [routes, setRoutes] = React.useState([]);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [expanded, setExpanded] = React.useState(false);
      const [globalCfg, setGlobalCfg] = React.useState(null);
      const [overrides, setOverrides] = React.useState({});
      // 覆盖 + 默认值的合并结果（宿主算好的），只用于"设为新会话默认"这类批量写入。
      const [effective, setEffective] = React.useState(null);
      useCss();

      const load = React.useCallback(async (id) => {
        if (!id) { setData(null); return; }
        const r = await get(`/session-settings?id=${encodeURIComponent(id)}`);
        // settings 现在**只含用户覆盖的键**（宿主语义已改）；overrides 同步种进去，
        // 否则重新打开面板时每行都会被误判成"未覆盖"。
        if (r && r.ok) { setData(r.settings || {}); setEffective(r.effective || null); setOverrides(r.overrides || {}); setError(''); } else { setData(null); setError((r && r.error) || '读取失败'); }
      }, []);

      React.useEffect(() => { if (props.sessionId) load(props.sessionId); }, [props.sessionId, load]);
      React.useEffect(() => { get('/session-settings.models').then((r) => { if (r && r.ok) setRoutes(r.routes || []); }); }, []);
      // 全局配置：缓存不超过 5 秒；打开面板 / 切会话时强制重读，面板开着时每 5 秒再对齐一次。
      // 目的是"未覆盖的行永远显示当前全局值"，而不是打开那一刻的快照。
      const globalCache = React.useRef({ at: 0, cfg: null });
      const loadGlobal = React.useCallback(async (force) => {
        if (!force && globalCache.current.cfg && Date.now() - globalCache.current.at < 5000) { setGlobalCfg(globalCache.current.cfg); return; }
        const r = await get('/session-settings.global');
        if (r && r.ok) { const cfg = r.global || {}; globalCache.current = { at: Date.now(), cfg }; setGlobalCfg(cfg); }
      }, []);
      React.useEffect(() => { void loadGlobal(true); }, [props.sessionId, loadGlobal]);
      React.useEffect(() => { const t = setInterval(() => { void loadGlobal(false); }, 5000); return () => clearInterval(t); }, [loadGlobal]);

      const patch = (k, v) => setData((d) => Object.assign({}, d || {}, { [k]: v }));

      // 改动即保存（700ms 防抖）；失败在页面上可见
      React.useEffect(() => {
        if (!data || !sid || !props.autoSave) return undefined;
        const t = setTimeout(async () => {
          const r = await post('/session-settings.set', { sessionId: sid, settings: data });
          if (!r || !r.ok) setError((r && r.error) || '自动保存失败');
          else setError('');
        }, 700);
        return () => clearTimeout(t);
      }, [data, sid, props.autoSave]);

      const setAsDefault = async () => {
        if (!data) return;
        // 会话文件里只存覆盖键，所以这里要用"覆盖+默认"的合并结果，否则会把其它项弄丢。
        const r = await post('/session-settings.defaults', { settings: effective || data });
        if (r && r.ok) toast('已设为新会话默认');
        else { setError((r && r.error) || '设为默认失败'); toast(`失败：${(r && r.error) || ''}`); }
      };
      const close = () => {
        if (typeof props.onClose === 'function') props.onClose();
        else ui.set({ open: false });
      };

      const tabs = [['identity', '身份', 'IconUserOutlineRegular', 'M8 7.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3 13.5a5 5 0 0110 0'],
        ['subagentcfg', '子智能体', 'IconUserOutlineRegular', 'M8 7.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3 13.5a5 5 0 0110 0'],
        ['websearch', '网页搜索', 'IconSlidersTwoOutlineRegular', 'M2 8h5M9 5l3 3-3 3M12 8h2'],
        ['agentloop', 'Agent 循环', 'IconSlidersTwoOutlineRegular', 'M2 8h5M9 5l3 3-3 3M12 8h2'],
        ['terminal', '终端', 'IconSlidersTwoOutlineRegular', 'M2 8h5M9 5l3 3-3 3M12 8h2'],
        ['team', '智能体团队', 'IconBranchOutlineRegular', 'M8 2v5M8 7l-3 3v4M8 7l3 3v4']];
      const icon = (name, d) => renderIcon(name, 16, h('svg', { className: 'ssg-navIcon', width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d })));
      const nav = h('div', { className: 'ssg-nav' },
        h('div', { className: 'ssg-navTitle' }, '会话设置'),
        h('div', { className: 'ssg-navList' }, tabs.map((it) => h('button', {
          key: it[0], className: 'ssg-navCell', 'data-active': String(tab === it[0]),
          onClick: () => setTab(it[0]),
        }, icon(it[2], it[3]), h('span', null, it[1])))));

      const GROUPS = {
        subagentcfg: [
          { kind: 'group', title: '运行限制' },
          { key: 'subagentMaxDepth', title: '最大递归深度', desc: '子智能体可以继续派生子智能体的层数。', type: 'number', def: 1, min: 1, max: 10 },
          { key: 'subagentMaxParallel', title: '子智能体并行数量上限', desc: '同一步内允许并行运行的子智能体数量。', type: 'number', def: 8, min: 1, max: 32 },
          { kind: 'group', title: '模型选择' },
          { key: 'subagentModelSelection', title: '允许 Agent 为子智能体选择模型', desc: '开启后，Agent 可以从下方授权模型中，为每个子智能体选择提供方、模型和推理强度。仅影响新会话。', type: 'bool', def: false },
        ],
        websearch: [
          { kind: 'group', title: '网页搜索', sub: '设置 DeepSeek 的搜索提供方。' },
          { key: 'webSearchApi', title: '启用新版 Web 搜索 API', desc: '默认关闭，搜索通过 DeepSeek Messages 完成。新版 Web 搜索 API 功能与计费详见网页搜索与抓取指南。', type: 'bool', def: false },
          { key: 'webSearchApiKey', title: 'API Key', desc: '不写入设置文件。留空表示保持当前密钥。', type: 'secret', placeholder: '已配置密钥。' },
          { key: 'webSearchBaseUrl', title: 'Messages API 基础地址', desc: '填写含 API 前缀的地址，例如 https://api.deepseek.com/anthropic/v1；程序追加 /messages，留空恢复默认。', type: 'text' },
          { key: 'webSearchMaxPerRequest', title: '单次请求最多搜索次数', desc: '辅助模型在一次 Messages 请求内最多可执行的搜索次数，仅适用于 Messages API。', type: 'number', def: 10, min: 1, max: 50 },
        ],
        agentloop: [
          { kind: 'group', title: 'Agent 循环', sub: '控制 Agent 派发工具调用的方式。' },
          { key: 'toolParallelism', title: '并行工具调用数', desc: '同一步内最多同时运行多少个可并行的调用。', type: 'number', def: 10, min: 1, max: 32 },
{ key: 'maxToolCallsPerStep', title: '单次模型步最多调用多少工具', desc: '0 = 不限制。与上一行不同：上一行限制同时并发数，这一项限制一步内累计调用总数，超出即拒绝。', type: 'number', def: 0, min: 0, max: 1000 },
        ],
        terminal: [
          { kind: 'group', title: '终端', sub: '限制每条命令最多能跑多久、最多输出多少内容。' },
          { key: 'terminalTimeoutMs', title: '命令超时（毫秒）', desc: '单条命令允许运行多久，超时即终止。', type: 'number', def: 120000, min: 1000, max: 600000 },
          { key: 'terminalMaxOutputBytes', title: '单流输出上限（字节）', desc: '超出部分会转存到临时文件，而不是被丢弃。', type: 'number', def: 64000, min: 1024, max: 1048576 },
        ],
        team: [],
      };
      // 2026-12-05 修正：模型清单不再写死，改用宿主 /session-settings.models 返回的**实时目录**
      // （原来只有写死的 4 项，用户配的其它 provider 一个都不显示）。
      const groupRoutes = () => {
        const g = new Map();
        for (const r of routes) {
          const k = r.provider || '其它';
          if (!g.has(k)) g.set(k, []);
          g.get(k).push(r);
        }
        return Array.from(g.entries());
      };
      const TEAM_PARTS = [
        ['teamCollabEnabled', '团队协作', '管理团队成员、成员消息和共享任务。', 'agent-team', '@deepseek-ai/dsh-experimental-agent-team'],
        ['teamToolsEnabled', '团队工具', '为智能体提供成员协调、消息通信和共享任务管理工具。', 'tool-agent-team', '@deepseek-ai/dsh-experimental-agent-tool-agent-team'],
        ['teamPanelEnabled', '团队面板', '查看团队成员和共享任务，并切换到成员会话。', 'ui-agent-team', '@deepseek-ai/dsh-experimental-client-ui-agent-team'],
      ];
      const hasOver = (key) => overrides && Object.prototype.hasOwnProperty.call(overrides, key);
      const valOf = (sp) => {
        if (hasOver(sp.key)) return data[sp.key];
        const g = globalCfg || {};
        return Object.prototype.hasOwnProperty.call(g, sp.key) ? g[sp.key] : undefined;
      };
      const clearKey = async (key) => {
        const next = Object.assign({}, data);
        delete next[key];
        setData(next);
        setOverrides((o) => { const n = Object.assign({}, o); delete n[key]; return n; });
        // 删键（不是写回旧值）：宿主收到 clearKeys 后从会话文件里删掉该键。
        await post('/session-settings.set', { sessionId: sid, settings: next, clearKeys: [key] });
        // 立刻重读全局（不走 5 秒缓存）——恢复跟随之后，屏幕上要马上是"现在的全局值"。
        await loadGlobal(true);
        // 以服务端为准再读一次，确认该键确实从响应里消失了。
        await load(sid);
      };
      // 顶部「使用默认」= 清空本会话**所有**覆盖（批量删键），带一次确认，避免误点清光。
      const clearAll = async () => {
        if (!sid) { toast('先选一个会话'); return; }
        const keys = Object.keys(overrides || {});
        if (keys.length === 0) { toast('本会话没有任何覆盖项，已经全部跟随全局'); return; }
        const yes = typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm(`清空本会话的 ${keys.length} 项覆盖？清空后全部恢复跟随全局。`)
          : true;
        if (!yes) return;
        setData({});
        setOverrides({});
        await post('/session-settings.set', { sessionId: sid, settings: {}, clearKeys: keys });
        await loadGlobal(true);
        await load(sid);
        toast(`已清空 ${keys.length} 项覆盖，全部跟随全局`);
      };
      const setKey = (key, value) => {
        patch(key, value);
        setOverrides((o) => Object.assign({}, o, { [key]: true }));
      };
      // 官方那种"小字"：已覆盖 + 使用默认，两点都可点；未覆盖则显示"跟随全局"。
      const linkBtn = (label, onClick, title) => h('button', {
        type: 'button', title,
        style: { background: 'transparent', border: '0', padding: '0', cursor: 'pointer', font: 'inherit', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #8a8f98)', lineHeight: '16px' },
        onClick,
      }, label);
      const OverTag = (key) => hasOver(key)
        ? h('span', { style: { display: 'flex', alignItems: 'center', gap: '8px', whiteSpace: 'nowrap' } },
            linkBtn('已覆盖', () => toast('此项已被本会话覆盖；点「使用默认」恢复跟随全局'), '本会话覆盖了此项'),
            linkBtn('使用默认', () => { void clearKey(key); }, '删掉本会话这一项，恢复跟随全局'))
        : linkBtn('跟随全局', () => toast('此项未覆盖，始终跟随全局配置'), '未覆盖，值来自全局配置');
      const renderField = (sp) => {
        const over = hasOver(sp.key);
        const v = valOf(sp);
        const ph = sp.placeholder || (sp.def !== undefined ? String(sp.def) : '');
        // 不覆盖时**也可以编辑**：显示全局值、样式偏灰；一改就写入该会话的覆盖键。
        // 之前这里是 disabled: !over —— 灰得点不动，等于"用不了"，已按用户要求去掉。
        const tip = over ? '会话覆盖' : '当前使用全局值，改动即写入会话覆盖';
        const common = { className: 'ssg-input', placeholder: ph, style: { opacity: over ? 1 : 0.55 }, title: tip };
        let control;
        if (sp.type === 'bool') control = h('input', { type: 'checkbox', role: 'switch', checked: v === undefined ? !!sp.def : !!v, onChange: (e) => setKey(sp.key, e.target.checked), title: tip });
        else if (sp.type === 'secret') control = h('input', Object.assign({}, common, { type: 'password', value: '', onChange: (e) => setKey(sp.key, e.target.value) }));
        else if (sp.type === 'text') control = h('input', Object.assign({}, common, { value: v == null ? '' : String(v), onChange: (e) => setKey(sp.key, e.target.value) }));
        else control = h('input', Object.assign({}, common, { type: 'number', min: sp.min, max: sp.max, value: v == null ? '' : v, onChange: (e) => setKey(sp.key, Number(e.target.value)) }));
        return h(Row, { key: sp.key, title: sp.title, description: sp.desc }, control, OverTag(sp.key));
      };
      const renderGroup = (key) => h('div', null,
        (GROUPS[key] || []).map((sp, i) => sp.kind === 'group'
          ? h('div', { key: 'g' + i, style: { padding: '18px 0 2px' } },
              h('div', { style: { fontSize: '13px', fontWeight: 600 } }, sp.title),
              sp.sub ? h('div', { className: 'ssg-rowDesc', style: { marginTop: '2px' } }, sp.sub) : null)
          : renderField(sp)),
        key === 'subagentcfg' ? h('div', { style: { padding: '8px 0 16px' } },
          (() => {
            const groups = groupRoutes();
            if (groups.length === 0) return h('p', { className: 'ssg-hint', style: { padding: '8px' } }, '没有可用的模型（宿主尚未返回路由）');
            // 官方那种"每个提供方一组、每行一项：勾选框 + 名称 + 灰色 route 副标题"
            return h('div', { className: 'ssg-models' },
              groups.map(([gname, list]) => h('div', { key: gname, className: 'ssg-modelGroup' },
                h('div', { className: 'ssg-providerName' }, gname),
                list.map((r) => h('label', { key: r.label, className: 'ssg-model', title: r.label },
                  h('input', {
                    type: 'checkbox',
                    checked: (data.subagentModels || []).includes(r.label),
                    onChange: (e) => {
                      const cur = new Set(data.subagentModels || []);
                      if (e.target.checked) cur.add(r.label); else cur.delete(r.label);
                      setKey('subagentModels', Array.from(cur));
                    },
                  }),
                  h('span', { style: { minWidth: 0 } },
                    h('span', { className: 'ssg-modelName' }, r.model || r.label),
                    h('span', { className: 'ssg-route' }, r.label)),
                  null)))));
          })()) : null,
        key === 'team' ? h('div', null,
          h(Row, { title: '智能体团队', description: '启用团队协作、团队工具、成员列表和共享任务看板。' },
            h('input', {
              type: 'checkbox', role: 'switch',
              checked: hasOver('teamEnabled') ? !!data.teamEnabled : !!(globalCfg || {}).teamEnabled,
              onChange: (e) => setKey('teamEnabled', e.target.checked),
              title: hasOver('teamEnabled') ? '会话覆盖' : '当前使用全局值，改动即写入会话覆盖',
            }),
            OverTag('teamEnabled')),
          h('div', { className: 'ssg-rowDesc', style: { display: 'flex', gap: '8px', alignItems: 'center', paddingBottom: '6px' } },
            h('span', { className: 'ssg-chip' }, 'v0.2.1-rc.2'),
            h('span', { className: 'ssg-chip' }, '实验性'),
            h('span', { style: { fontSize: '11px' } }, '@deepseek-ai/dsh-experimental-agent-team-profile')),
          h('div', { className: 'ssg-rowDesc', style: { fontWeight: 600, padding: '14px 0 2px' } }, '包含的组件 · 共 3 个 · 3 已停用'),
          TEAM_PARTS.map(([k, nm, ds, pkg, full]) => h('div', { key: k, className: 'ssg-row' },
            h('div', { className: 'ssg-rowText' },
              h('div', { className: 'ssg-rowTitle' }, nm),
              h('div', { className: 'ssg-rowDesc' }, ds),
              h('div', { className: 'ssg-rowDesc', style: { fontFamily: 'monospace', fontSize: '11px' } }, pkg + ' · ' + full)),
            h('div', { className: 'ssg-control' },
              h('span', { className: 'ssg-chip' }, '已关闭'),
              OverTag(k)))),
          h('div', { className: 'ssg-rowDesc', style: { fontWeight: 600, padding: '14px 0 2px' } }, '来源信息'),
          h(Row, { title: '代码来源', description: '内置' }, null),
          h(Row, { title: '当前版本', description: '0.2.1-rc.2' }, null)) : null);
      let body;
      if (!sid) body = h(Row, { title: '未选择会话', description: '从某个会话的「…」菜单进入，或手动填写 session id。' });
      else if (!data) body = h(Row, { title: error || '读取中…' });
      else if (tab === 'identity') {
        body = h('div', null,
          h(Row, { title: '角色', description: '该会话在协作中的身份，影响注入的身份提示。' },
            h('select', { className: 'ssg-select', value: data.identity || 'worker', onChange: (e) => patch('identity', e.target.value) },
              IDENTITIES.map((it) => h('option', { key: it[0], value: it[0] }, it[1])))),
          h('div', { className: 'ssg-row', style: { display: 'block' } },
            h('div', { className: 'ssg-rowTitle' }, '身份提示词'),
            h('div', { className: 'ssg-rowDesc' }, `作为该会话的身份注入系统提示（仅该会话生效）· ${(data.identityPrompt || '').length}/4000`),
            h('textarea', {
              className: 'ssg-textarea', style: { marginTop: '10px' },
              value: data.identityPrompt || '',
              placeholder: '例如：你是负责图像矫正的 worker，先读代码再动手。',
              onChange: (e) => patch('identityPrompt', e.target.value),
            }),
            // 身份提示词只在 DSH 启动时快照一次（用户明确要求），所以这里必须写清楚。
            h('div', { className: 'ssg-rowDesc', style: { marginTop: '8px' } }, '修改后需重启 DSH 生效。')));
      } else if (GROUPS[tab]) {
        body = renderGroup(tab);
      } else {
        const picked = data.subagentModels || [];
        const summary = picked.length ? `已选 ${picked.length} 项` : '未限制（全部允许）';
        const list = expanded ? h('div', { className: 'ssg-models', style: { marginTop: '10px' } },
          routes.length === 0 ? h('p', { className: 'ssg-hint', style: { padding: '8px' } }, '没有可用的 provider/model')
            : routes.map((r) => {
              const on = picked.includes(r.label);
              return h('label', { key: r.label, className: 'ssg-model', title: r.label },
                h('input', {
                  type: 'checkbox', checked: on,
                  onChange: (e) => {
                    const cur = new Set(picked);
                    if (e.target.checked) cur.add(r.label); else cur.delete(r.label);
                    patch('subagentModels', Array.from(cur));
                  },
                }),
                h('span', { style: { minWidth: 0 } },
                  h('span', { className: 'ssg-modelName' }, r.model || r.label),
                  h('span', { className: 'ssg-route' }, r.label)));
            })) : null;
        body = h('div', null,
          h(Row, { title: '允许的子代理模型', description: summary },
            h('button', { className: 'ssg-btn', onClick: () => setExpanded(!expanded) }, expanded ? '收起' : '选择…')),
          list,
          h(Row, { title: '子代理并发上限', description: '同时运行的子代理数量上限（1–10）。' },
            h('input', { className: 'ssg-input', type: 'number', min: 1, max: 10, value: data.maxSubagents ?? 3, onChange: (e) => patch('maxSubagents', Number(e.target.value)) })));
      }

      return h('div', { style: { display: 'flex', flex: 1, minWidth: 0, height: '100%' } },
        nav,
        h('div', { className: 'ssg-body' },
          h('div', { className: 'ssg-head' },
            h('div', { className: 'ssg-title' }, tabs.find((t) => t[0] === tab)[1]),
            h('div', { className: 'ssg-actions' },
              h('button', { className: 'ssg-btn', onClick: setAsDefault, disabled: !data, style: { height: '32px' }, title: '把当前会话的设置存成"新会话默认值"（不影响本会话）' }, '设为新会话默认'),
              h('button', { className: 'ssg-btn', onClick: clearAll, style: { height: '32px' }, title: '删掉本会话所有覆盖，全部恢复跟随全局' }, '使用默认'),
              h('button', { className: 'ssg-x', 'aria-label': '关闭', title: '关闭', onClick: close },
                h('svg', { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M6 6l12 12M18 6L6 18' }))))),
          h('div', { className: 'ssg-scroll' },
            h('div', { className: 'ssg-row', style: { paddingTop: 0 } },
              h('div', { className: 'ssg-rowText' },
                h('div', { className: 'ssg-rowTitle' }, '目标会话'),
                h('div', { className: 'ssg-rowDesc' }, '从会话「…」菜单进入会自动填好；也可手动输入 session id。')),
              h('div', { className: 'ssg-control' },
                h('input', { className: 'ssg-input', style: { width: '380px' }, value: sid, placeholder: 'session-<uuid>', onChange: (e) => { const v = e.target.value.trim(); setSid(v); load(v); } }))),
            body, error ? h('div', { className: 'ssg-err' }, error) : null)));
    }

    /** 模态：nav 在左，body 在右（官方面板结构） */
    function Overlay() {
      const [, force] = React.useState(0);
      useCss();
      React.useEffect(() => ui.subscribe(() => force((n) => n + 1)), []);
      React.useEffect(() => {
        if (!ui.open) return undefined;
        const onKey = (e) => { if (e.key === 'Escape') ui.set({ open: false }); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [ui.open]);
      if (!ui.open) return null;
      return h('div', { className: 'ssg-mask', onClick: (e) => { if (e.target === e.currentTarget) ui.set({ open: false }); } },
        h('div', { className: 'ssg-panel', style: { flexDirection: 'row' } },
          h(SessionSettingsPage, { sessionId: ui.sessionId, autoSave: true, onClose: () => ui.set({ open: false }) })));
    }

    function SettingsSection() { useCss(); return h('div', { style: { height: '100%' } }, h(SessionSettingsPage, { autoSave: true })); }

    /**
     * 管理员名单设置节。
     *
     * 只调两条路由：GET /admins 与 POST /set-admins。
     * 「不能删到 0 个」由宿主校验并返回固定文案，这里只负责把错误原样显示出来——
     * 前端复制一份规则就会出现两套说法，所以规则只有宿主一份。
     */
    function AdminsSection() {
      useCss();
      const [list, setList] = React.useState(null);
      const [err, setErr] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [newSid, setNewSid] = React.useState('');
      const [newTitle, setNewTitle] = React.useState('');

      const load = React.useCallback(async () => {
        const r = await get('/admins');
        if (r && r.ok) { setList(Array.isArray(r.admins) ? r.admins : []); setErr(''); }
        else { setErr((r && r.error) || '读取失败'); setList([]); }
      }, []);
      React.useEffect(() => { load(); }, [load]);

      const save = async (next) => {
        setBusy(true);
        const r = await post('/set-admins', { admins: next });
        setBusy(false);
        if (r && r.ok) { setList(r.admins || []); setErr(''); return true; }
        setErr((r && r.error) || '保存失败');
        return false;
      };

      const add = async () => {
        const sessionId = newSid.trim();
        if (!sessionId) { setErr('请先粘贴 sessionId'); return; }
        const okAdd = await save([...(list || []), { sessionId, title: newTitle.trim() }]);
        if (okAdd) { setNewSid(''); setNewTitle(''); }
      };

      const remove = async (sessionId) => {
        await save((list || []).filter((a) => a.sessionId !== sessionId));
      };

      const inputStyle = { width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)', fontSize: '13px' };

      return h('div', { style: { padding: '16px', display: 'grid', gap: '12px', alignContent: 'start' } },
        h('div', { style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } },
          '管理员：拥有任务管理、审批与设置权限的会话。至少保留 1 个。'),
        list === null ? h('div', { style: { fontSize: '13px' } }, '加载中…') : null,
        (list || []).map((a) => h('div', {
          key: a.sessionId,
          style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '8px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px' },
        },
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { style: { fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis' } }, a.title || '(未命名)'),
          h('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis' } }, a.sessionId)),
        h('button', {
          type: 'button',
          disabled: busy || (list || []).length <= 1,
          title: (list || []).length <= 1 ? '至少保留 1 个管理员' : '移除',
          onClick: () => remove(a.sessionId),
          style: { padding: '4px 10px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', fontSize: '12px' },
        }, '移除'))),
        h('div', { style: { display: 'grid', gap: '8px', borderTop: '1px solid var(--dsw-alias-border-l3)', paddingTop: '12px' } },
          h('div', { style: { fontSize: '12px', fontWeight: 500 } }, '添加管理员'),
          h('input', { value: newSid, placeholder: 'session-xxxxxxxx-…', onChange: (e) => setNewSid(e.target.value), style: { ...inputStyle, fontFamily: 'monospace' } }),
          h('input', { value: newTitle, placeholder: '标题（可选，例如：项目经理）', onChange: (e) => setNewTitle(e.target.value), style: inputStyle }),
          h('button', {
            type: 'button',
            disabled: busy,
            onClick: add,
            style: { justifySelf: 'start', padding: '6px 14px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', fontSize: '13px' },
          }, busy ? '保存中…' : '添加')),
        err ? h('div', { className: 'ssg-err' }, err) : null);
    }

    // 归档会话集合：宿主 GET /.dsh-session-settings/archived 提供（读 workspace.json 的
    // global.archivedSessionIds）。整页共用一份、30 秒过期，避免每个会话行各发一次请求。
    let archivedCache = { at: 0, ids: null, pending: null };
    function useArchivedIds() {
      const [ids, setIds] = React.useState(archivedCache.ids);
      React.useEffect(() => {
        let alive = true;
        if (archivedCache.ids && Date.now() - archivedCache.at < 30000) { setIds(archivedCache.ids); return () => { alive = false; }; }
        if (!archivedCache.pending) {
          archivedCache.pending = get('/archived').then((r) => {
            const list = r && Array.isArray(r.archived) ? r.archived : [];
            archivedCache = { at: Date.now(), ids: new Set(list), pending: null };
            return archivedCache.ids;
          }).catch(() => { archivedCache.pending = null; return null; });
        }
        archivedCache.pending.then((s) => { if (alive && s) setIds(s); });
        return () => { alive = false; };
      }, []);
      return ids;
    }

    function MenuSettingsItem(props) {
      // 先调用 hooks（顺序必须稳定），再决定是否渲染。
      const archived = useArchivedIds();
      const pair = typeof props.useMenuOpenState === 'function' ? props.useMenuOpenState() : [null, () => {}];
      const setMenuOpen = pair && pair[1] ? pair[1] : () => {};

      // 官方 primitives 不是可 require 的包（它被编进 web 前端 bundle），
      // 所以直接复制**兄弟菜单项**的计算样式，做到像素级一致。
      const ref = React.useRef(null);
      React.useEffect(() => {
        try {
          const el = ref.current;
          const sib = el && el.parentElement
            ? Array.from(el.parentElement.querySelectorAll('[role="menuitem"]')).find((x) => x !== el)
            : null;
          if (!sib) return;
          const cs = getComputedStyle(sib);
          el.style.height = cs.height;
          el.style.padding = cs.padding;
          el.style.gap = cs.gap;
          el.style.fontSize = cs.fontSize;
          el.style.color = cs.color;
          el.style.lineHeight = cs.lineHeight;
        } catch { /* 忽略 */ }
      }, []);
      // 已归档会话：整项不渲染（不是灰掉）——用户要求归档后就不再提供这个入口。
      if (archived && props.sessionId && archived.has(props.sessionId)) return null;
      const iconStyle = { width: '16px', height: '16px', display: 'block' };
      return h('button', {
        role: 'menuitem',
        style: { display: 'flex', alignItems: 'center', gap: '8px', width: '100%', textAlign: 'left', background: 'transparent', border: '0', padding: '6px 12px 6px 8px', cursor: 'pointer', fontSize: '13px', lineHeight: 0, overflow: 'visible' },
        onClick: () => { setMenuOpen(false); ui.set({ open: true, sessionId: props.sessionId || null }); },
      },
      h('span', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', width: '14px', height: '14px', flex: '0 0 14px', marginLeft: '0px', color: 'rgb(53, 54, 56)', lineHeight: 1 } },
        renderIcon('IconSettingsOutlineRegular', 14, h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'var(--dsw-alias-label-primary)', 'stroke-width': '1', 'aria-hidden': 'true', style: iconStyle },
          h('path', { fill: 'none', stroke: 'currentColor', d: 'M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z' }),
          h('path', { fill: 'none', stroke: 'currentColor', 'stroke-miterlimit': '10', d: 'M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z' })))),
      h('span', null, '会话设置'));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: 'ss-settings', order: 610, label: '设置' }, MenuSettingsItem));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: 'ss-session-settings', order: 900 }, Overlay));
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'session-settings', order: 60, label: '会话设置' }, SettingsSection));
      },
    };
  },
});

















