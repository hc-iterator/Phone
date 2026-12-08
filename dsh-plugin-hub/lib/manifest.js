/**
 * 插件清单（manifest）——校验与兼容判定
 * ===========================================================================
 * 依据：docs/插件管理机制-技术细节.md（A 字段表、B 握手协议）
 *       docs/插件管理机制-思想.md（基准③：同大版本必须能互通，跨大版本默认不兼容）
 *
 * 本模块**纯函数、零 IO**：读文件的事交给 index.js，判定逻辑留在这里才测得动。
 */

/** 版本号：major.minor.patch，允许多一段预发布后缀（如 0.2.2-rc.5）。 */
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;

export function parseVersion(value) {
  const m = VERSION_RE.exec(String(value ?? '').trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? '' };
}

export function majorOf(value) {
  const v = parseVersion(value);
  return v === null ? null : v.major;
}

/** 比较两个版本：a<b → 负，相等 → 0，a>b → 正。预发布按"更小"处理（0.2.2-rc.5 < 0.2.2）。 */
export function compareVersion(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (x === null || y === null) return 0;
  for (const k of ['major', 'minor', 'patch']) {
    if (x[k] !== y[k]) return x[k] - y[k];
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === '') return 1;
  if (y.pre === '') return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * 把 `0.3` / `1` / `0.2.2-rc.5` 补成三段版本号。
 * 直接拼 ".0.0" 会把 `0.3` 变成 `0.3.0.0`（解析失败后比较退化成相等），
 * 于是 `<0.3` 永远不成立——这是区间判定的经典坑，单独提出来做。
 */
export function padVersion(value) {
  const text = String(value ?? '').trim();
  const dash = text.indexOf('-');
  const core = dash === -1 ? text : text.slice(0, dash);
  const pre = dash === -1 ? '' : text.slice(dash);
  const parts = core.split('.');
  while (parts.length < 3) parts.push('0');
  return `${parts.slice(0, 3).join('.')}${pre}`;
}

/**
 * 判断 version 是否落在 range 里。
 *
 * 只支持清单里真实会出现的那几种写法（技术细节 A 节样例全是这类）：
 *   `>=0.2 <1`、`>=0.2`、`<1`、`1.2.3`（精确）、`*`（任意）。
 * 故意不实现 npm 的完整 semver —— 多写的每一种语法都是一个要测的分支。
 */
export function satisfies(version, range) {
  const r = String(range ?? '').trim();
  if (r === '' || r === '*') return true;
  const parts = r.split(/\s+/).filter(Boolean);
  for (const part of parts) {
    let op = '=';
    let body = part;
    const m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(part);
    if (m) { op = m[1] || '='; body = m[2]; }
    if (op === '^' || op === '~') {
      // 常见的"同大版本"简写：^1.2 → >=1.2.0 <2.0.0；~1.2 → >=1.2.0 <1.3.0
      const v = parseVersion(padVersion(body));
      if (v === null) return false;
      const lo = `${v.major}.${v.minor}.${v.patch}`;
      const hi = op === '^' ? `${v.major + 1}.0.0` : `${v.major}.${v.minor + 1}.0`;
      if (compareVersion(version, lo) < 0) return false;
      if (compareVersion(version, hi) >= 0) return false;
      continue;
    }
    const cmp = compareVersion(version, padVersion(body));
    if (op === '>=' && cmp < 0) return false;
    if (op === '>' && cmp <= 0) return false;
    if (op === '<=' && cmp > 0) return false;
    if (op === '<' && cmp >= 0) return false;
    if (op === '=' && cmp !== 0) return false;
  }
  return true;
}

/** 必填字段。缺任何一个都算清单不合格（技术细节 A 节标 ✓ 的那些）。 */
export const REQUIRED_FIELDS = ['name', 'version', 'dsh', 'capabilityScopes', 'patch'];

/**
 * 校验单个 manifest。
 *
 * 规则（按技术细节 A 节 + 基准②）：
 *   · name / version / dsh / capabilityScopes / patch 必填；
 *   · version 必须是三层版本号；
 *   · capabilityScopes 必须是字符串数组，且**为空时拒装**（空 = 这个插件没有明确职责，等于越界）；
 *   · compat / provides / requires / outOfScope 可选，但类型要对。
 *
 * @returns {{ok:true, value:object}|{ok:false, error:string}}
 */
export function validateManifest(raw, label = '(未命名)') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${label}: manifest 必须是对象` };
  }
  for (const key of REQUIRED_FIELDS) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') {
      return { ok: false, error: `${label}: 缺必填字段 ${key}` };
    }
  }
  if (parseVersion(raw.version) === null) {
    return { ok: false, error: `${label}: version 必须形如 1.2.3（收到 ${JSON.stringify(raw.version)}）` };
  }
  if (!Array.isArray(raw.capabilityScopes)) {
    return { ok: false, error: `${label}: capabilityScopes 必须是数组` };
  }
  const scopes = raw.capabilityScopes.map((s) => String(s ?? '').trim()).filter(Boolean);
  if (scopes.length === 0) {
    return { ok: false, error: `${label}: capabilityScopes 为空，拒装（插件必须声明它负责的能力域）` };
  }
  for (const key of ['provides', 'requires', 'outOfScope']) {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) {
      return { ok: false, error: `${label}: ${key} 必须是数组` };
    }
  }
  if (raw.compat !== undefined) {
    if (!raw.compat || typeof raw.compat !== 'object' || Array.isArray(raw.compat)) {
      return { ok: false, error: `${label}: compat 必须是 { 插件名: 版本区间 } 对象` };
    }
    for (const [k, v] of Object.entries(raw.compat)) {
      if (typeof v !== 'string' || v.trim() === '') {
        return { ok: false, error: `${label}: compat.${k} 必须是版本区间字符串` };
      }
    }
  }
  return {
    ok: true,
    value: {
      name: String(raw.name).trim(),
      version: String(raw.version).trim(),
      dsh: String(raw.dsh).trim(),
      compat: raw.compat ? { ...raw.compat } : {},
      provides: Array.isArray(raw.provides) ? raw.provides.map(String) : [],
      requires: Array.isArray(raw.requires) ? raw.requires.map(String) : [],
      capabilityScopes: scopes,
      outOfScope: Array.isArray(raw.outOfScope) ? raw.outOfScope.map(String) : [],
      patch: String(raw.patch).trim(),
      // 以下为"可展示但非判定必需"的透传字段（hub_scan 产出、hub_list 展示用）
      description: typeof raw.description === 'string' ? raw.description : '',
      tools: Array.isArray(raw.tools) ? raw.tools.map(String) : [],
      interfaces: Array.isArray(raw.interfaces) ? raw.interfaces.map(String) : [],
      inference: typeof raw.inference === 'string' ? raw.inference : '',
    },
  };
}

/**
 * 校验整个 registry（`{ schemaVersion, plugins: [...] }`）。
 * 单个不合格不阻断其它插件：合格进 `accepted`，不合格进 `rejected`（带原因）。
 */
export function validateRegistry(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const list = Array.isArray(doc.plugins) ? doc.plugins : [];
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  for (const item of list) {
    const label = item && typeof item === 'object' && item.name ? String(item.name) : '(未命名)';
    const v = validateManifest(item, label);
    if (!v.ok) { rejected.push({ name: label, error: v.error }); continue; }
    if (seen.has(v.value.name)) { rejected.push({ name: label, error: `${label}: 清单里重复出现` }); continue; }
    seen.add(v.value.name);
    accepted.push(v.value);
  }
  return { schemaVersion: doc.schemaVersion ?? 1, accepted, rejected };
}

/**
 * 两个插件之间的兼容判定（基准③ + 双向互记）。
 *
 * 顺序：
 *   1. 大版本不同 → 不兼容（跨大版本默认不兼容）；
 *   2. 互相记录了对方（且版本落在区间内）→ 兼容（同款）；
 *   3. 只有一边记录 → 由**记录方**决定，记录方声明兼容就算兼容（它是后发布者）；
 *   4. 都没记录 → 不兼容。
 *
 * @param {object} a 已校验的 manifest
 * @param {object} b 已校验的 manifest
 */
export function checkCompat(a, b) {
  const ma = majorOf(a.version);
  const mb = majorOf(b.version);
  if (ma === null || mb === null) {
    return { compatible: false, reason: 'version-invalid', detail: '版本号无法解析' };
  }
  if (ma !== mb) {
    return {
      compatible: false,
      reason: 'cross-major',
      detail: `${a.name}@${a.version} 与 ${b.name}@${b.version} 大版本不同（${ma} vs ${mb}）`,
    };
  }
  const aRange = a.compat ? a.compat[b.name] : undefined;
  const bRange = b.compat ? b.compat[a.name] : undefined;
  const aRecords = aRange !== undefined && satisfies(b.version, aRange);
  const bRecords = bRange !== undefined && satisfies(a.version, bRange);
  if (aRecords && bRecords) {
    return { compatible: true, reason: 'mutual', detail: `双方互记：${a.name}↔${b.name}` };
  }
  if (aRecords || bRecords) {
    const who = aRecords ? a.name : b.name;
    return {
      compatible: true,
      reason: 'one-way',
      detail: `只有 ${who} 记录了对方；按"后发布者决定"，由 ${who} 的声明判为兼容`,
    };
  }
  return {
    compatible: false,
    reason: 'no-record',
    detail: `双方都没有记录对方（${a.name}.compat 里无 ${b.name}，反之亦然）`,
  };
}
