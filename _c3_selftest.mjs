/**
 * 构建锁C · 第 4 步自测（ToolGuard：路径扫描/归一化/前缀判定；不碰硬件、不真构建）
 * 跑法：node _agents\a0path-plugins\_c3_selftest.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'c3-home-'));
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'c3-repo-'));
process.env.DSH_HOME = HOME;

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const mod = await import(pathToFileURL(path.join(HERE, 'dsh-picophone', 'index.js')).href);
const T = mod._test;

let passed = 0;
const ok = (label, cond, extra = '') => { assert.ok(cond, `${label}${extra ? ' :: ' + extra : ''}`); passed += 1; console.log(`  ✓ ${label}`); };

const BUILD = path.join(REPO, 'build');
const PIN_SRC = path.join(REPO, 'src', 'a.c');
const PIN_HDR = path.join(REPO, 'libs', 'x.h');
const session = { id: 'session-c3' };
const baseState = () => ({
  repo: REPO, buildDir: BUILD, phase: 'ninja', sessionId: 'session-c3', pid: 1, startedAt: 1,
  pinned: [PIN_SRC, PIN_HDR],
});
const exec = (args) => ({ arguments: args, agent: { session: { header: { cwd: REPO } } } });

console.log('[1] 路径归一化（小写 / 反斜杠 / 合并 // / 去尾 /）');
{
  ok('转小写与反斜杠', T.guardNormalizePath('C:\\Foo\\Bar\\') === 'c:/foo/bar', T.guardNormalizePath('C:\\Foo\\Bar\\'));
  ok('合并多条斜杠', T.guardNormalizePath('C://Foo///Bar//') === 'c:/foo/bar');
  ok('相对路径按 cwd 解析', T.resolveGuardPath('src\\a.c', REPO) === T.guardNormalizePath(path.join(REPO, 'src', 'a.c')));
  ok('resolve 掉 ..', T.resolveGuardPath('build/../src/a.c', REPO) === T.guardNormalizePath(path.join(REPO, 'src', 'a.c')));
}

console.log('[2] 工具参数递归扫描');
{
  const s = T.collectStringPaths({ file_path: 'C:\\x\\y.ts', nested: { paths: ['a/b', 3, null], text: 'hello', arr: ['c\\d'] } });
  ok('只收像路径的字符串', s.length === 3 && s.includes('a/b') && s.includes('c\\d'), JSON.stringify(s));
  ok('不像路径的不收', !T.collectStringPaths({ text: 'hello world', n: 1 }).length);
}

console.log('[3] 命中判定：p === locked || p.startsWith(locked + "/")');
{
  T.writeBuildState(baseState());
  const guard = (args) => T.buildWriteGuard({ root: REPO }, exec(args));

  // buildDir 之内
  const r1 = guard({ file_path: path.join(BUILD, 'out.o') });
  ok('buildDir 之下被拒', typeof r1 === 'string' && r1.includes('build') && r1.includes('ninja') && r1.includes('session-c3'), String(r1));
  // 大小写/斜杠/重复斜杠 变体
  const weird = BUILD.toUpperCase().replace(/\\/g, '\\\\') + '\\\\sub\\\\file';
  ok('大小写+双反斜杠变体也拒', typeof guard({ file_path: weird }) === 'string');
  // 等于 buildDir 本身
  ok('等于 buildDir 也拒', typeof guard({ file_path: BUILD + '/' }) === 'string');
  // pinned 源码（相对 cwd）
  const r2 = guard({ file_path: 'src\\a.c' });
  ok('pinned 源码（相对路径）被拒', typeof r2 === 'string' && r2.includes('a.c'), String(r2));
  // 嵌套参数
  ok('嵌套参数里的 pinned 也拒', typeof guard({ outer: { list: ['libs/x.h'] } }) === 'string');
  // .. 归一化后落进 pinned
  ok('.. 绕回 pinned 也被拒', typeof guard({ path: 'build/../src/a.c' }) === 'string');
  // 不重叠
  ok('build2 不是前缀（放行）', guard({ file_path: path.join(REPO, 'build2', 'x.o') }) === undefined);
  ok('未钉住的源码（放行）', guard({ file_path: path.join(REPO, 'src', 'b.c') }) === undefined);
  ok('不像路径的字符串（放行）', guard({ text: 'hello' }) === undefined);
  ok('无参数路径（放行）', guard({}) === undefined);
  // 反例：名字相近但不是前缀
  ok('prefix 不以 / 结尾不误判', guard({ file_path: path.join(BUILD, '..', 'build2', 'x') }) === undefined);

  // configure 阶段锁整个 repo
  T.writeBuildState({ ...baseState(), phase: 'configure', pinned: [] });
  ok('configure 阶段锁整个 repo', typeof guard({ file_path: path.join(REPO, 'CMakeLists.txt') }) === 'string');

  // 清理后放行
  T.removeBuildState(REPO);
  ok('无状态文件时放行', guard({ file_path: path.join(BUILD, 'out.o') }) === undefined);
}

console.log('[4] apply 注册 ctx.tools.guard');
{
  T.writeBuildState(baseState());
  let captured = null;
  const tools = new Map();
  const ctx = {
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {}; },
    tools: {
      register(def) { tools.set(def.name, def); return () => tools.delete(def.name); },
      get(name) { return tools.get(name); },
      guard(fn) { captured = fn; return () => { captured = null; }; },
    },
    inject(names, cb) {
      const fake = { commands: { register() { return () => {}; } } };
      if (Array.isArray(names) && names.includes('systemPrompt')) fake.systemPrompt = { section() { return () => {}; } };
      cb(fake);
    },
    logger: { info() {}, warn() {} },
  };
  await mod.apply(ctx, { root: REPO });
  ok('guard 已注册', typeof captured === 'function');
  const denial = captured({ arguments: { file_path: path.join(BUILD, 'x') }, agent: { session: { header: { cwd: REPO } } } });
  ok('注册后的 guard 能拒写', typeof denial === 'string' && /正在 ninja/.test(denial), String(denial));
}

console.log(`\n全部通过：${passed} 项`);
fs.rmSync(HOME, { recursive: true, force: true });
fs.rmSync(REPO, { recursive: true, force: true });
