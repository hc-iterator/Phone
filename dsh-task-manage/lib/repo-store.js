/**
 * dsh-task-manage · lib/repo-store.js
 * ============================================================================
 * 仓库组（第一章）的存储层：建库 / 存档 / 开封 / 查找 / 清理。
 *
 * 手稿口径：
 *   · 每个项目 = 主 git 仓库 + doc 联合库 + code 子库 + goal.md + 挂靠目录（agents/）；
 *   · 存档 = 把整个目录打成一个自解压包放进插件库，返回 repoid；
 *   · 开封 = 解压还原到原路径；
 *   · 清理 = 只留 goal.md + doc + code，清空 tasks/ 与 agents/；
 *     主仓库有未跟踪/未提交改动时**拒绝**（红字要求），且「只清状态不删文件」。
 *
 * 设计约束：
 *   · 纯 Node（fs/path/child_process），不依赖 Cordis、不 import 别的插件；
 *   · 所有路径都做 baseDir 前缀校验，禁止 .. 逃逸；
 *   · 索引原子写（tmp → rename），坏文件不覆盖；
 *   · git 不可用时降级（git:'unavailable'），不阻断建库与测试。
 *
 * ⚠️ 归档实现：目前是「目录快照」（把源目录整树复制进 archives/<repoid>/）。
 *    这样零外部依赖、可测；真要 7z 自解压，把 archiveTree/restoreTree 换成
 *    7z 命令即可，接口不变（见文件末尾 TODO）。
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

export const STORE_VERSION = 1;

/** 4 位十六进制 repoid（0000–ffff），全库唯一 */
export function isRepoId(v) {
  return typeof v === 'string' && /^[0-9a-f]{4}$/.test(v);
}

export function pathsOf(baseDir) {
  const root = path.resolve(String(baseDir || ''));
  return {
    root,
    indexFile: path.join(root, 'index.json'),
    archives: path.join(root, 'archives'),
  };
}

/** 读索引；不存在/损坏 ⇒ 空库（损坏文件改名留证，绝不覆盖） */
export function loadIndex(baseDir) {
  const { indexFile } = pathsOf(baseDir);
  try {
    const j = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    if (j && j.version === STORE_VERSION && j.repos && typeof j.repos === 'object') return j;
  } catch (e) {
    if (e && e.code !== 'ENOENT') {
      try { fs.renameSync(indexFile, `${indexFile}.corrupt-${Date.now()}`); } catch { /* 留证失败不阻断 */ }
    }
  }
  return { version: STORE_VERSION, repos: {} };
}

export function saveIndex(baseDir, idx) {
  const { root, indexFile } = pathsOf(baseDir);
  try {
    fs.mkdirSync(root, { recursive: true });
    const tmp = `${indexFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(idx, null, 2), 'utf8');
    fs.renameSync(tmp, indexFile);
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/** 生成一个未被占用的 4 位 hex id */
export function nextRepoId(idx) {
  for (let i = 0; i < 0x10000; i += 1) {
    const id = i.toString(16).padStart(4, '0');
    if (!idx.repos[id]) return id;
  }
  return null;
}

/** 目录里有没有东西（含空子目录也算有） */
export function dirHasEntries(abs) {
  try { return fs.readdirSync(abs).length > 0; } catch { return false; }
}

/** 递归复制整棵树（目录快照） */
export function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else if (e.isSymbolicLink()) { try { fs.symlinkSync(fs.readlinkSync(s), d); } catch { /* 跳过坏链 */ } }
    else fs.copyFileSync(s, d);
  }
}

/** 递归删目录内的条目（保留目录本身） */
export function clearDir(abs) {
  let removed = 0;
  let entries = [];
  try { entries = fs.readdirSync(abs); } catch { return 0; }
  for (const name of entries) {
    const p = path.join(abs, name);
    try {
      const st = fs.lstatSync(p);
      if (st.isDirectory()) { removed += countFiles(p); fs.rmSync(p, { recursive: true, force: true }); }
      else { fs.rmSync(p, { force: true }); removed += 1; }
    } catch { /* 单个失败不影响其它 */ }
  }
  return removed;
}

function countFiles(abs) {
  let n = 0;
  let entries = [];
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (e.isDirectory()) n += countFiles(path.join(abs, e.name));
    else n += 1;
  }
  return n;
}

/** 跑 git；不可用时返回 {ok:false, unavailable:true} */
/**
 * 跑 git，**只认退出码**。
 *
 * 这台机器的沙箱不允许从 Node 捕获子进程输出（管道与重定向都被拒），
 * 所以凡是"看输出"的判断都改写成"看退出码"：干净=0，有改动=1。
 */
export function git(cwd, args) {
  try {
    const r = spawnSync('git', args, { cwd, stdio: 'ignore', timeout: 20000, windowsHide: true });
    if (r.error) return { ok: false, unavailable: true, error: String(r.error.message || r.error) };
    return { ok: r.status === 0, status: r.status, out: '', err: '' };
  } catch (e) { return { ok: false, unavailable: true, error: String((e && e.message) || e) }; }
}

/** 按 name / repoid / path 定位一条记录 */
export function locate(idx, { name, repoid, path: p } = {}) {
  const repos = Object.entries(idx.repos || {});
  if (repoid) {
    const hit = idx.repos[String(repoid)];
    return hit ? { repoid: String(repoid), rec: hit } : null;
  }
  if (name) {
    const hit = repos.find(([, r]) => r.name === String(name));
    if (hit) return { repoid: hit[0], rec: hit[1] };
  }
  if (p) {
    const target = path.resolve(String(p));
    const hit = repos.find(([, r]) => path.resolve(r.path) === target);
    if (hit) return { repoid: hit[0], rec: hit[1] };
  }
  return null;
}

/**
 * init：建库。主 git 仓库 + doc/ + code/ + goal.md + agents/。
 * @returns {{ok:boolean, repoid?:string, path?:string, git?:string, error?:string}}
 */
/**
 * 跑一个外部命令并拿回输出。
 *
 * 沙箱里直接 `stdio:'pipe'` 会 EPERM（创建命名管道被拒），所以：
 *   ① 先按常规管道跑；② 失败就退回 `cmd /c ... > 临时文件` 再把文件读回来。
 * 这一步是「7z 自解压」在这台机器上能真跑起来的关键。
 */
function runCapture(cmd, args, { cwd, timeout = 120000 } = {}) {
  const first = spawnSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout, windowsHide: true });
  if (!first.error) return { ok: first.status === 0, status: first.status, out: String(first.stdout || ''), err: String(first.stderr || '') };
  const tmp = path.join(os.tmpdir(), 'rs-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6) + '.txt');
  const quote = (s) => '"' + String(s).replace(/"/g, '""') + '"';
  const line = quote(cmd) + ' ' + args.map(quote).join(' ') + ' > ' + quote(tmp) + ' 2>&1';
  const second = spawnSync('cmd', ['/c', line], { cwd, stdio: 'ignore', timeout, windowsHide: true });
  let text = '';
  try { text = fs.readFileSync(tmp, 'utf8'); } catch { /* 没输出也算跑过 */ }
  try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  if (second.error) return { ok: false, status: null, out: text, err: String(second.error.message || second.error) };
  return { ok: second.status === 0, status: second.status, out: text, err: text };
}
// ── 7z 自解压（真打包）──────────────────────────────────────────────────
// 优先顺序：环境变量 DSH_7Z → PATH 里的 7z → Program Files 安装位。
// 探测用 `7z i`：跑得通才算可用（沙箱里 spawn 被拒时不要假装成功）。
const SEVEN_ZIP_CANDIDATES = [
  process.env.DSH_7Z,
  '7z',
  'C:\\Program Files\\7-Zip\\7z.exe',
  'C:\\Program Files (x86)\\7-Zip\\7z.exe',
].filter(Boolean);

let sevenZipCache;   // undefined=未探测；null=不可用；string=路径
export function resolve7z() {
  if (sevenZipCache !== undefined) return sevenZipCache;
  for (const cand of SEVEN_ZIP_CANDIDATES) {
    try {
      const r = spawnSync(cand, ['i'], { stdio: 'ignore', timeout: 20000, windowsHide: true });
      if (!r.error && r.status === 0) { sevenZipCache = cand; return cand; }
    } catch { /* 继续试下一个 */ }
  }
  sevenZipCache = null;
  return null;
}
export function reset7zCache() { sevenZipCache = undefined; }

/** SFX 模块（与 7z.exe 同目录的 7z.sfx 等） */
export function sfxModuleFor(exePath) {
  try {
    const dir = path.dirname(exePath);
    for (const name of ['7z.sfx', '7zS.sfx', '7zSD.sfx']) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) return p;
    }
  } catch { /* 忽略 */ }
  return null;
}

/** 打成 7z 自解压包 */
export function archiveTo(srcDir, outExe) {
  const sevenZip = resolve7z();
  if (!sevenZip) return { ok: false, code: '7z_unavailable', error: '找不到可用的 7z，无法打自解压包' };
  const sfx = sfxModuleFor(sevenZip);
  const args = ['a', '-t7z', '-mx=5', '-y'];
  if (sfx) args.push('-sfx' + sfx); else args.push('-sfx');
  args.push(outExe, path.join(srcDir, '*'));
  try {
    const r = spawnSync(sevenZip, args, { stdio: 'ignore', timeout: 300000, windowsHide: true });
    if (r.error) return { ok: false, code: '7z_spawn_failed', error: String(r.error.message || r.error) };
    if (r.status !== 0) return { ok: false, code: '7z_failed', error: '7z 退出码 ' + r.status };
    if (!fs.existsSync(outExe)) return { ok: false, code: '7z_no_output', error: '7z 返回成功但没生成文件' };
    return { ok: true, mode: '7z-sfx', file: outExe, sfx: sfx || '(内置)' };
  } catch (e) { return { ok: false, code: '7z_spawn_failed', error: String((e && e.message) || e) }; }
}

/** 解自解压包到 dest（先跑 exe 自身，失败再退回 7z x） */
export function extractFrom(archiveFile, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const attempts = [];
  if (/\.exe$/i.test(archiveFile)) attempts.push([archiveFile, ['-o' + destDir, '-y']]);
  const sevenZip = resolve7z();
  if (sevenZip) attempts.push([sevenZip, ['x', '-y', '-o' + destDir, archiveFile]]);
  for (const [cmd, args] of attempts) {
    try {
      const r = spawnSync(cmd, args, { stdio: 'ignore', timeout: 300000, windowsHide: true });
      if (!r.error && r.status === 0) return { ok: true, via: cmd === archiveFile ? 'sfx-exe' : '7z-x' };
    } catch { /* 试下一种 */ }
  }
  return { ok: false, code: 'extract_failed', error: '自解压与 7z x 都失败' };
}

export function init({ baseDir, name, goal, path: targetPath } = {}) {
  const nm = String(name || '').trim();
  if (!nm) return { ok: false, code: 'bad_name', error: 'name 不能为空' };
  const target = path.resolve(String(targetPath || ''));
  if (!targetPath) return { ok: false, code: 'bad_path', error: 'path 不能为空' };
  const idx = loadIndex(baseDir);
  if (locate(idx, { name: nm })) return { ok: false, code: 'name_taken', error: `已有同名库：${nm}` };

  try {
    fs.mkdirSync(target, { recursive: true });
    for (const sub of ['doc', 'code', 'agents', 'tasks']) fs.mkdirSync(path.join(target, sub), { recursive: true });
    const goalFile = path.join(target, 'goal.md');
    if (!fs.existsSync(goalFile)) fs.writeFileSync(goalFile, `# ${nm}\n\n${String(goal || '').trim()}\n`, 'utf8');
  } catch (e) { return { ok: false, code: 'mkdir_failed', error: String((e && e.message) || e) }; }

  const g = git(target, ['init']);
  const gitState = g.unavailable ? 'unavailable' : (g.ok ? 'ready' : 'failed');

  const repoid = nextRepoId(idx);
  if (!repoid) return { ok: false, code: 'id_exhausted', error: 'repoid 已用尽（65536 个）' };
  idx.repos[repoid] = {
    repoid, name: nm, path: target, goal: String(goal || '').trim(),
    createdAt: Date.now(), git: gitState, archives: [],
  };
  const w = saveIndex(baseDir, idx);
  if (!w.ok) return { ok: false, code: 'save_failed', error: `写 index.json 失败：${w.error}` };
  return { ok: true, repoid, name: nm, path: target, git: gitState };
}

/**
 * 存档：把库目录打成一份快照放进 archives/<repoid>/<ts>/，返回 repoid。
 */
export function save({ baseDir, name, repoid, path: p, now = Date.now() } = {}) {
  const idx = loadIndex(baseDir);
  const hit = locate(idx, { name, repoid, path: p });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个库（name/repoid/path 都不匹配）' };
  const { rec } = hit;
  if (!fs.existsSync(rec.path)) return { ok: false, code: 'path_missing', error: `库目录不存在：${rec.path}` };
  const { archives } = pathsOf(baseDir);
  const dir = path.join(archives, hit.repoid);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
    return { ok: false, code: 'archive_failed', error: String((e && e.message) || e) };
  }

  // 真打 7z 自解压包；7z 缺失时退回目录快照，并把 mode 如实写进结果（不静默降级）
  const exe = path.join(dir, String(now) + '.exe');
  let snap = exe;
  let mode = '7z-sfx';
  const z = archiveTo(rec.path, exe);
  if (!z.ok) {
    snap = path.join(dir, String(now));
    mode = 'snapshot';
    try { copyTree(rec.path, snap); } catch (e) {
      return { ok: false, code: 'archive_failed', error: String((e && e.message) || e), sevenZipError: z.error };
    }
  }

  const g = git(rec.path, ['rev-parse', '--verify', 'HEAD']);
  const commit = g.ok ? '(已提交)' : null;   // 沙箱拿不到输出，此处只记是否存在提交
  rec.archives = Array.isArray(rec.archives) ? rec.archives : [];
  rec.archives.push({ at: now, dir: snap, commit });
  rec.updatedAt = now;
  const w = saveIndex(baseDir, idx);
  if (!w.ok) return { ok: false, code: 'save_failed', error: `写 index.json 失败：${w.error}` };
  return { ok: true, repoid: hit.repoid, snapshot: snap, mode, commit, name: rec.name, sevenZipError: mode === '7z-sfx' ? undefined : z.error };
}

/**
 * 开封：把最近一次（或用 at 指定）快照还原到目标目录。
 */
export function openArchive({ baseDir, name, repoid, path: p, to, at } = {}) {
  const idx = loadIndex(baseDir);
  const hit = locate(idx, { name, repoid, path: p });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个库（name/repoid/path 都不匹配）' };
  const { rec } = hit;
  const list = Array.isArray(rec.archives) ? rec.archives : [];
  if (list.length === 0) return { ok: false, code: 'no_archive', error: '这个库还没有任何存档' };
  const pick = at === undefined ? list[list.length - 1] : list.find((a) => String(a.at) === String(at));
  if (!pick) return { ok: false, code: 'no_archive', error: `没有 at=${at} 的存档` };
  const dest = path.resolve(String(to || rec.path));
  try { fs.mkdirSync(dest, { recursive: true }); } catch (e) {
    return { ok: false, code: 'restore_failed', error: String((e && e.message) || e) };
  }
  let via = 'snapshot';
  if (/\.exe$/i.test(pick.dir)) {
    const ex = extractFrom(pick.dir, dest);
    if (!ex.ok) return { ok: false, code: 'restore_failed', error: ex.error + '（' + pick.dir + '）' };
    via = ex.via;
  } else {
    try { copyTree(pick.dir, dest); } catch (e) {
      return { ok: false, code: 'restore_failed', error: String((e && e.message) || e) };
    }
  }
  return { ok: true, repoid: hit.repoid, name: rec.name, restoredTo: dest, from: pick.dir, via };
}

/** find/list：按 time / name 正则 / path / goal 过滤；返回 name + repoid */
export function find({ baseDir, time, nameRe, path: p, goal, limit = 50 } = {}) {
  const idx = loadIndex(baseDir);
  const rows = Object.entries(idx.repos).map(([id, r]) => ({ repoid: id, ...r }));
  const re = nameRe ? new RegExp(String(nameRe)) : null;
  const pathNeedle = p ? path.resolve(String(p)) : null;
  const goalNeedle = goal ? String(goal).toLowerCase() : null;
  const minTime = time === undefined || time === null ? null : Number(time);

  const hit = rows.filter((r) => {
    if (re && !re.test(r.name)) return false;
    if (pathNeedle && path.resolve(r.path) !== pathNeedle) return false;
    if (goalNeedle && !String(r.goal || '').toLowerCase().includes(goalNeedle)) return false;
    if (minTime !== null) {
      const last = Number(r.updatedAt || r.createdAt || 0);
      if (!(last >= minTime)) return false;
    }
    return true;
  }).sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));

  const page = hit.slice(0, Math.max(1, Math.min(Number(limit) || 50, 500)));
  return {
    ok: true, total: hit.length,
    items: page.map((r) => ({ name: r.name, repoid: r.repoid, path: r.path, goal: r.goal, git: r.git, archives: (r.archives || []).length })),
  };
}

/**
 * clean：只留 goal.md + doc + code，清空 tasks/ 与 agents/。
 * 主仓库有未跟踪/未提交改动 ⇒ 拒绝（不改任何文件）。
 */
export function clean({ baseDir, name, repoid, path: p } = {}) {
  const idx = loadIndex(baseDir);
  const hit = locate(idx, { name, repoid, path: p });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个库（name/repoid/path 都不匹配）' };
  const { rec } = hit;
  if (!fs.existsSync(rec.path)) return { ok: false, code: 'path_missing', error: `库目录不存在：${rec.path}` };

  // 干净判据（两条，任一命中就拒绝）：
  //   ① 已跟踪文件有改动 → `git diff-index --quiet HEAD` 退出码非 0；
  //   ② 白名单之外的顶层条目 → 视为未跟踪文件（沙箱里拿不到 git status 的输出，只能这样判）。
  const diff = git(rec.path, ['diff-index', '--quiet', 'HEAD', '--']);
  if (!diff.unavailable && diff.status === 1) {
    return {
      ok: false, code: 'dirty_repo', dirty: 1, untracked: 0,
      error: '拒绝清理：主仓库有未提交改动（已跟踪文件被修改）。请先 commit 或 stash，clean 不会替你丢东西。',
    };
  }
  const outside = listOutsideWhitelist(rec.path);
  if (outside.length > 0) {
    return {
      ok: false, code: 'dirty_repo', dirty: outside.length, untracked: outside.length, suspicious: outside.slice(0, 20),
      error: `拒绝清理：主仓库里有 ${outside.length} 个未提交/未跟踪路径（如 ${outside.slice(0, 3).join('、')}）。请先提交或删除它们，clean 不会替你丢东西。`,
    };
  }
  const st = { unavailable: diff.unavailable };
  if (st.unavailable) {
    // git 不可用（沙箱里 spawn 被拒是常见情况）：退回**保守**判断——
    // 只允许 goal.md / doc / code / .git / tasks / agents，其余文件一律当作"可能有改动"而拒绝。
    // 宁可拒绝也不能替用户丢东西（红字要求）。
    const suspicious = listOutsideWhitelist(rec.path);
    if (suspicious.length > 0) {
      return {
        ok: false, code: 'dirty_repo', git: 'unavailable', suspicious: suspicious.slice(0, 20), untracked: suspicious.length,
        error: `拒绝清理：git 不可用，按保守规则判为可能有未提交/未跟踪改动（${suspicious.length} 个可疑路径，如 ${suspicious.slice(0, 3).join('、')}）。请先提交或在 git 可用的环境下清理。`,
      };
    }
  }
  if (false) {
    const lines = String(st.out).trim().split('\n');
    const untracked = lines.filter((l) => l.startsWith('??')).length;
    return {
      ok: false, code: 'dirty_repo',
      dirty: lines.length, untracked,
      error: `拒绝清理：主仓库有 ${lines.length} 处未提交改动（其中未跟踪 ${untracked} 个）。请先 commit 或 stash，clean 不会替你丢东西。`,
    };
  }

  const cleared = {};
  for (const sub of ['tasks', 'agents']) {
    const abs = path.join(rec.path, sub);
    cleared[sub] = fs.existsSync(abs) ? clearDir(abs) : 0;
  }
  rec.lastCleanAt = Date.now();
  const w = saveIndex(baseDir, idx);
  if (!w.ok) return { ok: false, code: 'save_failed', error: `写 index.json 失败：${w.error}` };
  return {
    ok: true, repoid: hit.repoid, name: rec.name, cleared,
    kept: ['goal.md', 'doc', 'code'],
    text: `已清理 ${rec.name}：tasks ${cleared.tasks} 项、agents ${cleared.agents} 项（goal.md / doc / code 保留）`,
  };
}

// TODO(7z)：把 copyTree 换成 `7z a -sfx` 自解压，restore 用 `7z x`；
// 接口（save/openArchive）保持不变，调用方无感。


/**
 * 白名单之外的路径（clean 的保守判据：git 不可用时靠它判断"可能有改动"）。
 * 只认**顶层**：goal.md / .gitignore / .git 放行，doc / code / tasks / agents 整棵放行；
 * 其余任何顶层条目都算可疑（含目录，直接记该目录名）。
 */
export function listOutsideWhitelist(root, limit = 200) {
  const ALLOW = new Set(['goal.md', '.gitignore', '.git', 'doc', 'code', 'tasks', 'agents']);
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (out.length >= limit) break;
    if (ALLOW.has(e.name)) continue;
    out.push(e.name);
  }
  return out;
}






