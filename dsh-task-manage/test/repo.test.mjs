// test/repo.test.mjs —— 临时仓库实测四类：建分支 / 旧分支保留 / 目标不存在报错 / 参数注入不生效
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const R = await import('../lib/repo.js');

let total = 0, pass = 0;
const ok = async (name, fn) => {
  total++;
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.log('FAIL ' + name + ' → ' + e.message); process.exitCode = 1; }
};

// 造一个干净仓库
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-test-'));
const env = {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const sh = (args) => R.git(dir, args);
await sh(['init', '-q', '-b', 'master']);
fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
await sh(['add', '.']);
await sh(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c1']);
const c1 = (await sh(['rev-parse', 'HEAD'])).stdout.trim();
fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
await sh(['add', '.']);
await sh(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c2']);

await ok('checkpoint 建出 task/<name>/r1 分支', async () => {
  const r = await R.checkpoint(dir, { name: '转写P10', round: 1 });
  assert.equal(r.branch, 'task/转写P10/r1');
  assert.ok((await R.list(dir)).includes('task/转写P10/r1'));
});

await ok('checkpoint 到已存在分支要报错（不覆盖）', async () => {
  await assert.rejects(() => R.checkpoint(dir, { name: '转写P10', round: 1 }), /已存在/);
});

await ok('rewind 建新分支并切过去，旧分支保留', async () => {
  const r = await R.rewind(dir, { name: '转写P10', round: 2, commit: c1 });
  assert.equal(r.branch, 'task/转写P10/r2');
  assert.equal(await R.current(dir), 'task/转写P10/r2');
  const branches = await R.list(dir);
  assert.ok(branches.includes('master'), 'master 应保留: ' + branches.join(','));
  assert.ok(branches.includes('task/转写P10/r1'), 'r1 应保留: ' + branches.join(','));
  assert.equal((await sh(['rev-parse', 'HEAD'])).stdout.trim(), c1, 'HEAD 应指向 c1');
});

await ok('rewind 目标提交不存在 → 明确报错，且不切分支', async () => {
  const before = await R.current(dir);
  await assert.rejects(() => R.rewind(dir, { name: 'x', round: 3, commit: 'deadbeefdeadbeef' }), /目标提交不存在/);
  assert.equal(await R.current(dir), before);
});

await ok('参数注入不生效：名字里的 ; && 只是分支名的一部分', async () => {
  const nasty = 'a;touch-pwned&&b';
  const r = await R.checkpoint(dir, { name: nasty, round: 1 });
  assert.ok(r.branch.startsWith('task/a'), '实际: ' + r.branch);
  assert.equal(fs.existsSync(path.join(dir, 'pwned')), false, '不该生成 pwned 文件');
});

await ok('log 能打出提交标题', async () => {
  const items = await R.log(dir, 5);
  assert.ok(items.length >= 1);
  assert.ok(items.some((x) => x.subject === 'c1'), JSON.stringify(items.map((x) => x.subject)));
});

console.log('');
console.log('REPO: ' + dir);
console.log('BRANCHES: ' + (await R.list(dir)).join(' | '));
console.log('RESULT: ' + pass + '/' + total + ' passed');
process.exit(process.exitCode || 0);
