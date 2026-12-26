/**
 * dsh-restart · 重启审计（lib/audit.js）
 * ================================================================
 * 目标：下次出现"无人触发的重启"时，一条日志就能定位是谁改了什么。
 *
 * 落盘：%DSH_HOME%\restart-audit\audit.jsonl（只追加）
 * 记录三类事件：
 *   boot    每次启动：pid、关键文件快照与差异、推断原因
 *   request dsh_restart 请求（谁 / note / 目标）
 *   commit  dsh_restart_commit 执行（谁 / token 是否有效 / 结果）
 *   watch   被监听文件发生写入
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

export function auditDir() { return path.join(DSH_HOME, 'restart-audit'); }
export function auditFile() { return path.join(auditDir(), 'audit.jsonl'); }
export function snapshotFile() { return path.join(auditDir(), 'last-boot.json'); }
export function commitMarker() { return path.join(auditDir(), 'last-commit.json'); }

/** 默认监视的关键文件。 */
export function defaultFiles() {
  return [
    path.join(DSH_HOME, 'profiles', 'web', 'cordis.yml'),
    path.join(DSH_HOME, 'cordis.patch.yml'),
    path.join(DSH_HOME, 'profiles', 'web', 'cordis.patch.yml'),
    path.join(DSH_HOME, 'profiles', 'web', 'package.json'),
  ];
}

function ensureDir() {
  try { fs.mkdirSync(auditDir(), { recursive: true }); } catch { /* 忽略 */ }
}

export function sha256File(file) {
  try {
    const buf = fs.readFileSync(file);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch { return null; }
}

/** 采集快照：{at, pid, files: {path: {mtime, size, sha}}} */
export function snapshot(files = defaultFiles(), pid = process.pid) {
  const out = { at: new Date().toISOString(), pid, files: {} };
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      out.files[f] = { mtime: st.mtimeMs, size: st.size, sha: sha256File(f) };
    } catch {
      out.files[f] = null; // 不存在也记，方便判断"新增/删除"
    }
  }
  return out;
}

/** 对比两次快照，返回差异列表。 */
export function diff(prev, cur) {
  const changes = [];
  const files = new Set([...Object.keys((prev && prev.files) || {}), ...Object.keys((cur && cur.files) || {})]);
  for (const f of files) {
    const a = prev && prev.files ? prev.files[f] : undefined;
    const b = cur && cur.files ? cur.files[f] : undefined;
    if (!a && b) { changes.push({ file: f, change: 'added' }); continue; }
    if (a && !b) { changes.push({ file: f, change: 'removed' }); continue; }
    if (!a || !b) continue;
    if (a.sha !== b.sha) changes.push({ file: f, change: 'modified', beforeSha: a.sha, afterSha: b.sha });
    // 只有 mtime 变化（内容没变）不算配置变化，避免"重写同内容"误判
  }
  return changes;
}

/** 只追加写一条审计；失败不抛。 */
export function append(entry) {
  try {
    ensureDir();
    fs.appendFileSync(auditFile(), `${JSON.stringify(entry)}\n`, 'utf8');
    return true;
  } catch { return false; }
}

/** 读最近 days 天的记录。 */
export async function read(days = 3, now = new Date()) {
  const cutoff = now.getTime() - days * 86_400_000;
  const out = [];
  try {
    for (const line of (await fs.promises.readFile(auditFile(), 'utf8')).split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (Date.parse(e.at) >= cutoff) out.push(e);
      } catch { /* 坏行跳过 */ }
    }
  } catch { /* 没有文件返回空 */ }
  return out;
}

/**
 * 启动时调用：读上次快照 → 对比本次 → 推断原因 → 写一条 boot 记录并覆盖快照。
 * @returns {{ firstBoot:boolean, changes:Array, reason:string }}
 */
export function bootAudit({ files = defaultFiles(), pid = process.pid, now = Date.now() } = {}) {
  ensureDir();
  const cur = snapshot(files, pid);
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(snapshotFile(), 'utf8')); } catch { prev = null; }
  const changes = prev ? diff(prev, cur) : [];

  // 原因推断：配置有变化优先；否则看最近的 commit 标记
  let reason = 'unknown';
  if (!prev) reason = 'first-boot';
  else if (changes.length) reason = 'config-change';
  else {
    try {
      const marker = JSON.parse(fs.readFileSync(commitMarker(), 'utf8'));
      if (marker && now - Date.parse(marker.at) < 10 * 60_000) reason = 'tool-call';
    } catch { /* 无标记 */ }
  }

  const entry = {
    at: cur.at, kind: 'boot', pid,
    firstBoot: !prev, reason,
    changed: changes.map((c) => c.file),
    prevPid: prev ? prev.pid : null,
    prevAt: prev ? prev.at : null,
  };
  append(entry);
  try { fs.writeFileSync(snapshotFile(), JSON.stringify(cur, null, 2), 'utf8'); } catch { /* 快照写失败不阻塞启动 */ }
  return { firstBoot: !prev, changes, reason, entry };
}

/** 记录一次重启请求。 */
export function noteRequest({ by, note, targets }) {
  return append({ at: new Date().toISOString(), kind: 'request', by: String(by || ''), note: String(note || ''), targets: targets || [] });
}

/** 记录一次 commit，并留下"这是工具触发"的标记。 */
export function noteCommit({ by, ok, detail }) {
  ensureDir();
  const entry = { at: new Date().toISOString(), kind: 'commit', by: String(by || ''), ok: !!ok, detail: String(detail || '') };
  append(entry);
  try { fs.writeFileSync(commitMarker(), JSON.stringify({ at: entry.at, by: entry.by, ok: entry.ok }), 'utf8'); } catch { /* 忽略 */ }
  return entry;
}

/**
 * 监听关键文件；任何写入都记一条 watch。
 * @returns 关闭函数
 */
export function watchFiles(files = defaultFiles(), label = 'restart-audit') {
  const watchers = [];
  for (const f of files) {
    try {
      const w = fs.watch(f, { persistent: false }, (eventType) => {
        append({ at: new Date().toISOString(), kind: 'watch', file: f, event: eventType });
      });
      w.on('error', () => { /* 文件被替换等，忽略 */ });
      watchers.push(w);
    } catch { /* 文件不存在就跳过 */ }
  }
  // 哨兵：供自测统计
  if (watchers.length) append({ at: new Date().toISOString(), kind: 'watch-armed', files: watchers.length, label });
  return () => { for (const w of watchers) { try { w.close(); } catch { /* 忽略 */ } } };
}

/** 人类可读的原因行。 */
export function reasonLine(result) {
  if (result.reason === 'config-change') {
    const names = result.changes.map((c) => `${path.basename(c.file)}(${c.change})`).join(', ');
    return `重启原因：配置变化 [${names}]`;
  }
  if (result.reason === 'tool-call') return '重启原因：工具调用';
  if (result.reason === 'first-boot') return '重启原因：首次启动（无上次快照）';
  return '重启原因：未知（无配置变化，也无工具调用标记）';
}
/**
 * 2026-12-05：恢复/重启类通知被跳过（approver）时留一条痕，便于以后核对。
 */
export function noteNoticeSkipped(sessionId, kind = 'notice') {
  append({ kind: 'notice-skipped', at: new Date().toISOString(), sessionId: String(sessionId || ''), reason: `已跳过 approver：${sessionId}`, targetKind: kind });
}
