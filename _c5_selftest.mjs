/**
 * 构建锁C · 第 5 步自测（构建前后指纹 / tainted / pico_flash 默认拒绝 + force 记账）
 * 跑法：node _agents\a0path-plugins\_c5_selftest.mjs
 * 全程临时目录 + 临时 git 仓库；不碰硬件、不真构建、不真烧。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'c5-home-'));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'c5-root-'));
const TRUST = fs.mkdtempSync(path.join(os.tmpdir(), 'c5-trust-'));
process.env.DSH_HOME = HOME;

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const mod = await import(pathToFileURL(path.join(HERE, 'dsh-picophone', 'index.js')).href);
const T = mod._test;

let passed = 0;
const ok = (label, cond, extra = '') => { assert.ok(cond, `${label}${extra ? ' :: ' + extra : ''}`); passed += 1; console.log(`  ✓ ${label}`); };

const OUT = path.join(HOME, 'cmd-out.txt');
function runCmd(line) {
  const r = spawnSync('cmd', ['/d', '/s', '/c', `"${line}"`], { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  return r.status;
}
function quote(a) { return /[\s"]/.test(a) ? `"${a}"` : a; }
function git(cwd, ...args) {
  const line = ['git', '-c', 'user.email=a@b.c', '-c', 'user.name=t', '-C', quote(cwd), ...args.map(quote)].join(' ') + ` > "${OUT}" 2>&1`;
  const code = runCmd(line);
  if (code !== 0) throw new Error('git failed: ' + fs.readFileSync(OUT, 'utf8').slice(0, 300));
  return fs.readFileSync(OUT, 'utf8');
}
// 受限环境 spawn 管道被拒 ⇒ 注入一个走 cmd 文件重定向的执行器（测试缝 cfg.gitExec）
function makeGitExec() {
  return (dir, args) => {
    const out = path.join(HOME, 'ge-' + Math.random().toString(36).slice(2) + '.txt');
    const line = ['git', '-c', 'safe.directory=*', '-C', quote(dir), ...args.map(quote)].join(' ') + ` > "${out}" 2>&1`;
    const code = runCmd(line);
    const txt = fs.readFileSync(out, 'utf8');
    try { fs.rmSync(out, { force: true }); } catch {}
    if (code !== 0) throw new Error('git failed');
    return txt;
  };
}
function initRepo(dir, files = { 'a.txt': 'a' }) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), c, 'utf8');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'c1');
}

// 构建根 = ROOT（本身是仓库）；build/ 里住着一个仓库（§9）；node_modules 里的要跳过；另有一个 gitfile 仓库（worktree）
initRepo(ROOT, { 'README.txt': 'root' });
initRepo(path.join(ROOT, 'libs', 'subrepo'));
initRepo(path.join(ROOT, 'build', 'nested-repo'));
initRepo(path.join(ROOT, 'node_modules', 'nm-repo'));
let worktreeCreated = false;
try {
  git(ROOT, 'worktree', 'add', '-q', path.join(ROOT, 'wt-repo'), 'HEAD');
  worktreeCreated = true;
} catch { /* 环境不支持 worktree 就跳过这一条 */ }

console.log('[1] 发现所有 .git（不进 .git 内部、跳过 node_modules、不跳过 build）');
{
  const repos = T.discoverGitRepos(ROOT).map((p) => path.relative(ROOT, p).replace(/\\/g, '/')).sort();
  ok('包含根仓库', repos.includes(''));
  ok('包含 libs/subrepo', repos.includes('libs/subrepo'));
  ok('包含 build 里的仓库（不跳过 build）', repos.includes('build/nested-repo'));
  ok('跳过 node_modules', !repos.some((r) => r.startsWith('node_modules')));
  if (worktreeCreated) ok('gitfile（worktree .git 是文件）也被发现', repos.includes('wt-repo'));
}

console.log('[2] 指纹：每仓 HEAD + status --porcelain -uall 哈希；未改动前后一致');
{
  const cfg2 = T.resolveConfig({ root: ROOT, repo: ROOT, trustDir: TRUST });
  cfg2.gitExec = makeGitExec();
  const fp1 = T.fingerprintBuildTree(cfg2, ROOT);
  const fp2 = T.fingerprintBuildTree(cfg2, ROOT);
  ok('未改动时前后 hash 一致', fp1.hash === fp2.hash);
  ok('指纹含每个仓库的 HEAD 与 statusHash', fp1.repos.length >= 3 && fp1.repos.every((r) => 'head' in r && 'statusHash' in r));
  // 在 build 里的仓库改一个未跟踪文件 ⇒ status 变
  fs.writeFileSync(path.join(ROOT, 'build', 'nested-repo', 'new-file.txt'), 'x', 'utf8');
  const fp3 = T.fingerprintBuildTree(cfg2, ROOT);
  ok('工作树变了 ⇒ 总 hash 变', fp3.hash !== fp1.hash);
  const nested = fp3.repos.find((r) => r.dir.endsWith(path.join('build', 'nested-repo')));
  ok('变化落在对应仓的 statusHash', nested && nested.statusHash !== fp1.repos.find((r) => r.dir === nested.dir).statusHash);
}

console.log('[3] 构建前后不一致 ⇒ build_info.txt 写 tainted');
{
  const cfg = T.resolveConfig({ root: ROOT, repo: ROOT, trustDir: TRUST });
  cfg.gitExec = makeGitExec();
  const before = T.fingerprintBuildTree(cfg, ROOT);
  fs.writeFileSync(path.join(ROOT, 'build', 'nested-repo', 'another.txt'), 'y', 'utf8');
  const after = T.fingerprintBuildTree(cfg, ROOT);
  const outDir = path.join(ROOT, 'build');
  const info = T.writeBuildInfo(cfg, outDir, 'root', {}, { tainted: JSON.stringify(before) !== JSON.stringify(after), before, after });
  const onDisk = JSON.parse(fs.readFileSync(path.join(outDir, 'build_info.txt'), 'utf8'));
  ok('tainted = true 落盘', onDisk.tainted === true);
  ok('前后指纹都落盘', onDisk.fingerprint.before.hash === before.hash && onDisk.fingerprint.after.hash === after.hash);
  ok('返回值带 tainted', info.tainted === true);
}

console.log('[4] pico_flash：tainted 默认拒绝；force 才放行并记账（不碰板子）');
{
  const cfg = T.resolveConfig({ root: ROOT, repo: ROOT, trustDir: TRUST });
  const firmware = path.join(ROOT, 'build', 'PicoPhone.uf2');
  // 造一个能通过 B-1 断言的最小合法 UF2（1 块）
  const uf2 = Buffer.alloc(512);
  uf2.writeUInt32LE(0x0A324655, 0);
  uf2.writeUInt32LE(0x9E5D5157, 4);
  uf2.writeUInt32LE(0x10000000, 12);
  uf2.writeUInt32LE(16, 16);
  uf2.writeUInt32LE(0x0AB16F30, 508);
  fs.writeFileSync(firmware, uf2);
  // 上面 [3] 已在 build/ 写了 tainted 的 build_info.txt

  const blocked = await T.opFlash(cfg, { method: 'backdoor', firmware, skipVolumeCheck: true }, {});
  ok('tainted 默认拒绝（在 B 断言之前）', blocked.ok === false && blocked.json && blocked.json.tainted === true, blocked.text);
  ok('拒绝文案带 tainted 与 force 提示', /tainted/.test(blocked.text) && /force/.test(blocked.text));

  // force：会走到锁 + 记账；临时仓库里没有 flash 脚本 ⇒ 失败即止（不碰硬件）
  const forced = await T.opFlash(cfg, { method: 'backdoor', firmware, force: true, skipVolumeCheck: true, timeoutMs: 1000 }, {});
  const ledgerFile = path.join(ROOT, 'debug_logs', 'flash_ledger.jsonl');
  let lines = [];
  try { lines = fs.readFileSync(ledgerFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch {}
  const last = lines[lines.length - 1];
  ok('force 不再被 tainted 拦（走完流程并返回）', forced.ok === false && !/被标记为 tainted/.test(forced.text), forced.text.slice(0, 120));
  ok('账本记下 tainted=true 且 taintedBypass=true', !!last && last.tainted === true && last.taintedBypass === true, JSON.stringify(last));
}

console.log(`\n全部通过：${passed} 项`);
fs.rmSync(HOME, { recursive: true, force: true });
fs.rmSync(ROOT, { recursive: true, force: true });
fs.rmSync(TRUST, { recursive: true, force: true });
