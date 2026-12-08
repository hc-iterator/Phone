/**
 * dsh-plugin-hub —— 插件管理中枢（第一期骨架）
 * ===========================================================================
 * 第一期只做"看得见、判得出"，**不加载、不装配、不改任何插件**：
 *   · hub_list  —— 列出清单里的插件（版本 / 能力域 / 提供与需要的接口）
 *   · hub_check —— 给 {plugin, need}，按"双向互记 + 同大版本"判定兼容
 *
 * 数据来源：`%DSH_HOME%/plugin-registry/manifests.json`
 *   { "schemaVersion": 1, "plugins": [ manifest, ... ] }
 *   文件不存在时返回空清单（**不创建**），并如实告诉调用方"还没有清单"。
 *
 * 为什么先只做只读：技术细节 B 节要求"握手失败不阻塞启动、插件降为最小能力集"，
 * 那套降级逻辑必须建立在"清单可信、判定可靠"之上；判定还没被人反复试过之前就让它
 * 动加载，是最容易把 3080 弄挂的一步。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRegistry, checkCompat, satisfies, parseVersion } from './lib/manifest.js';
import { buildManifest, buildDocument, inferScopes } from './lib/scan.js';

export const name = 'dsh-plugin-hub';
export const inject = ['tools'];

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

/** dsh-plugins 目录：优先环境变量，否则按本文件位置（<root>/dsh-plugins/dsh-plugin-hub/）上推两级。 */
export function defaultPluginsDir() {
  if (process.env.DSH_PLUGINS_DIR) return process.env.DSH_PLUGINS_DIR;
  const here = import.meta.dirname || path.dirname(new URL(import.meta.url).pathname);
  return path.resolve(here, '..');
}

/** 清单文件位置（技术细节 B 节：读清单，不广播、不互相探测）。 */
export function registryFile(dshHome = DSH_HOME) {
  return path.join(dshHome, 'plugin-registry', 'manifests.json');
}

/**
 * 读并校验清单。
 * @returns {{ok:boolean, file:string, exists:boolean, accepted:Array, rejected:Array, error?:string}}
 */
export function loadRegistry(dshHome = DSH_HOME) {
  const file = registryFile(dshHome);
  if (!fs.existsSync(file)) {
    return { ok: true, file, exists: false, accepted: [], rejected: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const v = validateRegistry(raw);
    return { ok: true, file, exists: true, ...v };
  } catch (error) {
    // 坏清单不猜、不修：如实报错，让调用方知道判定结果不可信。
    return { ok: false, file, exists: true, accepted: [], rejected: [], error: `清单解析失败：${(error && error.message) || error}` };
  }
}

/**
 * 扫插件目录生成清单（hub_scan 的 IO 部分）。
 * 每个插件目录读 package.json + index.js + cordis.patch.yml；读不到的跳过并计入 errors（不静默）。
 */
export function scanPluginsDir(pluginsDir, { now = Date.now() } = {}) {
  const dirs = [];
  let entries = [];
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch (error) {
    return { ok: false, error: `插件目录读不到：${pluginsDir}（${(error && error.message) || error}）`, manifests: [], errors: [] };
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
    dirs.push(e.name);
  }
  const manifests = [];
  const errors = [];
  for (const dirName of dirs.sort()) {
    const dir = path.join(pluginsDir, dirName);
    const pkgFile = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgFile)) { errors.push({ name: dirName, error: '没有 package.json' }); continue; }
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')); }
    catch (error) { errors.push({ name: dirName, error: `package.json 解析失败：${(error && error.message) || error}` }); continue; }
    // 工具可能定义在 index.js / lib/*.js / tools/*.js 里：都读一遍再抠名字，
    // 否则把工具放 lib 的插件会被误判成"没有工具 → unknown"。
    let indexSource = '';
    const carriers = ['index.js', 'client.js'];
    for (const sub of ['lib', 'tools', 'src']) {
      const subDir = path.join(dir, sub);
      if (!fs.existsSync(subDir)) continue;
      try {
        for (const f of fs.readdirSync(subDir)) {
          if (/\.(m?js)$/.test(f)) carriers.push(path.join(sub, f));
        }
      } catch { /* 子目录读不到就跳过 */ }
    }
    for (const rel of carriers) {
      try { indexSource += '\n' + fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { /* 该文件不存在就算了 */ }
    }
    manifests.push(buildManifest({ pkg, patchPath: 'cordis.patch.yml', indexSource, dirName, now }));
  }
  return { ok: true, manifests, errors };
}

/** 写清单文件（原子：tmp → rename）。 */
export function writeRegistry(doc, dshHome = DSH_HOME) {
  const file = registryFile(dshHome);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}
/** 在已校验清单里找插件（按名字，大小写敏感）。 */
function findPlugin(accepted, name) {
  return accepted.find((p) => p.name === String(name ?? '').trim()) || null;
}

/** 按接口名反查提供者（provides 里含该接口的第一个插件）。 */
function findByInterface(accepted, iface) {
  return accepted.find((p) => p.provides.includes(iface)) || null;
}

const textOf = (v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }];
const OUTPUT = { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => textOf(v) };

export const TOOLS = [
  {
    name: 'hub_list',
    description: 'List every plugin in plugin-registry/manifests.json with its version, capability scopes and interfaces. Read-only.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        scope: { type: 'string', description: '只列声明了该能力域的插件（可选）' },
      },
    },
    output: OUTPUT,
    execute(args = {}) {
      const reg = loadRegistry();
      if (!reg.ok) return { ok: false, error: reg.error, text: reg.error };
      const scope = String(args.scope ?? '').trim();
      const rows = scope === '' ? reg.accepted : reg.accepted.filter((p) => p.capabilityScopes.includes(scope));
      const lines = [];
      if (!reg.exists) {
        lines.push(`还没有插件清单：${reg.file}（文件不存在，未创建）`);
      } else {
        lines.push(`清单：${reg.file}`);
        lines.push(`插件 ${rows.length} 个${scope ? `（能力域 = ${scope}）` : ''}，被拒 ${reg.rejected.length} 个`);
      }
      for (const p of rows) {
        lines.push(`- ${p.name}@${p.version}  dsh ${p.dsh}`);
        lines.push(`    能力域：${p.capabilityScopes.join(', ')}`);
        if (p.provides.length) lines.push(`    提供：${p.provides.join(', ')}`);
        if (p.requires.length) lines.push(`    需要：${p.requires.join(', ')}`);
        if (p.outOfScope.length) lines.push(`    不碰：${p.outOfScope.join(', ')}`);
      }
      for (const r of reg.rejected) lines.push(`- ✗ ${r.name}：${r.error}`);
      return {
        ok: true, file: reg.file, exists: reg.exists,
        plugins: rows, rejected: reg.rejected,
        text: lines.join('\n'),
      };
    },
  },
  {
    name: 'hub_check',
    description: 'Check whether one plugin can work with another: same major version plus the two-way compatibility record rule. Read-only, no loading.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        plugin: { type: 'string', description: '要检查的插件名（清单里的 name）' },
        need: { type: 'string', description: '需要与之协作的插件名，或某个接口名（如 bus.send）' },
      },
      required: ['plugin', 'need'],
    },
    output: OUTPUT,
    execute(args = {}) {
      const reg = loadRegistry();
      if (!reg.ok) return { ok: false, error: reg.error, text: reg.error };
      const self = findPlugin(reg.accepted, args.plugin);
      if (!self) {
        return {
          ok: false, compatible: false, reason: 'unknown-plugin',
          text: `清单里没有插件 ${JSON.stringify(String(args.plugin ?? ''))}${reg.exists ? '' : '（清单文件不存在）'}`,
        };
      }
      const needRaw = String(args.need ?? '').trim();
      if (needRaw === '') return { ok: false, compatible: false, reason: 'bad-need', text: 'need 不能为空' };

      // need 先按插件名找，找不到再按接口名找——调用方常常只记得接口名。
      let target = findPlugin(reg.accepted, needRaw);
      let via = 'plugin';
      if (!target) {
        target = findByInterface(reg.accepted, needRaw);
        via = 'interface';
      }
      if (!target) {
        return {
          ok: true, compatible: false, reason: 'need-not-in-registry',
          text: `清单里没有 ${JSON.stringify(needRaw)} 这个插件或接口，无法判定（缺方不等于不兼容，需先补清单）`,
        };
      }

      const verdict = checkCompat(self, target);
      const lines = [
        `${self.name}@${self.version}  ↔  ${target.name}@${target.version}（按${via === 'interface' ? `接口 ${needRaw}` : '插件名'}匹配）`,
        `结论：${verdict.compatible ? '兼容' : '不兼容'}（${verdict.reason}）`,
        `说明：${verdict.detail}`,
      ];
      // 同大版本但没互记时，把"该补哪一条"直接说清楚，免得两边对着清单猜。
      if (!verdict.compatible && verdict.reason === 'no-record') {
        lines.push(`补法：在 ${self.name} 的 compat 里加 "${target.name}": ">=${target.version}"，或反过来；双方都写则判"同款"。`);
      }
      if (via === 'interface' && verdict.compatible) {
        const reqOk = self.requires.includes(needRaw) || self.requires.length === 0;
        lines.push(`接口 ${needRaw} 由 ${target.name} 提供；${reqOk ? `${self.name} 声明需要它` : `${self.name} 未在 requires 里声明它（仍可用，但属于隐式依赖）`}`);
      }
      return {
        ok: true,
        compatible: verdict.compatible,
        reason: verdict.reason,
        plugin: { name: self.name, version: self.version, major: parseVersion(self.version)?.major ?? null },
        target: { name: target.name, version: target.version, major: parseVersion(target.version)?.major ?? null },
        text: lines.join('\n'),
      };
    },
  },
  {
    name: 'hub_scan',
    description: 'Scan dsh-plugins/*/package.json and write plugin-registry/manifests.json (name/version/description/capabilityScopes/interfaces/tools). Plugins whose scope cannot be inferred go to "unknown", never dropped.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        pluginsDir: { type: 'string', description: '插件目录（默认自动找 dsh-plugins）' },
        dryRun: { type: 'boolean', description: '只扫描不写文件（默认 false）' },
      },
    },
    output: OUTPUT,
    execute(args = {}) {
      const dir = String(args.pluginsDir ?? '').trim() || defaultPluginsDir();
      const r = scanPluginsDir(dir);
      if (!r.ok) return { ok: false, error: r.error, text: r.error };
      const doc = buildDocument(r.manifests);
      let file = '';
      if (!args.dryRun) {
        try { file = writeRegistry(doc); }
        catch (error) {
          const msg = `写清单失败：${(error && error.message) || error}`;
          return { ok: false, error: msg, text: msg };
        }
      }
      const lines = [
        `扫描 ${dir}`,
        `插件 ${doc.stats.total} 个：推断出能力域 ${doc.stats.scoped} 个，unknown ${doc.stats.unknown} 个`,
        file ? `已写入：${file}` : '--dry-run：未写文件',
      ];
      if (doc.stats.unknownPlugins.length) lines.push(`unknown（未推断出能力域，仍保留）：${doc.stats.unknownPlugins.join(', ')}`);
      if (r.errors.length) lines.push(`跳过 ${r.errors.length} 个：${r.errors.map((e) => `${e.name}（${e.error}）`).join('; ')}`);
      return { ok: true, file, stats: doc.stats, errors: r.errors, manifests: doc.plugins, text: lines.join('\n') };
    },
  },
];

/** 供测试用：判定的入口（不需要工具层）。 */
export { checkCompat, satisfies, validateRegistry };

export function apply(ctx) {
  for (const def of TOOLS) {
    const tool = {
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      output: def.output,
      execute: (args) => def.execute(args ?? {}),
    };
    ctx.effect(() => ctx.tools.register(tool), `dsh-plugin-hub: ${def.name}`);
  }
}
