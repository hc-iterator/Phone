/**
 * 清单生成（hub_scan 的纯逻辑部分）
 * ===========================================================================
 * 目标：扫 dsh-plugins/<插件>/package.json，推断能力域与接口，产出
 *       %DSH_HOME%/plugin-registry/manifests.json。
 *
 * 规则（2026-12-06 task-c309cacc 定）：
 *   1. 工具名前缀 → 能力域（一个插件可多域）；
 *   2. 推断不出来的插件**单列 unknown，绝不静默丢弃**；
 *   3. 产出的每条都要能过 lib/manifest.js 的 validateManifest（否则 hub_list 会把它列为"被拒"）。
 *
 * 本文件里的纯函数（inferScopes / collectTools / buildManifest）零 IO，方便测。
 */

/** 工具名前缀 → 能力域。顺序有意义：先匹配到的先落域，但允许多域并存。 */
export const SCOPE_RULES = [
  { scope: 'task', prefixes: ['task_', 'hub_task'] },
  { scope: 'pico', prefixes: ['pico_', 'build_', 'flash_', 'serial_', 'swd_'] },
  { scope: 'memory', prefixes: ['mem_', 'memdb_', 'proj_', 'profile_'] },
  { scope: 'im', prefixes: ['wechat', 'notify_wechat', 'send_to_wechat', 'ilink_'] },
  { scope: 'plugin-hub', prefixes: ['hub_', 'plugin_', 'tools_'] },
  { scope: 'git', prefixes: ['git_', 'github_'] },
  { scope: 'gui', prefixes: ['gui_'] },
  { scope: 'agent', prefixes: ['agent_', 'cmd_', 'subagent'] },
  { scope: 'session', prefixes: ['session_'] },
  { scope: 'search', prefixes: ['search_', 'memory_query', 'memory_recall'] },
  { scope: 'approval', prefixes: ['approval_'] },
  { scope: 'metrics', prefixes: ['meter_', 'usage_', 'account_', 'hub_check'] },
  { scope: 'workflow', prefixes: ['ws_', 'workflow'] },
  { scope: 'timer', prefixes: ['timer_'] },
  { scope: 'quote', prefixes: ['quote_'] },
];

/** 插件名 → 能力域（工具名推不出来时的第二道兜底）。 */
export const NAME_RULES = [
  { scope: 'task', pattern: /(^|-)task-/ },
  { scope: 'memory', pattern: /(^|-)(memory|memdb|projectdb)/ },
  { scope: 'im', pattern: /wechat|ilink/ },
  { scope: 'pico', pattern: /pico|picophone|probe/ },
  { scope: 'plugin-hub', pattern: /plugin-hub|tool-lazy|plugin-lazy/ },
  { scope: 'git', pattern: /git-hub|github/ },
  { scope: 'gui', pattern: /gui|desktop/ },
  { scope: 'agent', pattern: /agent|subagent/ },
  { scope: 'session', pattern: /session/ },
  { scope: 'search', pattern: /search/ },
  { scope: 'approval', pattern: /approval/ },
  { scope: 'metrics', pattern: /meter|account|usage|token/ },
  { scope: 'workflow', pattern: /working-state|workflow/ },
  { scope: 'restart', pattern: /restart/ },
  { scope: 'timer', pattern: /timer|clock/ },
  { scope: 'session', pattern: /compact|reaper|trash|resume|gc/ },
  { scope: 'plugin-hub', pattern: /rea-lazy|lazy/ },
];

/** 从工具名列表推断能力域；返回去重后的数组（可能为空 = 推不出来）。 */
export function inferScopes(tools = [], pluginName = '') {
  const out = new Set();
  for (const raw of tools) {
    const t = String(raw || '').toLowerCase();
    if (!t) continue;
    for (const rule of SCOPE_RULES) {
      if (rule.prefixes.some((p) => t.startsWith(p.toLowerCase()))) out.add(rule.scope);
    }
  }
  if (out.size === 0 && pluginName) {
    const n = String(pluginName).toLowerCase();
    for (const rule of NAME_RULES) {
      if (rule.pattern.test(n)) out.add(rule.scope);
    }
  }
  return Array.from(out);
}

/**
 * 从 index.js 源码里抠工具名。
 * 只认 `name: 'xxx'` 这种对象字段写法，且要求名字是纯小写标识符；
 * 排除 `export const name = '...'`（插件自身名，含 @ 或 -）。
 */
export function collectTools(source = '') {
  const text = String(source || '');
  const found = new Set();
  const re = /name:\s*'([A-Za-z0-9_]+)'/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const name = m[1];
    // 工具名必须是带下划线的 snake_case（本仓库所有工具都如此），借此排除内部常量名
    if (!/^[a-z][a-z0-9_]*_[a-z0-9_]+$/.test(name)) continue;
    found.add(name);
  }
  return Array.from(found).sort();
}

/**
 * 组装一条 manifest。
 * @param {{pkg:object, patchPath?:string, indexPath?:string, indexSource?:string, dirName?:string}} input
 */
export function buildManifest({ pkg = {}, patchPath = '', indexSource = '', dirName = '', now = Date.now() } = {}) {
  const name = String(pkg.name || dirName || '(未命名)').trim();
  const version = String(pkg.version || '0.0.0').trim();
  const tools = collectTools(indexSource);
  const scopes = inferScopes(tools, name);
  const engines = pkg.engines && typeof pkg.engines === 'object' ? pkg.engines.dsh : '';
  const description = String(pkg.description || '').trim();
  return {
    name,
    version,
    // validateManifest 的三个必填位：没有就只能给最保守的值，别编造
    dsh: String(engines || '*'),
    // validateManifest 要求 patch 非空；本仓库每个插件都走 cordis.patch.yml，缺省就写它（不写空串）
    patch: String(patchPath || 'cordis.patch.yml'),
    capabilityScopes: scopes.length ? scopes : ['unknown'],
    provides: tools,
    requires: [],
    outOfScope: [],
    compat: {},
    // 供 hub_list 展示（validateManifest 会原样透传这些字段）
    description,
    tools,
    interfaces: tools,
    inference: scopes.length ? 'tools' : 'unknown',
    scannedAt: now,
  };
}

/** 产出的文档形状：{ version:1, schemaVersion:1, generatedAt, stats, plugins:[...] } */
export function buildDocument(manifests = [], now = Date.now()) {
  const unknown = manifests.filter((m) => m.inference === 'unknown').map((m) => m.name);
  return {
    version: 1,
    schemaVersion: 1,
    generatedAt: now,
    stats: {
      total: manifests.length,
      scoped: manifests.length - unknown.length,
      unknown: unknown.length,
      unknownPlugins: unknown,
    },
    plugins: manifests,
  };
}
