// repo.test.mjs —— lib/repo.js 的纯函数自测（不碰 git、不碰磁盘）
import assert from 'node:assert/strict';
import {
  slugForBranch, branchNameFor, repoStatus, attachRepo, setBranch,
  recordCommit, addCheckpoint, checkpointFor, hasRepo,
} from './lib/repo.js';

let pass = 0;
let total = 0;
const ok = (name, fn) => {
  total++;
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.log('FAIL ' + name + ' → ' + e.message); process.exitCode = 1; }
};

ok('slug 折掉空格与非法字符', () => {
  assert.equal(slugForBranch('转写 P01-P20'), '转写-P01-P20');
  assert.equal(slugForBranch('a b:c'), 'a-b-c');
});

ok('约定分支名带轮次', () => {
  assert.equal(branchNameFor({ name: '转写P01-P20' }, 3), 'task/转写P01-P20/r3');
  assert.equal(branchNameFor({ name: '转写P01-P20' }), 'task/转写P01-P20/r1');
});

ok('repo 为 null 时 status 安全且 hasRepo=false', () => {
  const t = { name: 'x', repo: null };
  assert.equal(hasRepo(t), false);
  assert.deepEqual(repoStatus(t), { configured: false, branch: null, commit: null, checkpoints: 0, latest: null });
});

ok('attachRepo 建出 repo，branch 合法', () => {
  const t = attachRepo({ name: '转写', round: 2 }, { commit: null });
  assert.equal(t.repo.branch, 'task/转写/r2');
  assert.deepEqual(t.repo.checkpoints, []);
});

ok('addCheckpoint 同轮覆盖、跨轮升序、并同步 commit', () => {
  let t = attachRepo({ name: 'k', round: 1 }, {});
  t = addCheckpoint(t, { round: 2, commit: 'a1b2c3d', at: 1, by: 's1' });
  t = addCheckpoint(t, { round: 1, commit: '9f8e7d6', at: 2, by: 's1' });
  t = addCheckpoint(t, { round: 2, commit: 'beef123', at: 3, by: 's2' }); // 覆盖 round2
  assert.equal(t.repo.checkpoints.length, 2);
  assert.deepEqual(t.repo.checkpoints.map((c) => c.round), [1, 2]);
  assert.equal(checkpointFor(t, 2).commit, 'beef123');
  assert.equal(t.repo.commit, 'beef123');
});

ok('非法 branch / commit 会报错，不静默接受', () => {
  const t = attachRepo({ name: 'k' }, {});
  assert.throws(() => setBranch(t, 'a b'), /非法字符/);
  assert.throws(() => recordCommit(t, { commit: 'zzz' }), /十六进制/);
});

ok('没有 repo 的卡上写操作必须报错', () => {
  assert.throws(() => recordCommit({ name: 'x', repo: null }, { commit: 'a1b2c3d' }), /没有 repo/);
});

console.log('');
console.log('RESULT: ' + pass + '/' + total + ' passed');
process.exit(process.exitCode || 0);
