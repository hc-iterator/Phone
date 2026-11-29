/**
 * dsh-admin-gate · 脚本级越权审批（gate_script）
 * ================================================================
 * 审脚本不审命令：一次审批 = 一次执行。
 *   请求 → 审批 → 一次性 token → Host 进程内执行即作废
 *
 * 台账：%DSH_HOME%\gate\scripts.jsonl（只追加，字段与 gate 一致）
 * 待批：%DSH_HOME%\gate\scripts-pending.json
 */

import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
export const GATE_DIR = path.join(DSH_HOME, 'gate');
export const SCRIPTS_DIR = path.join(GATE_DIR, 'scripts');
export const LEDGER = path.join(GATE_DIR, 'scripts.jsonl');
export const PENDING = path.join(GATE_DIR, 'scripts-pending.json');
export const META = path.join(GATE_DIR, 'scripts-meta.json');

export const MAX_OUTPUT = 8 * 1024;
export const DEFAULT_TIMEOUT_MS = 120_000;

/** 禁止指向的系统目录（防御：允许目录之外的写法一律拒）。 */
const DENY_ROOTS = ['c:\\windows', 'c:\\program files', 'c:\\program files (x86)', 'c:\\users\\default'];

function ensureDir() {
  try { fs.mkdirSync(SCRIPTS_DIR, { recursive: true }); } catch { /* ignore */ }
}
function readJson(file, fb) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fb; } }
function writeJson(file, v) {
  ensureDir();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
function nextSeq() {
  const m = readJson(META, { seq: 0 });
  const seq = (Number(m.seq) || 0) + 1;
  writeJson(META, { seq });
  return seq;
}
function nowIso() { return new Date().toISOString(); }
export function hashFile(file) {
  try { return `sha256:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`; } catch { return null; }
}
export function append(entry) {
  try {
    ensureDir();
    fs.appendFileSync(LEDGER, `${JSON.stringify(entry)}\n`, 'utf8');
    return true;
  } catch { return false; }
}
export function readLedger(n = 20) {
  try {
    return fs.readFileSync(LEDGER, 'utf8').trim().split('\n').filter(Boolean).slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

/** 路径守卫：只允许 SCRIPTS_DIR 或 extraAllow 之下，且不能是系统目录。 */
export function checkPath(rawPath, extraAllow = []) {
  if (!rawPath) return { ok: false, error: 'path 不能为空' };
  const abs = path.resolve(String(rawPath));
  const lower = abs.toLowerCase();
  if (DENY_ROOTS.some((d) => lower.startsWith(d))) return { ok: false, error: `禁止指向系统目录：${abs}` };
  const allowRoots = [path.resolve(SCRIPTS_DIR), ...extraAllow.map((p) => path.resolve(String(p)))];
  if (!allowRoots.some((root) => lower === root.toLowerCase() || lower.startsWith(root.toLowerCase() + path.sep))) {
    return { ok: false, error: `脚本必须在允许目录内（${allowRoots.join(' ; ')}）` };
  }
  if (!fs.existsSync(abs)) return { ok: false, error: `脚本不存在：${abs}` };
  if (!fs.statSync(abs).isFile()) return { ok: false, error: `不是文件：${abs}` };
  return { ok: true, path: abs };
}

/** ① 请求：读全文、算哈希、登记待批。 */
export function requestScript({ actor, scriptPath, purpose, extraAllow = [] }) {
  const checked = checkPath(scriptPath, extraAllow);
  if (!checked.ok) return { ok: false, status: 'rejected', text: checked.error };
  const abs = checked.path;
  const sha = hashFile(abs);
  if (!sha) return { ok: false, status: 'rejected', text: '读取脚本失败' };
  let lines = 0;
  try { lines = fs.readFileSync(abs, 'utf8').split('\n').length; } catch { /* ignore */ }

  const pending = readJson(PENDING, {});
  const now = Date.now();
  for (const [id, p] of Object.entries(pending)) {
    if (p.scriptPath === abs && p.sha === sha && p.status === 'pending' && now - Date.parse(p.requestedAt) < 5 * 60_000) {
      return { ok: true, id, status: p.status, deduped: true, text: `5 分钟内已为同一脚本发起过（${id}）` };
    }
  }

  const id = `s_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const entry = {
    id, actor: String(actor || ''), scriptPath: abs, sha, purpose: String(purpose || ''),
    lines, requestedAt: nowIso(), status: 'pending', decider: null, decidedAt: null, consumed: false,
  };
  append({
    id: entry.id, seq: nextSeq(), at: entry.requestedAt, actor: entry.actor, op: 'script', risk: 'high',
    reason: entry.purpose, target: abs, hash: sha, lines, status: 'pending', consumed: false,
  });
  pending[id] = entry;
  writeJson(PENDING, pending);
  return { ok: true, id, status: 'pending', sha, lines, text: `已登记待批：${abs}（${sha.slice(0, 19)}…，${lines} 行）` };
}

/** ② 审批：仅审批员/用户；拒绝即作废。 */
export function decideScript({ id, decision, decider }) {
  const pending = readJson(PENDING, {});
  const e = pending[id];
  if (!e) return { ok: false, status: 'unknown', text: `没有这个脚本请求：${id}` };
  if (e.status !== 'pending') return { ok: false, status: e.status, text: `已落定：${e.status}` };
  e.status = decision === 'approve' ? 'approved' : 'denied';
  e.decider = String(decider || '');
  e.decidedAt = nowIso();
  append({
    id: e.id, seq: nextSeq(), at: e.decidedAt, actor: e.actor, op: 'script', risk: 'high',
    reason: e.purpose, target: e.scriptPath, hash: e.sha, status: e.status, consumed: false,
    decider: e.decider, decisionReason: '',
  });
  pending[id] = e;
  writeJson(PENDING, pending);
  return { ok: true, status: e.status, text: `已${e.status === 'approved' ? '批准' : '拒绝'}（${id}）` };
}

function truncate(buf, limit = MAX_OUTPUT) {
  const s = String(buf || '');
  if (Buffer.byteLength(s, 'utf8') <= limit) return { text: s, truncated: false };
  return { text: s.slice(0, Math.floor(limit / 2)) + '\n…(截断)…\n' + s.slice(-Math.floor(limit / 2)), truncated: true };
}

/** ③ 执行：校验 → Host 内跑 → 消耗 → 台账。 */
export function runScript({ id, actor, timeoutMs = DEFAULT_TIMEOUT_MS, extraAllow = [] }) {
  const pending = readJson(PENDING, {});
  const e = pending[id];
  if (!e) return { ok: false, status: 'unknown', text: `没有这个脚本请求：${id}` };
  if (e.status !== 'approved') return { ok: false, status: e.status, text: `未获批准（${e.status}），不能执行` };
  if (e.consumed) return { ok: false, status: 'consumed', text: '该审批已被使用（一次性）' };
  const checked = checkPath(e.scriptPath, extraAllow);
  if (!checked.ok) return { ok: false, status: 'rejected', text: checked.error };
  const currentSha = hashFile(e.scriptPath);
  if (currentSha !== e.sha) {
    append({ id: e.id, seq: nextSeq(), at: nowIso(), actor, op: 'script', risk: 'high', reason: e.purpose, target: e.scriptPath, hash: e.sha, status: 'hash-mismatch', consumed: false });
    return { ok: false, status: 'hash-mismatch', text: '脚本在批准后被修改，拒绝执行' };
  }

  // 先标记消耗，杜绝并发重放
  e.consumed = true;
  e.executedAt = nowIso();
  e.executedBy = String(actor || '');
  pending[id] = e;
  writeJson(PENDING, pending);

  return new Promise((resolve) => {
    const started = Date.now();
    let timedOut = false;
    let child;
    // 输出走文件而不是管道：沙箱下 pipe 会 EPERM，文件重定向两边都能用
    const outFile = path.join(os.tmpdir(), `gate-script-${id}-out.log`);
    const errFile = path.join(os.tmpdir(), `gate-script-${id}-err.log`);
    let fdOut = -1;
    let fdErr = -1;
    const cleanup = () => {
      try { if (fdOut >= 0) fs.closeSync(fdOut); } catch { /* ignore */ }
      try { if (fdErr >= 0) fs.closeSync(fdErr); } catch { /* ignore */ }
      try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
      try { fs.rmSync(errFile, { force: true }); } catch { /* ignore */ }
    };
    const readOut = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

    try {
      fdOut = fs.openSync(outFile, 'w');
      fdErr = fs.openSync(errFile, 'w');
      child = spawn('pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', e.scriptPath], {
        windowsHide: true,
        cwd: path.dirname(e.scriptPath),
        stdio: ['ignore', fdOut, fdErr],
      });
    } catch (err) {
      cleanup();
      const res = { ok: false, status: 'spawn-failed', text: String(err && err.message) };
      append({ id: e.id, seq: nextSeq(), at: nowIso(), actor, op: 'script', risk: 'high', reason: e.purpose, target: e.scriptPath, hash: e.sha, status: 'spawn-failed', consumed: true, result: res.text });
      resolve(res);
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      const text = truncate(String(err && err.message));
      cleanup();
      append({ id: e.id, seq: nextSeq(), at: nowIso(), actor, op: 'script', risk: 'high', reason: e.purpose, target: e.scriptPath, hash: e.sha, status: 'error', consumed: true, result: text.text });
      resolve({ ok: false, status: 'error', text: text.text });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const elapsedMs = Date.now() - started;
      const o = truncate(readOut(outFile));
      const er = truncate(readOut(errFile));
      cleanup();
      const status = timedOut ? 'timeout' : (code === 0 ? 'ok' : 'nonzero-exit');
      append({
        id: e.id, seq: nextSeq(), at: nowIso(), actor, op: 'script', risk: 'high', reason: e.purpose,
        target: e.scriptPath, hash: e.sha, status, consumed: true, exitCode: code, signal: signal || '',
        elapsedMs, outputTruncated: o.truncated || er.truncated, result: (o.text || '').slice(0, 300),
      });
      resolve({
        ok: status === 'ok',
        status, exitCode: code, signal: signal || '', elapsedMs,
        stdout: o.text, stderr: er.text, truncated: o.truncated || er.truncated,
        text: timedOut
          ? `执行超时（${timeoutMs}ms），已终止`
          : `退出码 ${code}，耗时 ${elapsedMs}ms${o.truncated || er.truncated ? '（输出已截断）' : ''}`,
      });
    });
  });
}

export function statusOfScript(id) {
  const pending = readJson(PENDING, {});
  return id ? pending[id] || null : Object.values(pending).filter((e) => e.status === 'pending');
}


/** 否决：只对"已批准未执行"有效；支持 id 或 seq 兜底（历史记录无 id 时）。 */
export function vetoScript({ id, decider, reason }) {
  const pending = readJson(PENDING, {});
  let key = String(id || '');
  let entry = pending[key];
  if (!entry && /^\d+$/.test(key)) {
    const rec = readLedger(500).find((r) => r.seq === Number(key));
    if (rec) {
      const hit = Object.values(pending).find((p) => p.scriptPath === rec.target && p.sha === rec.hash);
      if (hit) { entry = hit; key = hit.id; }
    }
  }
  if (!entry) return { ok: false, status: 'unknown', text: `没有这个脚本请求：${id}` };
  if (entry.status !== 'approved') return { ok: false, status: entry.status, text: `只能否决已批准未执行的请求（当前 ${entry.status}）` };
  if (entry.consumed) return { ok: false, status: 'consumed', text: '已执行的授权不能撤销' };
  entry.status = 'vetoed';
  entry.vetoedBy = String(decider || '');
  entry.vetoReason = String(reason || '');
  entry.vetoedAt = nowIso();
  pending[key] = entry;
  writeJson(PENDING, pending);
  append({
    id: entry.id, seq: nextSeq(), at: entry.vetoedAt, actor: entry.actor, op: 'script', risk: 'high',
    reason: entry.purpose, target: entry.scriptPath, hash: entry.sha, status: 'vetoed',
    consumed: false, decider: entry.vetoedBy, decisionReason: entry.vetoReason,
  });
  return { ok: true, status: 'vetoed', text: `已否决（${entry.id}）` };
}
