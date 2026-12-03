#!/usr/bin/env node
/**
 * 插件包体检：按统一原则逐个检查 dsh-plugins/ 下的包。
 *
 * 检查项（对应"每包独立可用、可一键安装"）：
 *   1. package.json 存在且 name/version 合法
 *   2. cordis.patch.yml 存在（装了要能生效）
 *   3. package.json 里有 dsh.bundle.patch 声明（install_bundle 才认）
 *   4. README.md 存在且含安装命令（install_bundle 或 dsh plugin）
 *   5. 有自测文件（*.test.mjs）
 *   6. index.js 里没有硬 import 别家 @local 包
 *
 * 用法：node tools/check-plugin-packages.mjs [--dir dsh-plugins]
 * 退出码：0 = 全部合格；1 = 有不合格项
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const dirArg = process.argv.indexOf('--dir');
const BASE = dirArg > 0 ? path.resolve(process.argv[dirArg + 1]) : path.join(ROOT, 'dsh-plugins');

const SKIP = new Set(['_backups', '.certs', 'docs', 'patches', 'node_modules']);

const rows = [];
for (const entry of fs.readdirSync(BASE, { withFileTypes: true })) {
  if (!entry.isDirectory() || SKIP.has(entry.name)) continue;
  const dir = path.join(BASE, entry.name);
  const pkgPath = path.join(dir, 'package.json');
  const hasPkg = fs.existsSync(pkgPath);
  let pkg = {};
  if (hasPkg) { try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch { pkg = {}; } }

  const hasPatch = fs.existsSync(path.join(dir, 'cordis.patch.yml'));
  const hasBundle = Boolean(pkg.dsh?.bundle?.patch || pkg.dsh?.bundle || pkg.dsh?.preset);

  const readmePath = path.join(dir, 'README.md');
  const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
  const hasInstall = /install_bundle|plugin_manager|dsh plugin|install\.ps1/i.test(readme);

  const tests = fs.readdirSync(dir, { recursive: true })
    .filter((f) => String(f).endsWith('.test.mjs')).length;

  let hardDeps = [];
  const idx = path.join(dir, 'index.js');
  if (fs.existsSync(idx)) {
    const src = fs.readFileSync(idx, 'utf8');
    const re = /from\s+['"](@local\/[^'"]+)['"]/g;
    let m;
    while ((m = re.exec(src))) hardDeps.push(m[1]);
  }

  const checks = {
    package: hasPkg && Boolean(pkg.name),
    patch: hasPatch,
    bundle: hasBundle,
    readme: readme.length > 0,
    install: hasInstall,
    tests: tests > 0,
    noHardDep: hardDeps.length === 0,
  };
  // 「可独立安装」判据：patch + bundle 声明 + README + 安装命令 + 无硬依赖（测试单列，不混入）
  const installable = checks.package && checks.patch && checks.bundle && checks.readme && checks.install && checks.noHardDep;
  const ok = installable && checks.tests;
  rows.push({ name: entry.name, ok, installable, checks, tests, hardDeps });
}

const pad = (s, n) => String(s).padEnd(n);
console.log(pad('包名', 26) + pad('patch', 7) + pad('bundle', 8) + pad('README', 8) + pad('安装式', 8) + pad('测试', 6) + '硬依赖');
for (const r of rows) {
  const mark = (b) => (b ? '✓' : '✗');
  console.log(
    pad(r.name, 26) +
    pad(mark(r.checks.patch), 7) +
    pad(mark(r.checks.bundle), 8) +
    pad(mark(r.checks.readme), 8) +
    pad(mark(r.checks.install), 8) +
    pad(r.checks.tests ? r.tests : '0', 6) +
    (r.hardDeps.length ? r.hardDeps.join(',') : '-')
  );
}

const total = rows.length;
const okCount = rows.filter((r) => r.ok).length;
const instCount = rows.filter((r) => r.installable).length;
const fail = rows.filter((r) => !r.ok);
console.log(`\n合计 ${total} 个包：完全合格 ${okCount}，待修 ${fail.length}`);
if (fail.length) {
  const missing = { patch: 0, bundle: 0, install: 0, tests: 0, hardDep: 0 };
  for (const r of fail) {
    if (!r.checks.patch) missing.patch++;
    if (!r.checks.bundle) missing.bundle++;
    if (!r.checks.install) missing.install++;
    if (!r.checks.tests) missing.tests++;
    if (!r.checks.noHardDep) missing.hardDep++;
  }
  console.log(`缺口统计：无 patch ${missing.patch} · 无 bundle 声明 ${missing.bundle} · 无安装命令 ${missing.install} · 无测试 ${missing.tests} · 有硬依赖 ${missing.hardDep}`);
  process.exit(1);
}
