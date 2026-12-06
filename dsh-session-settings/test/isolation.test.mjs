/**
 * dsh-session-settings · 隔离性自测（静态 + 目录级）
 * 跑法：node test/isolation.test.mjs
 *
 * 目的：证明这个插件只在自己目录与 <DSH_HOME>/session-settings 里活动，
 * 不改 dsh-plugins\ 下的任何文件，也不搬走权限逻辑。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');

test('1 必需文件齐全', () => {
  for (const f of ['package.json', 'index.js', 'client.js', 'README.md', 'cordis.patch.yml', 'lib/settings.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `缺少 ${f}`);
  }
});

test('2 package.json：名字、bundle patch、client 配置', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'dsh-session-settings');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(fs.existsSync(path.join(ROOT, 'cordis.patch.yml')));
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(read('cordis.patch.yml').includes("name: 'dsh-session-settings'"));
});

test('3 client 只连新前缀，不再碰 admin-gate 的接口', () => {
  const client = read('client.js');
  assert.ok(client.includes('/.dsh-session-settings'), '应使用新前缀');
  assert.equal(client.includes('/.dsh-admin-gate'), false, '不能残留 admin-gate 的 API 前缀');
  assert.ok(client.includes("id: 'dsh-session-settings'"), '模块 id 应与包名一致');
});

test('4 未搬走权限逻辑（无 pm_grant / pm_revoke / pm_who / 权限判定）', () => {
  // 注释里说明"这些留在 admin-gate"是允许的；这里只看真实代码。
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const all = strip(read('index.js')) + strip(read('lib/settings.js')) + strip(read('client.js'));
  for (const bad of ['pm_grant', 'pm_revoke', 'pm_who', 'grantAdmin', 'revokeAdmin', 'PERMISSIONS']) {
    assert.equal(all.includes(bad), false, `不应出现 ${bad}`);
  }
});

test('5 不注册工具、不写 dsh-plugins 路径', () => {
  const index = read('index.js');
  assert.equal(index.includes('tools.register'), false);
  assert.equal(index.includes('dsh-plugins\\'), false);
  assert.equal(index.includes('dsh-plugins/'), false);
});

test('6 写入只落在临时 DSH_HOME/session-settings 内', async () => {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-iso-'));
  process.env.DSH_HOME = HOME;
  const lib = await import('../lib/settings.js');
  const SID = 'session-33333333-3333-4333-8333-333333333333';
  lib.writeOverrides(HOME, SID, { identityPrompt: '只写自己目录' });

  const created = fs.readdirSync(HOME);
  assert.deepEqual(created, ['session-settings'], '临时 home 下只应出现 session-settings');
  const files = fs.readdirSync(path.join(HOME, 'session-settings'));
  assert.deepEqual(files, [`${SID}.json`]);
});
