/**
 * @local/dsh-memory-primer v0.2
 * ============================================================================
 * 把「记忆底稿」注入系统提示 —— **数据从真实库读，不读手写文件**。
 *
 * 契约（cordis_inspect 实查）：
 *   systemPrompt.context({ name, order, text: string | (ctx) => string })
 *   text **必须同步**。所以：
 *     · text() 只返回**内存里的字符串**（缓存），绝不在这里读盘/查库；
 *     · 字符串由后台异步刷新：定时器 + 装配时的 mtime 变更检测（命中即复用）。
 *
 * 数据源（全部真实、只读）：
 *   ① 事件时间线  %DSH_HOME%\projectdb\project.db  表 events
 *   ② 高危事实    project.db 表 facts（confidence='高'）
 *   ③ 任务卡      %DSH_HOME%\task-memory\tasks\*.json（未关闭/置顶的卡）
 *   ④ 墓碑索引    %DSH_HOME%\task-memory\index.json（kind='tombstone'）
 *
 * 只读保证：sqlite 用 readOnly 打开；JSON 只 readFileSync；绝不写任何库。
 * 读不到就标注原因（missing/error），**绝不抛错打断装配**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';

export const name = '@local/dsh-memory-primer';
export const inject = { systemPrompt: { required: true } };

const require = createRequire(import.meta.url);

export const DEFAULTS = {
  maxChars: 4000,
  order: 20,
  contextName: 'memory-primer',
  refreshMs: 300_000,   // 后台刷新周期：5 分钟
  events: 12,           // 事件时间线取最近几条
  incidents: 5,         // 高危事件几条
  facts: 8,             // 高危事实几条
  cards: 6,             // 活跃任务卡几张
  tombstones: 8,        // 墓碑索引几条
};

export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function sourcesOf(home = dshHome()) {
  return {
    projectDb: path.join(home, 'projectdb', 'project.db'),
    taskMemoryDir: path.join(home, 'task-memory'),
    taskIndex: path.join(home, 'task-memory', 'index.json'),
    tasksDir: path.join(home, 'task-memory', 'tasks'),
  };
}

/** 截断（保留头尾，中间标注） */
export function capText(text, maxChars) {
  const s = String(text || '');
  const max = Number(maxChars) > 0 ? Number(maxChars) : DEFAULTS.maxChars;
  if (s.length <= max) return { text: s, truncated: false, chars: s.length };
  return { text: s.slice(0, max) + `\n…（底稿超 ${max} 字，已截断；原文 ${s.length} 字）`, truncated: true, chars: s.length };
}

function fmtTime(ms) {
  try {
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 16).replace('T', ' ');
  } catch { return ''; }
}

/** 只读打开 sqlite；打不开返回 null（记原因） */
function openDb(file) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    return { db: new DatabaseSync(file, { readOnly: true }) };
  } catch (e) { return { db: null, error: String((e && e.message) || e) }; }
}

/** ① 事件时间线 + ② 高危事件/事实 */
export function readEventSources(home = dshHome(), opts = {}) {
  const { projectDb } = sourcesOf(home);
  const out = { events: [], incidents: [], facts: [], error: null };
  if (!fs.existsSync(projectDb)) { out.error = 'missing'; return out; }
  const opened = openDb(projectDb);
  if (!opened.db) { out.error = opened.error; return out; }
  try {
    const nEvents = Number(opts.events) || DEFAULTS.events;
    const nInc = Number(opts.incidents) || DEFAULTS.incidents;
    const nFacts = Number(opts.facts) || DEFAULTS.facts;
    out.events = opened.db.prepare('select at, kind, subject, summary from events order by at desc limit ?').all(nEvents);
    out.incidents = opened.db.prepare("select at, kind, subject, summary from events where kind='incident' order by at desc limit ?").all(nInc);
    out.facts = opened.db.prepare("select subject, attribute, value, unit, confidence from facts where confidence='高' and (deleted_at is null) order by updated_at desc limit ?").all(nFacts);
  } catch (e) {
    out.error = String((e && e.message) || e);
  } finally {
    try { opened.db.close(); } catch { /* ignore */ }
  }
  return out;
}

/** ③ 活跃任务卡 + ④ 墓碑索引 */
export function readTaskMemory(home = dshHome(), opts = {}) {
  const { taskIndex, tasksDir } = sourcesOf(home);
  const out = { cards: [], tombstones: [], error: null };

  try {
    if (fs.existsSync(taskIndex)) {
      const idx = JSON.parse(fs.readFileSync(taskIndex, 'utf8'));
      const stones = (Array.isArray(idx) ? idx : []).filter((x) => x && x.kind === 'tombstone');
      out.tombstones = stones.slice(0, Number(opts.tombstones) || DEFAULTS.tombstones)
        .map((s) => ({ id: s.id, level: s.level, tokens: s.tokens, oneLine: String(s.oneLine || '').slice(0, 120), closedAt: s.closedAt, pinned: s.pinned === true }));
    }
  } catch (e) { out.error = String((e && e.message) || e); }

  try {
    if (fs.existsSync(tasksDir)) {
      const files = fs.readdirSync(tasksDir).filter((n) => n.endsWith('.json'));
      const cards = [];
      for (const f of files) {
        try {
          const c = JSON.parse(fs.readFileSync(path.join(tasksDir, f), 'utf8'));
          if (!c || c.kind !== 'task-card') continue;
          const active = c.pinned === true || c.status === 'open';
          if (!active) continue;
          cards.push({
            id: c.id, level: c.level, goal: String(c.goal || '').slice(0, 100),
            pinned: c.pinned === true, status: c.status || '',
            result: String((c.card && c.card.result) || '').slice(0, 100),
          });
        } catch { /* 单张坏卡不影响其它 */ }
      }
      out.cards = cards.slice(0, Number(opts.cards) || DEFAULTS.cards);
    }
  } catch (e) { out.error = out.error || String((e && e.message) || e); }

  return out;
}

/** 汇总成一段注入文本（纯函数，便于测） */
export function composePrimer({ events = {}, tasks = {} } = {}, opts = {}) {
  const L = [];
  const push = (s) => { if (s) L.push(s); };

  if (events.error === 'missing') push('- 事件库：未找到 projectdb/project.db（跳过）');
  else if (events.error) push(`- 事件库：读取失败（${String(events.error).slice(0, 80)}）`);

  if (Array.isArray(events.incidents) && events.incidents.length) {
    push('### 高危事件（kind=incident）');
    for (const e of events.incidents) push(`- [${fmtTime(e.at)}] ${e.subject}：${String(e.summary || '').slice(0, 160)}`);
  }

  if (Array.isArray(events.events) && events.events.length) {
    push('### 最近事件时间线');
    for (const e of events.events) push(`- [${fmtTime(e.at)}] ${e.kind}｜${e.subject}：${String(e.summary || '').slice(0, 140)}`);
  }

  if (Array.isArray(events.facts) && events.facts.length) {
    push('### 高危事实（confidence=高）');
    for (const f of events.facts) push(`- ${f.subject}.${f.attribute} = ${f.value}${f.unit ? ' ' + f.unit : ''}`);
  }

  if (Array.isArray(tasks.cards) && tasks.cards.length) {
    push('### 活跃任务卡');
    for (const c of tasks.cards) push(`- ${c.id}［${c.level || '-'}］${c.goal || c.result || '(无目标)'}${c.pinned ? '［置顶］' : ''}`);
  }

  if (Array.isArray(tasks.tombstones) && tasks.tombstones.length) {
    push('### 墓碑索引（过程已换出，可用 task_recall 读回）');
    for (const s of tasks.tombstones) push(`- ${s.oneLine || s.id}${s.tokens ? `（${s.tokens}t）` : ''}`);
  }

  return L.join('\n');
}

/**
 * 刷新一次：读三处真实数据 → 汇总 → 返回文本（不写盘）。
 * 全同步（sqlite 同步 API），由调用方决定放不放进后台。
 */
export function collectPrimer({ home = dshHome(), opts = {} } = {}) {
  const events = readEventSources(home, opts);
  const tasks = readTaskMemory(home, opts);
  const body = composePrimer({ events, tasks }, opts);
  const capped = capText(body, opts.maxChars);
  return {
    body: capped.text, chars: capped.chars, truncated: capped.truncated,
    counts: {
      incidents: events.incidents.length, events: events.events.length,
      facts: events.facts.length, cards: tasks.cards.length, tombstones: tasks.tombstones.length,
    },
    errors: [events.error, tasks.error].filter(Boolean),
  };
}

/** 用 mtime+size 给数据源打个指纹（装配时判"要不要刷新"） */
export function sourceSignature(home = dshHome()) {
  const s = sourcesOf(home);
  const parts = [];
  for (const f of [s.projectDb, s.projectDb + '-wal', s.projectDb + '-shm', s.taskIndex]) {
    try { const st = fs.statSync(f); parts.push(`${path.basename(f)}:${st.mtimeMs}:${st.size}`); }
    catch { parts.push(`${path.basename(f)}:missing`); }
  }
  try {
    const files = fs.readdirSync(s.tasksDir).sort();
    const taskParts = [];
    for (const name of files) {
      try {
        const st = fs.statSync(path.join(s.tasksDir, name));
        taskParts.push(`${name}:${st.mtimeMs}:${st.size}`);
      } catch { taskParts.push(`${name}:missing`); }
    }
    parts.push(`tasks:${taskParts.join('|')}`);
  } catch { parts.push('tasks:missing'); }
  return parts.join('|');
}

export function primerText(result) {
  if (!result || !result.body) return '';
  return `## 记忆底稿（自动汇总·只读）\n${result.body}`;
}

export function applyLegacy(ctx, config = {}) {
  const opts = {
    home: dshHome(),
    maxChars: Number(config.maxChars) > 0 ? Number(config.maxChars) : DEFAULTS.maxChars,
    events: Number(config.events) || DEFAULTS.events,
    incidents: Number(config.incidents) || DEFAULTS.incidents,
    facts: Number(config.facts) || DEFAULTS.facts,
    cards: Number(config.cards) || DEFAULTS.cards,
    tombstones: Number(config.tombstones) || DEFAULTS.tombstones,
    refreshMs: Number(config.refreshMs) > 0 ? Number(config.refreshMs) : DEFAULTS.refreshMs,
  };

  // 内存里的那一份（text() 同步读它）
  const cache = { body: '', signature: '', at: 0, counts: null };
  let refreshing = false;

  const refresh = () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const r = collectPrimer({ home: opts.home, opts });
      cache.body = r.body;
      cache.signature = sourceSignature(opts.home);
      cache.at = Date.now();
      cache.counts = r.counts;
    } catch { /* 刷新失败保留旧值，装配不受影响 */ }
    finally { refreshing = false; }
  };

  // 启动先刷一次（异步，不阻塞加载）
  setImmediate(refresh);

  // 定时刷新
  const timer = setInterval(refresh, opts.refreshMs);
  if (typeof timer.unref === 'function') timer.unref();
  ctx.effect(() => () => clearInterval(timer), 'dsh-memory-primer: refresh timer');

  ctx.effect(() => ctx.systemPrompt.context({
    name: config.contextName ? String(config.contextName) : DEFAULTS.contextName,
    order: Number.isFinite(Number(config.order)) ? Number(config.order) : DEFAULTS.order,
    // 必须同步：只返回内存里的字符串
    text: () => {
      // 装配时顺手比一次指纹：变了就安排后台刷新，本次仍用旧值（保证同步）
      try {
        const sig = sourceSignature(opts.home);
        if (sig !== cache.signature) setImmediate(refresh);
      } catch { /* 指纹失败不影响注入 */ }
      return primerText(cache);
    },
  }), 'dsh-memory-primer: context');

  return { opts, refresh, cache };
}

export const _internals = { collectPrimer, composePrimer, readEventSources, readTaskMemory, sourceSignature, capText, primerText };

/**
 * 事件循环修复（2026-12-23）：SQLite 查询、任务卡逐文件读、指纹 stat/readdir
 * 全部放入持久 worker。主线程只在 worker 返回时替换整份快照；系统提示的
 * text() 永远只读内存，最多异步发一个 check 请求，不做任何文件系统调用。
 */
function createPrimerWorker(home, opts) {
  let worker = null;
  let seq = 0;
  const pending = new Map();

  const failAll = (err) => {
    const error = err instanceof Error ? err : new Error(String(err || 'primer worker stopped'));
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };

  function ensure() {
    if (worker) return worker;
    worker = new Worker(new URL('./lib/primer-worker.js', import.meta.url), {
      workerData: { home, opts },
    });
    worker.on('message', (msg) => {
      const p = pending.get(msg && msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.snapshot);
    });
    worker.on('error', (err) => { failAll(err); worker = null; });
    worker.on('exit', (code) => { failAll(new Error(`primer worker exited ${code}`)); worker = null; });
    // 未卸载的测试进程也能自然退出；DSH 宿主有其他活动句柄，worker 照常服务。
    worker.unref();
    return worker;
  }

  return {
    call(op) {
      const target = ensure();
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { target.postMessage({ id, op }); }
        catch (err) { pending.delete(id); reject(err); }
      });
    },
    dispose() {
      const w = worker;
      worker = null;
      failAll(new Error('primer worker disposed'));
      return w ? w.terminate() : Promise.resolve();
    },
  };
}

export function apply(ctx, config = {}) {
  const opts = {
    home: dshHome(),
    maxChars: Number(config.maxChars) > 0 ? Number(config.maxChars) : DEFAULTS.maxChars,
    events: Number(config.events) || DEFAULTS.events,
    incidents: Number(config.incidents) || DEFAULTS.incidents,
    facts: Number(config.facts) || DEFAULTS.facts,
    cards: Number(config.cards) || DEFAULTS.cards,
    tombstones: Number(config.tombstones) || DEFAULTS.tombstones,
    refreshMs: Number(config.refreshMs) > 0 ? Number(config.refreshMs) : DEFAULTS.refreshMs,
  };
  const cache = { body: '', signature: '', at: 0, counts: null, chars: 0, truncated: false, errors: [] };
  const runtime = createPrimerWorker(opts.home, opts);
  let disposed = false;
  let inFlight = false;
  let again = false;

  async function check(force = false) {
    if (disposed) return;
    if (inFlight) { again = true; return; }
    inFlight = true;
    try {
      const snap = await runtime.call(force ? 'refresh' : 'check');
      if (disposed || !snap) return;
      cache.body = snap.body;
      cache.signature = snap.signature;
      cache.at = Date.now();
      cache.counts = snap.counts;
      cache.chars = snap.chars;
      cache.truncated = snap.truncated;
      cache.errors = snap.errors;
    } catch { /* 刷新失败保留旧快照，与旧实现一致 */ }
    finally {
      inFlight = false;
      if (again && !disposed) { again = false; void check(false); }
    }
  }

  void check(true);
  const timer = setInterval(() => { void check(false); }, opts.refreshMs);
  if (typeof timer.unref === 'function') timer.unref();
  ctx.effect(() => () => {
    disposed = true;
    clearInterval(timer);
    return runtime.dispose();
  }, 'dsh-memory-primer: blocking io worker');

  ctx.effect(() => ctx.systemPrompt.context({
    name: config.contextName ? String(config.contextName) : DEFAULTS.contextName,
    order: Number.isFinite(Number(config.order)) ? Number(config.order) : DEFAULTS.order,
    // 同步契约：只返回内存里的字符串；文件检查已异步交给 worker。
    text: () => {
      void check(false);
      return primerText(cache);
    },
  }), 'dsh-memory-primer: context');

  return { opts, refresh: check, cache };
}
