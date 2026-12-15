/**
 * A0 路径配置化 · 插件侧自测（不碰硬件、不注册工具、不改真实 profile）
 * 跑法：node _agents/a0path-plugins/_a0_selftest.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const mod = await import(pathToFileURL(path.join(HERE, 'dsh-picophone', 'index.js')).href);
const T = mod._test;

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'a0-root-'));
const OUTSIDE = fs.mkdtempSync(path.join(os.tmpdir(), 'a0-trust-'));
const REPO_OK = path.join(ROOT, 'DeepSeekCode');
fs.mkdirSync(REPO_OK, { recursive: true });

let passed = 0;
const ok = (label, cond, extra = '') => { assert.ok(cond, `${label}${extra ? ' :: ' + extra : ''}`); passed += 1; console.log(`  ✓ ${label}`); };

console.log('[1] 不给配置 ⇒ 旧推导 + 两条 WARN');
{
  const cfg = T.resolveConfig({ root: ROOT });
  ok('repo 推导到 root\\DeepSeekCode', cfg.repo === path.resolve(REPO_OK), cfg.repo);
  ok('trustDir 推导到工作区父目录', cfg.trustDir === path.resolve(path.join(path.dirname(ROOT), '_picophone_trust')), cfg.trustDir);
  ok('repo WARN 存在', cfg.pathWarnings.some((w) => w.includes('[repo]') && w.includes('搬家后会失效')));
  ok('trustDir WARN 存在', cfg.pathWarnings.some((w) => w.includes('[trustDir]') && w.includes('搬家后会失效')));
}

console.log('[2] 显式合法路径 ⇒ 生效、不 WARN、绝对化');
{
  const cfg = T.resolveConfig({ root: ROOT, repo: REPO_OK, trustDir: OUTSIDE });
  ok('repo 用显式值', cfg.repo === path.resolve(REPO_OK));
  ok('trustDir 用显式值', cfg.trustDir === path.resolve(OUTSIDE));
  ok('无路径 WARN', cfg.pathWarnings.length === 0, JSON.stringify(cfg.pathWarnings));
}

console.log('[3] 显式但不存在 ⇒ 拒绝并列出找过的路径（绝不回落）');
{
  const missing = path.join(ROOT, 'no-such-repo');
  let err = null;
  try { T.resolveConfig({ root: ROOT, repo: missing }); } catch (e) { err = e; }
  ok('抛错', !!err);
  ok('错误里点名 repo 配置值', /repo 配置为/.test(String(err && err.message)));
  ok('错误里列出路径', String(err && err.message).includes(path.resolve(missing)));
  ok('不再返回推导路径', !String(err && err.message).includes(REPO_OK));

  let err2 = null;
  try { T.resolveConfig({ root: ROOT, trustDir: path.join(ROOT, 'no-trust') }); } catch (e) { err2 = e; }
  ok('trustDir 缺失同样拒绝', !!err2 && /trustDir 配置为/.test(err2.message));
}

console.log('[4] 相对路径按 root 解析');
{
  fs.mkdirSync(path.join(OUTSIDE, 'rel-trust'), { recursive: true });
  const cfg = T.resolveConfig({ root: ROOT, repo: 'DeepSeekCode', trustDir: path.join(OUTSIDE, 'rel-trust') });
  ok('相对 repo 落到 root 下', cfg.repo === path.resolve(REPO_OK));
}

console.log('[5] 信任清单 root 字段：有它按其解析，没有才回落 + WARN');
{
  const trustDir = OUTSIDE;
  const baseB = fs.mkdtempSync(path.join(os.tmpdir(), 'a0-baseB-'));
  const scriptRel = 'DeepSeekCode/tools/demo.ps1';
  const file = path.join(baseB, scriptRel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'echo hi', 'utf8');
  const sha = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(file)).digest('hex');

  // 5a：清单写了 root=baseB
  fs.mkdirSync(trustDir, { recursive: true });
  fs.writeFileSync(path.join(trustDir, 'trusted-scripts.json'), JSON.stringify({ root: baseB, scripts: { [scriptRel]: { sha256: sha } } }), 'utf8');
  const cfgA = T.resolveConfig({ root: ROOT, repo: REPO_OK, trustDir });
  const vA = T.trustVerdict(cfgA, file);
  ok('root 字段生效：跨目录键仍匹配', vA.ok === true, JSON.stringify(vA));

  // 5b：清单没有 root ⇒ 按工作区根解析；匹配失败但会 WARN
  const legacyFile = path.join(ROOT, scriptRel);
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.writeFileSync(legacyFile, 'echo legacy', 'utf8');
  const legacySha = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(legacyFile)).digest('hex');
  fs.writeFileSync(path.join(trustDir, 'trusted-scripts.json'), JSON.stringify({ scripts: { [scriptRel]: { sha256: legacySha } } }), 'utf8');
  const cfgB = T.resolveConfig({ root: ROOT, repo: REPO_OK, trustDir });
  const vB = T.trustVerdict(cfgB, legacyFile);
  ok('无 root 时按键匹配工作区根', vB.ok === true, JSON.stringify(vB));
  ok('无 root 时打 WARN', cfgB.pathWarnings.some((w) => w.includes('trusted-scripts.root') && w.includes('搬家后会失效')));
}

console.log('[6] trustDir 落在工作区内 ⇒ trustDirIsSafe 仍拒绝（未改坏）');
{
  const inside = path.join(ROOT, 'inside-trust');
  fs.mkdirSync(inside, { recursive: true });
  const cfg = T.resolveConfig({ root: ROOT, repo: REPO_OK, trustDir: inside });
  ok('isSafe=false', T.trustDirIsSafe(cfg) === false);
  const f = path.join(ROOT, 'x.ps1');
  fs.writeFileSync(f, 'x', 'utf8');
  const v = T.trustVerdict(cfg, f);
  ok('信任判定拒绝（工作区内）', v.ok === false && /之内/.test(v.why), v.why);
}

console.log(`\n全部通过：${passed} 项`);
fs.rmSync(ROOT, { recursive: true, force: true });
fs.rmSync(OUTSIDE, { recursive: true, force: true });
