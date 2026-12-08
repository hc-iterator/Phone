/** lib/repo-store.js 自测：init / save / open / find / clean */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as R from '../lib/repo-store.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-store-'));
const BASE = path.join(ROOT, 'store');
const PROJ = path.join(ROOT, 'proj-a');

/** 建完库先把夹具提交一次，得到"干净基线"；git 不可用则什么都不做（clean 走保守判据）。 */
function baselineClean(dir) {
  const g = R.git(dir, ['add', '-A']);
  if (!g.ok) return false;
  const c = R.git(dir, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'baseline']);
  return c.ok === true;
}

// ① init 建结构
const r1 = R.init({ baseDir: BASE, name: 'proj-a', goal: '做一个转写工具', path: PROJ });
check('① init 成功', r1.ok === true, JSON.stringify(r1));
check('① repoid 是 4 位十六进制', R.isRepoId(r1.repoid), r1.repoid);
check('① 目录结构齐全（doc/code/agents/tasks/goal.md）',
  ['doc', 'code', 'agents', 'tasks'].every((s) => fs.existsSync(path.join(PROJ, s))) && fs.existsSync(path.join(PROJ, 'goal.md')));
baselineClean(PROJ);
check('① goal.md 写进了目标', fs.readFileSync(path.join(PROJ, 'goal.md'), 'utf8').includes('做一个转写工具'));

// ② 重名拒
const r2 = R.init({ baseDir: BASE, name: 'proj-a', goal: 'x', path: path.join(ROOT, 'proj-b') });
check('② 重名被拒', r2.ok === false && r2.code === 'name_taken', JSON.stringify(r2));

// ③ 第二个库 id 不同
const r3 = R.init({ baseDir: BASE, name: 'proj-b', goal: '第二个项目', path: path.join(ROOT, 'proj-b') });
check('③ 第二个库 id 不同', r3.ok === true && r3.repoid !== r1.repoid, `${r1.repoid} / ${r3.repoid}`);

// ④ save 存档
fs.writeFileSync(path.join(PROJ, 'doc', 'a.md'), 'hello', 'utf8');
const s1 = R.save({ baseDir: BASE, name: 'proj-a', now: 1000 });
check('④ save 成功并返回同一 repoid', s1.ok === true && s1.repoid === r1.repoid, JSON.stringify(s1));
if (s1.mode === '7z-sfx') {
  const head = fs.readFileSync(s1.snapshot).subarray(0, 2).toString('latin1');
  check('④ 真打了 7z 自解压包（PE 头 MZ）', head === 'MZ', head);
  check('④ mode 标记为 7z-sfx', s1.mode === '7z-sfx' && /\.exe$/.test(s1.snapshot), s1.mode + ' ' + s1.snapshot);
} else {
  console.log('  SKIP 7z 不可用（' + (s1.sevenZipError || 'unknown') + '）⇒ 本条按快照模式验证');
  check('④ 快照目录里有文件', fs.existsSync(path.join(s1.snapshot, 'doc', 'a.md')));
  check('④ 降级时如实标 mode=snapshot', s1.mode === 'snapshot');
}

// ⑤ find：按 name 正则 / goal / path
const f1 = R.find({ baseDir: BASE, nameRe: '^proj-a$' });
check('⑤ name 正则命中 1 条', f1.ok === true && f1.total === 1 && f1.items[0].name === 'proj-a', JSON.stringify(f1.total));
const f2 = R.find({ baseDir: BASE, goal: '第二个' });
check('⑤ goal 关键词命中 proj-b', f2.total === 1 && f2.items[0].name === 'proj-b', JSON.stringify(f2.items));
const f3 = R.find({ baseDir: BASE, path: PROJ });
check('⑤ path 精确命中', f3.total === 1 && f3.items[0].repoid === r1.repoid);
const f4 = R.find({ baseDir: BASE, time: Date.now() + 1000 });
check('⑤ time 过滤（未来时间）⇒ 0 条', f4.total === 0);

// ⑥ open 还原：删掉文件后从存档恢复
fs.rmSync(path.join(PROJ, 'doc', 'a.md'), { force: true });
const o1 = R.openArchive({ baseDir: BASE, repoid: r1.repoid });
check('⑥ 开封成功', o1.ok === true && o1.repoid === r1.repoid, JSON.stringify(o1));
check('⑥ 文件被还原回来', fs.readFileSync(path.join(PROJ, 'doc', 'a.md'), 'utf8') === 'hello');
check('⑥ 记录了还原方式（sfx-exe/7z-x/snapshot）', ['sfx-exe', '7z-x', 'snapshot'].includes(o1.via), String(o1.via));

// ⑦ clean 拒绝（有未跟踪文件）
fs.writeFileSync(path.join(PROJ, 'untracked.txt'), 'x', 'utf8');
const c1 = R.clean({ baseDir: BASE, name: 'proj-a' });
check('⑦ 脏仓库被拒', c1.ok === false && c1.code === 'dirty_repo', JSON.stringify(c1));
check('⑦ 拒绝文案说明原因', String(c1.error).includes('拒绝清理') && String(c1.error).includes('未提交'), c1.error);
check('⑦ 拒绝时没有删任何东西', fs.existsSync(path.join(PROJ, 'untracked.txt')));

// ⑧ clean 成功（非 git 或干净）后只清 tasks/ 与 agents/
fs.rmSync(path.join(PROJ, 'untracked.txt'), { force: true });
fs.writeFileSync(path.join(PROJ, 'tasks', 't1.txt'), 'a', 'utf8');
fs.writeFileSync(path.join(PROJ, 'agents', 'w1.txt'), 'b', 'utf8');
fs.writeFileSync(path.join(PROJ, 'code', 'keep.js'), 'c', 'utf8');
const c2 = R.clean({ baseDir: BASE, repoid: r1.repoid });
check('⑧ clean 成功', c2.ok === true, JSON.stringify(c2));
check('⑧ tasks/agents 被清空', fs.readdirSync(path.join(PROJ, 'tasks')).length === 0 && fs.readdirSync(path.join(PROJ, 'agents')).length === 0);
check('⑧ goal.md/doc/code 保留', fs.existsSync(path.join(PROJ, 'goal.md')) && fs.existsSync(path.join(PROJ, 'doc')) && fs.existsSync(path.join(PROJ, 'code', 'keep.js')));

// ⑨ 找不到时报 not_found
check('⑨ 未知库 clean ⇒ not_found', R.clean({ baseDir: BASE, name: 'nope' }).code === 'not_found');
check('⑨ 未知库 save ⇒ not_found', R.save({ baseDir: BASE, name: 'nope' }).code === 'not_found');

// ⑩ 索引原子写 + 坏文件留证
const idxFile = path.join(BASE, 'index.json');
check('⑩ index.json 已落盘', fs.existsSync(idxFile));
fs.writeFileSync(idxFile, '{坏 JSON', 'utf8');
const idxBad = R.loadIndex(BASE);
check('⑩ 坏索引 ⇒ 空库且不崩', idxBad.version === 1 && Object.keys(idxBad.repos).length === 0);
check('⑩ 坏文件被改名留证', fs.readdirSync(BASE).some((n) => n.startsWith('index.json.corrupt-')));

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
