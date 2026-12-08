/**
 * 清单生成（hub_scan）自测：纯函数 4 条 + 目录扫描 1 条 + 工具链路 2 条。
 *
 * 覆盖：
 *   ① inferScopes：工具名前缀 → 能力域，一个插件可多域
 *   ② inferScopes：没有工具名时按插件名兜底
 *   ③ collectTools：只认 snake_case 工具名，不把 `export const name` 当工具
 *   ④ buildManifest：产出能过 validateManifest；推不出域时进 unknown 而不是被丢弃
 *   ⑤ scanPluginsDir：临时目录两个插件（一个有工具、一个没有）→ unknown 保留
 *   ⑥ hub_scan 工具：写到 %DSH_HOME%/plugin-registry/manifests.json
 *   ⑦ hub_list 工具：能读回同一份清单，unknown 插件也出现在列表里
 *
 * 跑法：node test/scan.test.mjs；退出码 0 = 全过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const HOME = path.join(os.tmpdir(), `hub-scan-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
const PLUGINS = path.join(HOME, 'dsh-plugins');
fs.mkdirSync(HOME, { recursive: true });

// 造两个插件目录：一个有工具（能推域），一个没有工具（必须进 unknown）
function mkPlugin(dir, pkg, indexSource) {
  fs.mkdirSync(path.join(PLUGINS, dir), { recursive: true });
  fs.writeFileSync(path.join(PLUGINS, dir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');
  fs.writeFileSync(path.join(PLUGINS, dir, 'index.js'), indexSource || '', 'utf8');
}
mkPlugin('dsh-demo-task', { name: '@local/dsh-demo-task', version: '1.2.3', description: '演示任务插件', engines: { dsh: '>=0.2.2-rc.5 <0.3' } },
  `export const name = '@local/dsh-demo-task';
export const TOOLS = [
  { name: 'task_manage', description: 'x' },
  { name: 'task_board', description: 'y' },
];`);
mkPlugin('dsh-demo-mute', { name: '@local/dsh-demo-mute', version: '0.0.1', description: '什么工具都没有的插件' },
  `export const name = '@local/dsh-demo-mute';`);

process.env.DSH_HOME = HOME;   // 必须在 import index.js 之前：它模块级读 DSH_HOME

const S = await import('../lib/scan.js');
const M = await import('../lib/manifest.js');
const HUB = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  try { assert.ok(cond, name); pass += 1; console.log('PASS', name, extra); }
  catch { fail += 1; console.log('FAIL', name, extra); }
};

// ① 前缀 → 域（多域）
{
  const scopes = S.inferScopes(['task_manage', 'git_commit', 'gui_click']);
  ok('1 一个插件可多域', scopes.includes('task') && scopes.includes('git') && scopes.includes('gui'), scopes.join(','));
}

// ② 前缀推不出时按插件名兜底
{
  const scopes = S.inferScopes([], 'dsh-memory-policy');
  ok('2 无工具时按插件名兜底', scopes.includes('memory'), scopes.join(','));
}

// ③ 工具名提取
{
  const src = `export const name = 'dsh-x';
export const TOOLS = [{ name: 'mem_event', description: 'a' }, { name: 'Weird Name' }];
const cfg = { name: 'shouldNotCount' };`;
  const tools = S.collectTools(src);
  ok('3 只认 snake_case 工具名', tools.includes('mem_event') && !tools.includes('shouldNotCount'), tools.join(','));
}

// ④ buildManifest：过校验 + unknown 不丢
{
  const good = S.buildManifest({
    pkg: { name: '@local/dsh-a', version: '1.0.0', description: 'd', engines: { dsh: '>=0.2' } },
    indexSource: `TOOLS=[{name:'task_round'}]`, dirName: 'dsh-a', patchPath: 'cordis.patch.yml', now: 1,
  });
  const v = M.validateManifest(good, 'dsh-a');
  ok('4a 产出能过 validateManifest', v.ok === true, v.ok ? '' : v.error);
  ok('4b 能力域按工具推出', good.capabilityScopes.includes('task'), good.capabilityScopes.join(','));

  const mute = S.buildManifest({ pkg: { name: '@local/dsh-mute', version: '0.0.1' }, dirName: 'dsh-mute', now: 1 });
  ok('4c 推不出域时标 unknown', mute.capabilityScopes.length === 1 && mute.capabilityScopes[0] === 'unknown' && mute.inference === 'unknown', JSON.stringify(mute.capabilityScopes));
  ok('4d unknown 也能过校验（不被丢）', M.validateManifest(mute, 'dsh-mute').ok === true);
}

// ⑤ 目录扫描
{
  const r = HUB.scanPluginsDir(PLUGINS, { now: 42 });
  ok('5a 扫到 2 个插件', r.ok && r.manifests.length === 2, String(r.manifests && r.manifests.length));
  const names = r.manifests.map((m) => m.name).sort();
  ok('5b unknown 插件仍在结果里', names.includes('@local/dsh-demo-mute'), names.join(','));
  const doc = S.buildDocument(r.manifests, 42);
  ok('5c 统计分开计 scoped/unknown', doc.stats.total === 2 && doc.stats.scoped === 1 && doc.stats.unknown === 1, JSON.stringify(doc.stats));
}

// ⑥ hub_scan 工具写文件
{
  const scan = HUB.TOOLS.find((t) => t.name === 'hub_scan');
  const out = scan.execute({ pluginsDir: PLUGINS });
  ok('6a hub_scan 返回成功并给路径', out.ok === true && String(out.file).endsWith('manifests.json'), String(out.file));
  const file = HUB.registryFile(HOME);
  ok('6b 清单文件已落盘', fs.existsSync(file));
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok('6c 顶层含 version:1 与 plugins', doc.version === 1 && Array.isArray(doc.plugins) && doc.plugins.length === 2, String(doc.plugins && doc.plugins.length));
  const one = doc.plugins.find((p) => p.name === '@local/dsh-demo-task');
  ok('6d 字段齐（description/interfaces/tools）', !!one && one.description === '演示任务插件' && Array.isArray(one.tools) && one.tools.includes('task_manage'), JSON.stringify(one && one.tools));
}

// ⑦ hub_list 读得回
{
  const list = HUB.TOOLS.find((t) => t.name === 'hub_list');
  const out = list.execute({});
  ok('7a hub_list 不再报"没有清单"', out.ok === true && out.exists === true, String(out.text).slice(0, 40));
  ok('7b 列表里有 2 个插件', Array.isArray(out.plugins) && out.plugins.length === 2, String(out.plugins && out.plugins.length));
  const mute = (out.plugins || []).find((p) => p.name === '@local/dsh-demo-mute');
  ok('7c unknown 插件在列表里（没被静默丢弃）', !!mute && mute.capabilityScopes.includes('unknown'), JSON.stringify(mute && mute.capabilityScopes));
  ok('7d 按 scope 过滤可用', list.execute({ scope: 'task' }).plugins.length === 1, String(list.execute({ scope: 'task' }).plugins.length));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
process.exitCode = fail === 0 ? 0 : 1;
