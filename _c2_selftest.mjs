/**
 * 构建锁C · 插件侧自测（C-2：构建状态表 + 重叠判定；不碰硬件、不真构建）
 * 跑法：node _agents/a0path-plugins/_c2_selftest.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'c2-home-'));
process.env.DSH_HOME = HOME;

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const mod = await import(pathToFileURL(path.join(HERE, 'dsh-picophone', 'index.js')).href);
const T = mod._test;

let passed = 0;
const ok = (label, cond, extra = '') => { assert.ok(cond, `${label}${extra ? ' :: ' + extra : ''}`); passed += 1; console.log(`  ✓ ${label}`); };

const REPO = path.join(HOME, 'repo');
const entry = (over = {}) => ({
  sessionId: 'session-test', phase: 'ninja', pid: 1, startedAt: 1, pinned: [],
  repo: REPO, buildDir: path.join(REPO, 'build'), ...over,
});

console.log('[1] 路径归一化 / 前缀重叠');
{
  ok('大小写与斜杠归一', T.normalizeBuildPath('C:/Foo\\Bar/') === 'c:/foo/bar');
  ok('相等即重叠', T.pathsOverlap('C:/r/build', 'C:/r/build'));
  ok('嵌套 build 目录重叠', T.pathsOverlap('C:/r/build', 'C:/r/build/sub'));
  ok('反向嵌套也重叠', T.pathsOverlap('C:/r/build/sub', 'C:/r/build'));
  ok('build 与 build2 不重叠（按路径段）', !T.pathsOverlap('C:/r/build', 'C:/r/build2'));
  ok('不同子工程 build 不重叠', !T.pathsOverlap('C:/r/build', 'C:/r/wboard_dvi/build'));
}

console.log('[2] 冲突判定（§4.3）');
{
  // 嵌套 build 目录 → 冲突
  const c1 = T.findBuildConflict([entry({ buildDir: path.join(REPO, 'build') })], entry({ buildDir: path.join(REPO, 'build', 'nested') }));
  ok('嵌套 build 目录冲突', c1.conflict === true, JSON.stringify(c1.reason));

  // 同一 build 目录 → 冲突（独占）
  const c2 = T.findBuildConflict([entry({ buildDir: path.join(REPO, 'build') })], entry({ sessionId: 'other' }));
  ok('同一 build 目录冲突', c2.conflict === true && c2.owner.sessionId === 'session-test');

  // 源码共享、build 目录不同 → 不冲突
  const c3 = T.findBuildConflict([entry({ buildDir: path.join(REPO, 'build') })], entry({ sessionId: 'other', buildDir: path.join(REPO, 'wboard_dvi', 'build') }));
  ok('源码共享 + build 目录不同 → 不冲突', c3.conflict === false, JSON.stringify(c3));

  // configure 独占整个项目文件夹 → 冲突
  const c4 = T.findBuildConflict([entry({ phase: 'configure', buildDir: path.join(REPO, 'build') })], entry({ sessionId: 'other', buildDir: path.join(REPO, 'wboard_dvi', 'build') }));
  ok('configure 期间同 repo 的另一构建冲突', c4.conflict === true && /configure/.test(c4.reason));

  // 两个都 ninja 且源码相同但 build 不同：不冲突
  const c5 = T.findBuildConflict([entry({ phase: 'ninja', buildDir: path.join(REPO, 'a') })], entry({ phase: 'ninja', sessionId: 'x', buildDir: path.join(REPO, 'b') }));
  ok('同源码双 ninja 不冲突', c5.conflict === false);

  // 自己这条不跟自己冲突
  const self = entry();
  const c6 = T.findBuildConflict([{ ...self, file: 'x.json' }], { ...self, file: 'x.json' });
  ok('自己不算冲突', c6.conflict === false);
}

console.log('[3] 状态文件：原子写、读回、按 repo 键、删除');
{
  const f = T.writeBuildState(entry({ phase: 'configure' }));
  ok('文件按 repo 键命名', path.basename(f) === `${T.buildRepoKey(REPO)}.json`, f);
  ok('键算法 = sha256(小写 / 路径) 前 16', T.buildRepoKey(REPO) === createHash('sha256').update(T.normalizeBuildPath(REPO), 'utf8').digest('hex').slice(0, 16));
  const states = T.listBuildStates();
  ok('读回 1 条', states.length === 1 && states[0].phase === 'configure' && states[0].repo === REPO);
  T.writeBuildState(entry({ phase: 'ninja' }));
  const states2 = T.listBuildStates();
  ok('覆盖写后 phase=ninja 且仍 1 条', states2.length === 1 && states2[0].phase === 'ninja');
  ok('删除成功', T.removeBuildState(REPO) === true && T.listBuildStates().length === 0);
  ok('删除不存在返回 false', T.removeBuildState(REPO) === false);

  // 坏文件跳过
  fs.mkdirSync(T.buildStateDir(), { recursive: true });
  fs.writeFileSync(path.join(T.buildStateDir(), 'bad.json'), '{not json', 'utf8');
  ok('坏文件被跳过不崩', Array.isArray(T.listBuildStates()));
}

console.log(`\n全部通过：${passed} 项`);
fs.rmSync(HOME, { recursive: true, force: true });
