/**
 * dsh-task-manage · lib/workspace.js
 * ============================================================================
 * 第三章「工作区组」：init / clean / find / delete / push。
 *
 * 手稿 P02 口径：
 *   init★   name → workspaceid　作用：clone 一份 /code（库根下的 code 子库）
 *   clean★  name/id → 用 /code 强制替代库本（覆盖工作区改动）
 *   find★☆  name/id/正则/time
 *   delete★ name/id
 *   push★   name/id → 把该仓库同步回 /code
 *
 * 约束（上一章的经验）：
 *   · git 一律用参数数组 + `stdio:'ignore'`，**只认退出码**（本机沙箱不能捕获子进程输出）；
 *   · 工作区落在 %DSH_HOME%\dsh-task-manage\workspaces\<id>\，名字/路径都禁 `..` 越界；
 *   · id 沿用 4 位十六进制（与卡片、仓库两章同一套规则）。
 */

import * as fs from 'node:fs';
import fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

export const WORKSPACE_ID_RE = /^[0-9a-f]{4}$/;

export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function workspacesRoot(home = dshHome()) {
  return path.join(home, 'dsh-task-manage', 'workspaces');
}

export function registryPath(home = dshHome()) {
  return path.join(home, 'dsh-task-manage', 'workspaces.json');
}

export function loadRegistry(home = dshHome()) {
  try {
    const j = JSON.parse(fs.readFileSync(registryPath(home), 'utf8'));
    if (j && j.version === 1 && j.items && typeof j.items === 'object') return j;
  } catch { /* 不存在或坏文件 ⇒ 空库 */ }
  return { version: 1, items: {} };
}

export function saveRegistry(home, reg) {
  try {
    fs.mkdirSync(path.dirname(registryPath(home)), { recursive: true });
    const tmp = registryPath(home) + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 2), 'utf8');
    fs.renameSync(tmp, registryPath(home));
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/** 跑 git（异步）：参数数组、stdio ignore、只认退出码；最多等 60 秒，不堵主事件循环。 */
export function git(cwd, args) {
  return new Promise((resolve) => {
    let child;
    let settled = false;
    let timer = null;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    try {
      child = spawn('git', args, { cwd, stdio: 'ignore', windowsHide: true });
    } catch (e) {
      settle({ ok: false, unavailable: true, error: String((e && e.message) || e) });
      return;
    }
    child.once('error', (e) => {
      settle({ ok: false, unavailable: true, error: String((e && e.message) || e) });
    });
    child.once('close', (code, signal) => {
      settle({ ok: code === 0, status: code, ...(signal ? { signal } : {}) });
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      settle({ ok: false, status: null, timedOut: true, error: 'git timeout after 60000ms' });
    }, 60000);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/** 递归复制（异步，逐项 await，别把大树复制堵在主事件循环上） */
export async function mirrorTree(src, dst) {
  await fsp.mkdir(dst, { recursive: true });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) await mirrorTree(s, d);
    else if (e.isFile()) await fsp.copyFile(s, d);
  }
}

export async function emptyDir(abs) {
  let entries = [];
  try { entries = await fsp.readdir(abs); } catch { return; }
  for (const n of entries) await fsp.rm(path.join(abs, n), { recursive: true, force: true });
}

export async function countFiles(abs) {
  let n = 0;
  let entries = [];
  try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) n += e.isDirectory() ? await countFiles(path.join(abs, e.name)) : 1;
  return n;
}

/** workspaceid 分配：4 位 hex，跳过已占用 */
export function nextId(items) {
  for (let i = 0; i < 0x10000; i += 1) {
    const id = i.toString(16).padStart(4, '0');
    if (!items[id]) return id;
  }
  return null;
}

/** 定位：id 优先，其次 name */
export function locate(reg, { name, id } = {}) {
  if (id && reg.items[String(id)]) return { id: String(id), rec: reg.items[String(id)] };
  if (name) {
    const hit = Object.entries(reg.items).find(([, r]) => r && r.name === String(name));
    if (hit) return { id: hit[0], rec: hit[1] };
  }
  return null;
}

/** 名字安全：禁分隔符与 .. */
export function safeName(name) {
  const raw = String(name || '').trim();
  if (!raw) return { ok: false, code: 'bad_name', error: 'name 不能为空' };
  if (!/^[A-Za-z0-9._-]+$/.test(raw) || raw.includes('..') || raw === '.' || raw === '..') {
    return { ok: false, code: 'bad_name', error: `工作区名非法（只允许字母数字._-，且不得含 ..）：${raw}` };
  }
  return { ok: true, name: raw };
}

/**
 * init：把一个库的 /code 子库 clone 成一份工作区。
 * @param {{home?:string, name:string, codeDir:string, now?:number}} o
 */
export async function init({ home = dshHome(), name, codeDir, now = Date.now() } = {}) {
  const sn = safeName(name);
  if (!sn.ok) return sn;
  if (!codeDir) return { ok: false, code: 'bad_source', error: 'init 需要 codeDir（库根下的 code 子库路径）' };
  const src = path.resolve(String(codeDir));
  const reg = loadRegistry(home);
  if (locate(reg, { name: sn.name })) return { ok: false, code: 'name_taken', error: `已有同名工作区：${sn.name}` };

  const id = nextId(reg.items);
  if (!id) return { ok: false, code: 'id_exhausted', error: 'workspaceid 已用尽' };
  const root = workspacesRoot(home);
  const dir = path.join(root, id);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!path.resolve(dir).startsWith(prefix)) return { ok: false, code: 'path_escape', error: '拒绝：工作区路径越界' };

  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'code');

  // 优先 git clone（如果源是 git 仓库）；否则目录镜像（记录 mode，绝不假装 clone 成功）
  let mode = 'clone';
  const g = await git(dir, ['clone', '--quiet', src, target]);
  if (!g.ok) {
    mode = 'mirror';
    try { await mirrorTree(src, target); } catch (e) {
      return { ok: false, code: 'init_failed', error: String((e && e.message) || e) };
    }
  }

  reg.items[id] = { id, name: sn.name, source: src, path: dir, codePath: target, createdAt: now, mode, pushes: [] };
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: `写 workspaces.json 失败：${w.error}` };
  return { ok: true, workspaceid: id, name: sn.name, path: dir, codePath: target, mode };
}

/** clean：用 /code 强制覆盖工作区（丢掉工作区里的改动） */
export async function clean({ home = dshHome(), name, id, now = Date.now() } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, id });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个工作区（name/id 都不匹配）' };
  const { rec } = hit;
  if (!fs.existsSync(rec.source)) return { ok: false, code: 'source_missing', error: `源 /code 不存在：${rec.source}` };

  fs.mkdirSync(rec.codePath, { recursive: true });
  const before = await countFiles(rec.codePath);
  await emptyDir(rec.codePath);

  let mode = 'mirror';
  const g = await git(path.dirname(rec.codePath), ['clone', '--quiet', rec.source, rec.codePath]);
  if (!g.ok) {
    try { await mirrorTree(rec.source, rec.codePath); } catch (e) {
      return { ok: false, code: 'clean_failed', error: String((e && e.message) || e) };
    }
  } else mode = 'clone';

  rec.lastCleanAt = now;
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, workspaceid: hit.id, name: rec.name, discarded: before, mode, path: rec.path };
}

/** find：name / id / 正则 / time */
export function find({ home = dshHome(), name, id, nameRe, time } = {}) {
  const reg = loadRegistry(home);
  let re = null;
  if (nameRe) { try { re = new RegExp(String(nameRe)); } catch { return { ok: false, code: 'bad_regex', error: `正则非法：${nameRe}` }; } }
  const minTime = time === undefined || time === null ? null : Number(time);
  const rows = Object.entries(reg.items).filter(([k, r]) => {
    if (!r) return false;
    if (id && k !== String(id)) return false;
    if (name && r.name !== String(name)) return false;
    if (re && !re.test(String(r.name))) return false;
    if (minTime !== null && !(Number(r.createdAt || 0) >= minTime)) return false;
    return true;
  }).sort((a, b) => Number(b[1].createdAt || 0) - Number(a[1].createdAt || 0));
  return {
    ok: true, total: rows.length,
    items: rows.map(([k, r]) => ({ workspaceid: k, name: r.name, path: r.path, mode: r.mode, createdAt: r.createdAt })),
  };
}

/** delete：删注册项 + 删目录 */
export async function remove({ home = dshHome(), name, id } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, id });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个工作区（name/id 都不匹配）' };
  try { await fsp.rm(hit.rec.path, { recursive: true, force: true }); } catch (e) {
    return { ok: false, code: 'delete_failed', error: String((e && e.message) || e) };
  }
  delete reg.items[hit.id];
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, workspaceid: hit.id, name: hit.rec.name };
}

/** push：把工作区同步回 /code */
export async function push({ home = dshHome(), name, id, now = Date.now() } = {}) {
  const reg = loadRegistry(home);
  const hit = locate(reg, { name, id });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这个工作区（name/id 都不匹配）' };
  const { rec } = hit;
  if (!fs.existsSync(rec.codePath)) return { ok: false, code: 'workspace_missing', error: `工作区目录不存在：${rec.codePath}` };

  const pushed = [];
  let mode = 'mirror';
  // 工作区是 git 仓库且有 origin ⇒ 走 commit+push；否则目录镜像回 /code
  const isRepo = (await git(rec.codePath, ['rev-parse', '--git-dir'])).ok;
  if (isRepo && fs.existsSync(path.join(rec.codePath, '.git'))) {
    await git(rec.codePath, ['add', '-A']);
    await git(rec.codePath, ['-c', 'user.email=t@t', '-c', 'user.name=task-manage', 'commit', '-m', `workspace ${hit.id} push`]);
    if ((await git(rec.codePath, ['push', '--quiet', 'origin', 'HEAD'])).ok) {
      mode = 'git-push';
      pushed.push('origin');
    }
  }
  if (mode !== 'git-push') {
    try { await mirrorTree(rec.codePath, rec.source); } catch (e) {
      return { ok: false, code: 'push_failed', error: String((e && e.message) || e) };
    }
  }

  rec.pushes = Array.isArray(rec.pushes) ? rec.pushes : [];
  rec.pushes.push({ at: now, mode });
  rec.lastPushAt = now;
  const w = saveRegistry(home, reg);
  if (!w.ok) return { ok: false, code: 'save_failed', error: w.error };
  return { ok: true, workspaceid: hit.id, name: rec.name, mode, to: rec.source, files: await countFiles(rec.codePath) };
}
