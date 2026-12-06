/**
 * lib/repo.js —— 卡内"代码库"视图 + 真 git 操作（task_repo 用）
 * ===========================================================================
 * A. 纯函数（不碰磁盘）：slugForBranch / branchNameFor / repoStatus / attachRepo /
 *    setBranch / recordCommit / addCheckpoint / checkpointFor / hasRepo
 * B. git 操作（execFile 参数数组，绝不拼 shell）：git / list / current / log /
 *    resolveCommit / checkpoint / rewind
 *
 * rewind 语义（定稿）：**从目标提交建一条新分支** `task/<name>/r<N>` 并切过去，
 *   旧分支一律保留；目标提交不存在 → 明确抛错，不退回 HEAD、不猜。
 *
 * 安全：所有 git 调用走 execFile('git', [...])，名字里带 `;`、`&&`、空格都只是一个参数。
 */
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);

const BRANCH_ILLEGAL = /[\s~^:?*[\\\x00-\x1f]/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

// ── B. git 操作 ─────────────────────────────────────────────────────────────

/** 跑一条 git；永不抛（返回 {ok,code,stdout,stderr}）。 */
export async function git(cwd, args) {
  if (!Array.isArray(args)) throw new TypeError('args 必须是数组（禁止拼 shell）');
  try {
    const { stdout, stderr } = await run('git', args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    return { ok: true, code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (e) {
    // 受限环境（如 DSH 沙箱）里 execFile 建管道会被拒：报文形如 spawn EPERM。
    // 退一步用"文件当 stdio"的方式跑同一条 git —— 不开管道，也不拼 shell。
    if (e && (e.code === 'EPERM' || /EPERM/.test(String(e.message || '')))) {
      return await gitViaFiles(cwd, args);
    }
    return {
      ok: false,
      code: typeof e.code === 'number' ? e.code : -1,
      stdout: String(e.stdout || ''),
      stderr: String(e.stderr || e.message || ''),
    };
  }
}

/** execFile 被 EPERM 时的退路：stdout/stderr 直接接临时文件，不用管道。 */
function gitViaFiles(cwd, args) {
  return new Promise((resolve) => {
    const out = path.join(os.tmpdir(), `git-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.out`);
    const err = out.replace(/\.out$/, '.err');
    const fo = fs.openSync(out, 'w');
    const fe = fs.openSync(err, 'w');
    const p = spawn('git', args, { cwd, windowsHide: true, stdio: ['ignore', fo, fe] });
    p.on('error', (e) => {
      fs.closeSync(fo); fs.closeSync(fe);
      resolve({ ok: false, code: -1, stdout: '', stderr: `spawn failed: ${e.message}` });
    });
    p.on('close', (code) => {
      let so = '', se = '';
      try { so = fs.readFileSync(out, 'utf8'); } catch { /* ignore */ }
      try { se = fs.readFileSync(err, 'utf8'); } catch { /* ignore */ }
      fs.closeSync(fo); fs.closeSync(fe);
      try { fs.unlinkSync(out); fs.unlinkSync(err); } catch { /* ignore */ }
      resolve({ ok: code === 0, code: code ?? -1, stdout: so, stderr: se });
    });
  });
}

/** 本地分支列表（排序）。 */
export async function list(cwd) {
  const r = await git(cwd, ['branch', '--format=%(refname:short)']);
  if (!r.ok) throw new Error(`git branch 失败: ${r.stderr.trim()}`);
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort();
}

/** 当前分支名。 */
export async function current(cwd) {
  const r = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!r.ok) throw new Error(`git rev-parse 失败: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** 最近 max 条提交：[{commit, subject}]。 */
export async function log(cwd, max = 20) {
  const n = Math.max(1, Math.min(500, Number(max) || 20));
  const r = await git(cwd, ['log', `-n${n}`, '--pretty=%H%x09%s']);
  if (!r.ok) throw new Error(`git log 失败: ${r.stderr.trim()}`);
  return r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [commit, ...rest] = line.split('\t');
    return { commit, subject: rest.join('\t') };
  });
}

/** ref 是否存在：返回完整 sha 或 null。 */
export async function resolveCommit(cwd, ref) {
  const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (!r.ok) return null;
  const sha = r.stdout.trim();
  return COMMIT_RE.test(sha) ? sha : null;
}

/** 建任务分支（默认在 HEAD），已存在则报错不覆盖。 */
export async function checkpoint(cwd, { name, round, commit, from } = {}) {
  const branch = branchNameFor({ name }, round);
  assertBranch(branch);
  if (await resolveCommit(cwd, `refs/heads/${branch}`)) throw new Error(`分支已存在，拒绝覆盖: ${branch}`);
  const base = commit || from || 'HEAD';
  if (base !== 'HEAD' && !(await resolveCommit(cwd, base))) throw new Error(`checkpoint 的起点不存在: ${base}`);
  const r = await git(cwd, ['branch', branch, base]);
  if (!r.ok) throw new Error(`建分支失败: ${r.stderr.trim()}`);
  return { branch, base };
}

/** rewind：从目标提交建新分支并切过去，旧分支保留；目标不存在抛错。 */
export async function rewind(cwd, { name, round, commit } = {}) {
  if (!commit) throw new Error('rewind 需要目标 commit');
  const sha = await resolveCommit(cwd, commit);
  if (!sha) throw new Error(`目标提交不存在: ${commit}（不会退回 HEAD，请核对 sha）`);
  const branch = branchNameFor({ name }, round);
  assertBranch(branch);
  if (await resolveCommit(cwd, `refs/heads/${branch}`)) throw new Error(`目标分支已存在，拒绝覆盖: ${branch}`);
  const r = await git(cwd, ['checkout', '-b', branch, sha]);
  if (!r.ok) throw new Error(`rewind 失败: ${r.stderr.trim()}`);
  return { branch, commit: sha, kept: await list(cwd) };
}

// ── A. 纯函数 ───────────────────────────────────────────────────────────────

/** 任务名 → 分支名安全段（中文保留）。 */
export function slugForBranch(name) {
  const s = String(name ?? '').trim();
  const out = s
    .replace(new RegExp(BRANCH_ILLEGAL.source, 'g'), '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-./]+|[-./]+$/g, '')
    .slice(0, 60);
  return out || 'task';
}

/** 约定分支名：task/<slug>/r<round>。 */
export function branchNameFor(task, round) {
  const n = Number.isInteger(round) ? round : 1;
  return `task/${slugForBranch(task && task.name)}/r${n}`;
}

/** repo 只读快照（null 安全）。 */
export function repoStatus(task) {
  const repo = task && task.repo;
  if (!repo) return { configured: false, branch: null, commit: null, checkpoints: 0, latest: null };
  const cps = Array.isArray(repo.checkpoints) ? repo.checkpoints : [];
  const sorted = [...cps].sort((a, b) => (a.round ?? 0) - (b.round ?? 0));
  return {
    configured: true, branch: repo.branch ?? null, commit: repo.commit ?? null,
    checkpoints: sorted.length, latest: sorted.length ? sorted[sorted.length - 1] : null,
  };
}

/** 挂 repo（沿用旧 checkpoints）。 */
export function attachRepo(task, { branch, commit } = {}) {
  const b = branch ?? branchNameFor(task, task && task.round);
  assertBranch(b);
  const prev = task && task.repo && Array.isArray(task.repo.checkpoints) ? task.repo.checkpoints : [];
  return { ...task, repo: { branch: b, commit: commit ?? null, checkpoints: [...prev] } };
}

export function setBranch(task, branch) {
  assertRepo(task, 'setBranch');
  assertBranch(branch);
  return { ...task, repo: { ...task.repo, branch } };
}

export function recordCommit(task, { commit }) {
  assertRepo(task, 'recordCommit');
  assertCommit(commit);
  return { ...task, repo: { ...task.repo, commit, checkpoints: [...(task.repo.checkpoints || [])] } };
}

/** 同轮覆盖、按轮升序，并同步 repo.commit。 */
export function addCheckpoint(task, { round, commit, at, by } = {}) {
  assertRepo(task, 'addCheckpoint');
  assertCommit(commit);
  const n = Number.isInteger(round) ? round : Number(task.round) || 1;
  if (!Number.isFinite(n) || n < 1) throw new Error(`round 非法: ${round}`);
  const arr = (task.repo.checkpoints || []).filter((c) => c.round !== n);
  arr.push({ round: n, commit, at: at ?? null, by: by ?? null });
  arr.sort((a, b) => a.round - b.round);
  return { ...task, repo: { ...task.repo, commit, checkpoints: arr } };
}

export function checkpointFor(task, round) {
  const repo = task && task.repo;
  if (!repo || !Array.isArray(repo.checkpoints)) return null;
  return repo.checkpoints.find((c) => c.round === round) || null;
}

export function hasRepo(task) {
  return Boolean(task && task.repo && typeof task.repo === 'object');
}

// ── 断言 ────────────────────────────────────────────────────────────────────
function assertRepo(task, who) {
  if (!hasRepo(task)) throw new Error(`${who}: 该卡没有 repo（纯文档任务？先 attachRepo）`);
}
function assertBranch(b) {
  const s = String(b ?? '');
  if (!s) throw new Error('branch 不能为空');
  if (BRANCH_ILLEGAL.test(s)) throw new Error(`branch 含非法字符: ${s}`);
  if (s.includes('..')) throw new Error(`branch 不能含 "..": ${s}`);
}
function assertCommit(c) {
  if (!COMMIT_RE.test(String(c ?? ''))) throw new Error(`commit 不是 7–40 位十六进制: ${c}`);
}
