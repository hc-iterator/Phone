/**
 * dsh-search —— 精确的中文会话检索（替代 FTS5 unicode61 的"中文搜不到"）
 *
 * 背景（2026-11-06 实测）：
 *   DSH 自带会话搜索用 SQLite FTS5 + tokenize='unicode61'。中文没有空格，
 *   整句被当成**一个 token** ⇒ 搜"波特率"命中 0 条（英文词能命中）。
 *   换成 trigram 后 3 字能中，但**两字词仍然 0**（中文两字词太常见）。
 *
 * 做法：
 *   · 分词用 **DeepSeek 官方 BPE 词表**（128k vocab），中文能得到"波特""确认""身份"这类词级单位；
 *   · 索引只存「消息 → 唯一 token 集合」，不存出现次数（体积小一个量级）；
 *   · 查询用 **AND** 语义（所有 token 都要命中），精度来自交集而不是词表大小；
 *   · 会话日志是多帧 zstd（追加写入），按 magic 逐帧解码（沿用 dsh-agent-bus 的现成做法）。
 *
 * 只索引 user / assistant 的**正文**，跳过 reasoning 与 request/header（后者在样本里占 83 万字符纯噪声）。
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread } from 'node:worker_threads';

// ── host ↔ search worker RPC ────────────────────────────────────────────
// 解压/分词/SQLite 都是同步重活（全量重建可到分钟级），不能在 DSH 主线程跑。
// 所有工具调用交给常驻 worker；worker 内部仍旧用同步 API，但主事件循环自由。
let SEARCH_WORKER = null;
let nextRpcId = 1;
const pendingRpc = new Map();
function rejectPending(error) {
  for (const p of pendingRpc.values()) p.reject(error);
  pendingRpc.clear();
}
function getSearchWorker() {
  if (SEARCH_WORKER) return SEARCH_WORKER;
  const w = new Worker(new URL('./search-worker.js', import.meta.url));
  SEARCH_WORKER = w;
  w.on('message', (msg) => {
    if (msg && msg.type === 'reindex-progress') {
      REINDEX_STATE = {
        running: true, phase: msg.phase || 'reindex', total: msg.total || 0, done: msg.done || 0,
        skipped: msg.skipped || 0, failed: msg.failed || 0, docs: msg.docs || 0, redone: msg.redone || 0,
        elapsedMs: msg.elapsedMs || 0, current: msg.current || '',
      };
      return;
    }
    const p = pendingRpc.get(msg.id);
    if (!p) return;
    pendingRpc.delete(msg.id);
    if (pendingRpc.size === 0) w.unref();
    if (msg.ok) p.resolve(msg.result); else p.reject(new Error(msg.error || 'search worker error'));
  });
  w.on('error', (err) => {
    if (SEARCH_WORKER === w) SEARCH_WORKER = null;
    rejectPending(err instanceof Error ? err : new Error(String(err)));
  });
  w.on('exit', (code) => {
    if (SEARCH_WORKER === w) { SEARCH_WORKER = null; rejectPending(new Error('search worker exited ' + code)); }
  });
  w.unref();
  return w;
}
function callSearchWorker(op, args = {}) {
  const w = getSearchWorker();
  w.ref();
  return new Promise((resolve, reject) => {
    const id = nextRpcId++;
    pendingRpc.set(id, { resolve, reject });
    w.postMessage({ id, op, args });
  });
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const TEXT_CAP = 2000;         // 单条消息最多索引多少字（BPE 是主要耗时，压小最有效）
const TOOL_CAP = 600;          // 工具输出只留开头：后面多是 JSON 噪声，检索价值低
const MAX_DOCS_PER_TOKEN = 5000; // 单个 token 命中过多时截断（防止"的"这类高频词拖垮查询）

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    text: { type: 'string' },
  },
  required: ['ok', 'text'],
};

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function dataDir() {
  const dir = path.join(dshHome(), 'search');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ── DeepSeek BPE 分词器（词表 7.5 MB，启动解析一次）────────────────────────────
function bytesToUnicode() {
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++; }
  }
  const map = new Map();
  for (let i = 0; i < bs.length; i++) map.set(bs[i], String.fromCharCode(cs[i]));
  return map;
}

let TOKENIZER = null;

function loadTokenizer() {
  if (TOKENIZER) return TOKENIZER;
  const file = path.join(dataDir(), 'tokenizer.json');
  if (!fs.existsSync(file)) {
    throw new Error(`缺少分词器词表：${file}\n用 tools/search/fetch-tokenizer.ps1 下载（约 7.5 MB，来源 hf-mirror.com）`);
  }
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ranks = new Map();
  for (let i = 0; i < j.model.merges.length; i++) {
    const m = j.model.merges[i];
    ranks.set(typeof m === 'string' ? m : m[0] + ' ' + m[1], i);
  }
  TOKENIZER = { ranks, byteToUni: bytesToUnicode() };
  return TOKENIZER;
}

// 2026-12-31 性能优化：旧实现每轮全量扫描符号表、只合并一对（O(n²)）。
// 这里改成「最小堆 + 双向链表」O(n log n)（rank 相同取最左，与旧实现一致），并按 part 缓存。
// 另：旧 decodeFrames 实测 zstdDecompressSync 只解第一帧，不是重复解压，故它未改。
const PART_CACHE = new Map();
const PART_CACHE_MAX = 50000;

function mergePart(part, ranks, byteToUni) {
  let s = '';
  for (const b of Buffer.from(part, 'utf8')) s += byteToUni.get(b);
  const initial = Array.from(s);
  const n = initial.length;
  if (n <= 1) return initial;
  const sym = initial.slice();
  const prev = new Array(n), next = new Array(n), alive = new Array(n).fill(true);
  for (let i = 0; i < n; i++) { prev[i] = i - 1; next[i] = i + 1 < n ? i + 1 : -1; }
  const heap = []; // [rank, pos]
  const less = (a, b) => (a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1]);
  const heapPush = (node) => {
    heap.push(node);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (!less(heap[k], heap[p])) break;
      const t = heap[p]; heap[p] = heap[k]; heap[k] = t; k = p;
    }
  };
  const heapPop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = k * 2 + 1, r = l + 1;
        let m = k;
        if (l < heap.length && less(heap[l], heap[m])) m = l;
        if (r < heap.length && less(heap[r], heap[m])) m = r;
        if (m === k) break;
        const t = heap[k]; heap[k] = heap[m]; heap[m] = t; k = m;
      }
    }
    return top;
  };
  const pushPair = (pos) => {
    if (pos < 0 || pos >= n) return;
    const j = next[pos];
    if (j === -1 || !alive[pos] || !alive[j]) return;
    const r = ranks.get(sym[pos] + ' ' + sym[j]);
    if (r !== undefined) heapPush([r, pos]);
  };
  for (let i = 0; i < n - 1; i++) pushPair(i);
  while (heap.length > 0) {
    const [r, pos] = heapPop();
    const j = next[pos];
    if (!alive[pos] || j === -1 || !alive[j]) continue;
    if (ranks.get(sym[pos] + ' ' + sym[j]) !== r) continue; // 过期堆项
    sym[pos] = sym[pos] + sym[j];
    alive[j] = false;
    next[pos] = next[j];
    if (next[j] !== -1) prev[next[j]] = pos;
    const left = prev[pos];
    if (left >= 0) pushPair(left);
    pushPair(pos);
  }
  const out = [];
  for (let i = 0; i !== -1; i = next[i]) out.push(sym[i]);
  return out;
}

function tokenize(text) {
  const { ranks, byteToUni } = loadTokenizer();
  const out = [];
  const parts = text.match(/[\u4e00-\u9fff\u3040-\u30ff]+|\p{N}{1,3}|[^\s\u4e00-\u9fff\u3040-\u30ff\p{N}]+|\s+/gu) || [];
  for (const part of parts) {
    // 修复（G 路 #1）：空白与纯标点不建索引。
    if (!/[\p{L}\p{N}]/u.test(part)) continue;
    let toks = PART_CACHE.get(part);
    if (toks === undefined) {
      toks = mergePart(part, ranks, byteToUni);
      if (PART_CACHE.size >= PART_CACHE_MAX) PART_CACHE.clear();
      PART_CACHE.set(part, toks);
    }
    for (const t of toks) out.push(t);
  }
  return out;
}

/** 查询归一化：把换行/Tab/连续空格压成单个空格，再 trim。 */
function normalizeQuery(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

// ── 会话解码 ────────────────────────────────────────────────────────────────
function decodeFrames(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return []; }
  const events = [];
  let i = 0;
  while ((i = buf.indexOf(ZSTD_MAGIC, i)) !== -1) {
    try {
      const text = zstdDecompressSync(buf.subarray(i)).toString('utf8');
      for (const line of text.split('\n')) {
        if (!line) continue;
        try { events.push(JSON.parse(line)); } catch { /* 半行 */ }
      }
    } catch { /* 该帧坏了，跳过 */ }
    i += ZSTD_MAGIC.length;
  }
  return events;
}

/** 从事件流里抽出可检索的正文。 */
function extractDocs(events, sessionId) {
  const docs = [];
  const push = (role, ts, text) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length < 2) return;
    docs.push({ role, ts, text: t.length > TEXT_CAP ? t.slice(0, TEXT_CAP) : t });
  };
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    const ts = Number(e.time) || Date.now();
    if (e.type === 'user/message') {
      const content = e.data?.content;
      const text = Array.isArray(content) ? content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n') : '';
      push('user', ts, text);
    } else if (e.type === 'assistant/message') {
      const content = e.data?.message?.content;
      // 只取 text，跳过 reasoning（模型内部思考，检索价值低且噪声大）
      const text = Array.isArray(content) ? content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n') : '';
      push('assistant', ts, text);
    } else if (e.type === 'tool/result') {
      const m = e.data?.message;
      const text = typeof m === 'string' ? m : JSON.stringify(m ?? '');
      // 工具输出只留开头：BPE 是主要耗时，尾部多是 JSON 噪声
      if (text && text.length > 40) push('tool', ts, text.length > TOOL_CAP ? text.slice(0, TOOL_CAP) : text);
    }
  }
  return docs.map((d) => ({ ...d, session: sessionId }));
}

// ── 索引 ────────────────────────────────────────────────────────────────────
function openDb() {
  const file = path.join(dataDir(), 'index.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS docs(
      id INTEGER PRIMARY KEY,
      session TEXT NOT NULL,
      role TEXT NOT NULL,
      ts INTEGER NOT NULL,
      text TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS postings(
      token TEXT NOT NULL,
      doc INTEGER NOT NULL,
      PRIMARY KEY(token, doc)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS ix_postings_token ON postings(token);
    CREATE TABLE IF NOT EXISTS files(
      path TEXT PRIMARY KEY,
      mtime INTEGER NOT NULL,
      size INTEGER NOT NULL,
      docs INTEGER NOT NULL
    );
  `);
  return db;
}

function indexFile(db, file, sessionId) {
  const st = fs.statSync(file);
  const known = db.prepare('SELECT mtime, size FROM files WHERE path = ?').get(file);
  if (known && known.mtime === Math.floor(st.mtimeMs) && known.size === st.size) return 0;

  // 重建这个会话：先删旧的（增量更新靠 mtime 判断，重写比打补丁简单且不易错）
  // 2026-12-31 优化：整个文件的删/插包进一个事务（旧版每条语句各自 autocommit）；
  // 解码+抽文本放在事务外，缩短写锁持有时间。
  const events = decodeFrames(file);
  const docs = extractDocs(events, sessionId);
  db.exec('BEGIN IMMEDIATE');
  try {
    const oldDocs = db.prepare('SELECT id FROM docs WHERE session = ?').all(sessionId);
    for (const row of oldDocs) db.prepare('DELETE FROM postings WHERE doc = ?').run(row.id);
    db.prepare('DELETE FROM docs WHERE session = ?').run(sessionId);

    const insDoc = db.prepare('INSERT INTO docs(session, role, ts, text) VALUES(?,?,?,?)');
    const insPost = db.prepare('INSERT OR IGNORE INTO postings(token, doc) VALUES(?,?)');
    for (const d of docs) {
      const info = insDoc.run(d.session, d.role, d.ts, d.text);
      const docId = Number(info.lastInsertRowid);
      const seen = new Set(tokenize(d.text));
      for (const tok of seen) insPost.run(tok, docId);
    }
    db.prepare('INSERT OR REPLACE INTO files(path, mtime, size, docs) VALUES(?,?,?,?)')
      .run(file, Math.floor(st.mtimeMs), st.size, docs.length);
    db.exec('COMMIT');
    return docs.length;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

function allSessionFiles() {
  const root = path.join(dshHome(), 'sessions');
  const out = [];
  let wsDirs = [];
  try { wsDirs = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const ws of wsDirs) {
    if (!ws.isDirectory()) continue;
    const wsPath = path.join(root, ws.name);
    let sessions = [];
    try { sessions = fs.readdirSync(wsPath, { withFileTypes: true }); } catch { continue; }
    for (const s of sessions) {
      if (!s.isDirectory() || !s.name.startsWith('session-') && !/^[0-9a-f-]{36}$/.test(s.name)) continue;
      const file = path.join(wsPath, s.name, 'session.v4.jsonl.zstd');
      if (fs.existsSync(file)) out.push({ file, sessionId: s.name, ws: ws.name });
    }
  }
  return out;
}

// ── 检索 ────────────────────────────────────────────────────────────────────
function search(db, query, limit) {
  const tokens = [...new Set(tokenize(query))];
  if (tokens.length === 0) return { tokens, rows: [] };
  const stmt = db.prepare('SELECT doc FROM postings WHERE token = ? LIMIT ?');
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM postings WHERE token = ?');
  let candidate = null;
  let skipped = 0;
  for (const tok of tokens) {
    // 修复（G 路 #1）：不再"截断后求交"。命中过多说明这个词没有区分度（停用词性质），
    //   截断会让交集偏向最老的 doc id ⇒ 假阴性。改成**整词跳过**：宁可放宽召回，绝不少算。
    const n = countStmt.get(tok).n;
    if (n > MAX_DOCS_PER_TOKEN) { skipped++; continue; }
    const set = new Set(stmt.all(tok, n).map((r) => r.doc));
    if (set.size === 0) return { tokens, rows: [], skipped };
    candidate = candidate === null ? set : new Set([...candidate].filter((x) => set.has(x)));
    if (candidate.size === 0) return { tokens, rows: [], skipped };
  }
  if (candidate === null) return { tokens, rows: [], skipped, allStopwords: true };
  const getDoc = db.prepare('SELECT id, session, role, ts, text FROM docs WHERE id = ?');
  const rows = [];
  for (const id of candidate) {
    const d = getDoc.get(id);
    if (d) rows.push(d);
  }
  rows.sort((a, b) => b.ts - a.ts);
  return { tokens, rows: rows.slice(0, limit), skipped };
}

// ── 工具 ────────────────────────────────────────────────────────────────────
async function opSearch(cfg, args = {}) {
  // 修复（G 路 #2）：查询侧必须和文档侧一样归一化空白。
  //   文档侧早就把 `\s+` 压成单个空格，查询侧只 trim ⇒ 「虚拟屏\n波特率」会被切成 "Ċ" 而 0 命中。
  const query = normalizeQuery(args.query);
  if (!query) return { ok: false, text: 'query 必填（且不能只有空白/标点）' };
  const limit = Math.max(1, Math.min(Number(args.limit) || 10, 50));
  const db = openDb();
  try {
    const { tokens, rows, skipped, allStopwords } = search(db, query, limit);
    if (tokens.length === 0) {
      return { ok: false, text: `查询里没有可检索的字符（只有空白/标点？）：${JSON.stringify(query)}` };
    }
    if (rows.length === 0) {
      if (allStopwords) return { ok: true, text: `查询词都是高频停用词（${skipped} 个被跳过），换更具体的词试试` };
      return { ok: true, text: `没有命中（分词：${tokens.length} 个 token${skipped ? `，${skipped} 个高频词已跳过` : ''}）。索引可能还没建，先调 search_reindex。` };
    }
    const lines = rows.map((r) => {
      const t = new Date(r.ts).toISOString().replace('T', ' ').slice(0, 16);
      const snippet = r.text.length > 160 ? r.text.slice(0, 160) + '…' : r.text;
      const sid = String(r.session).replace(/^session-/, '').slice(0, 8);
      return `[${t}] ${r.role}  ${sid}\n    ${snippet}`;
    });
    const note = skipped ? `（${skipped} 个高频词无区分度，已跳过）` : '';
    return { ok: true, text: `命中 ${rows.length} 条（分词 ${tokens.length} 个）${note}：\n` + lines.join('\n') };
  } finally { db.close(); }
}

// 2026-12-31：reindex 现在带进度/取消/分批（主线程只保存最新进度，worker 主动上报）。
let REINDEX_STATE = { running: false, phase: 'idle', total: 0, done: 0, skipped: 0, failed: 0, docs: 0, redone: 0, elapsedMs: 0, current: '' };

async function opReindex(cfg, args = {}, ctl = {}) {
  const maxFiles = Number.isFinite(args.maxFiles) ? Number(args.maxFiles) : 0;
  const batchSize = Math.max(0, Math.floor(Number(args.batchSize) || 0)); // 0 = 不限
  const db = openDb();
  const started = Date.now();
  const files = allSessionFiles();
  const todo = maxFiles > 0 ? files.slice(0, maxFiles) : files;
  const total = todo.length;
  let docs = 0, done = 0, failed = 0, skipped = 0, redone = 0;
  let cancelled = false;
  let knownStmt = null;
  try { knownStmt = db.prepare('SELECT mtime, size FROM files WHERE path = ?'); } catch { /* ignore */ }
  const emit = (current = '') => {
    try {
      if (ctl.onProgress) ctl.onProgress({ total, done, skipped, failed, docs, redone, cancelled, phase: 'reindex', elapsedMs: Date.now() - started, current });
    } catch { /* ignore */ }
  };
  emit();
  try {
    for (const f of todo) {
      if (ctl.isCancelled && ctl.isCancelled()) { cancelled = true; break; }
      if (batchSize > 0 && redone >= batchSize) break;
      try {
        const st = fs.statSync(f.file);
        const known = knownStmt ? knownStmt.get(f.file) : null;
        if (known && known.mtime === Math.floor(st.mtimeMs) && known.size === st.size) {
          skipped++;
        } else {
          docs += indexFile(db, f.file, f.sessionId);
          redone++;
        }
      } catch { failed++; }
      done++;
      emit(f.sessionId || '');
      await new Promise((r) => setImmediate(r)); // 让队列里的 cancel 消息能被处理
    }
    const totalDocs = db.prepare('SELECT COUNT(*) AS n FROM docs').get().n;
    const postings = db.prepare('SELECT COUNT(*) AS n FROM postings').get().n;
    emit('');
    return {
      ok: true, cancelled, total, done, skipped, failed, docs, redone, remaining: total - done,
      text: (cancelled ? '索引已取消' : (batchSize > 0 && done < total ? '本批完成' : '索引完成'))
        + `：处理 ${done}/${total} 个会话（重做 ${redone}、未变 ${skipped}、失败 ${failed}），新增/更新 ${docs} 条消息\n`
        + `库里共 ${totalDocs} 条消息、${postings} 条倒排记录，用时 ${((Date.now() - started) / 1000).toFixed(1)}s`,
    };
  } finally { db.close(); }
}

/** 主线程用的进度文案（search_reindex_status）。 */
function reindexStatusText() {
  const s = REINDEX_STATE || {};
  if (!s.running) return '当前没有在跑的 reindex' + (s.total ? `（上次：${s.done}/${s.total}）` : '');
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  return `reindex 进行中：${s.done}/${s.total}（${pct}%）重做 ${s.redone || 0}、未变 ${s.skipped || 0}、失败 ${s.failed || 0}；已用 ${Math.round((s.elapsedMs || 0) / 1000)}s；当前 ${s.current || '-'}`;
}

async function opStats() {
  const db = openDb();
  try {
    const docs = db.prepare('SELECT COUNT(*) AS n FROM docs').get().n;
    const postings = db.prepare('SELECT COUNT(*) AS n FROM postings').get().n;
    const files = db.prepare('SELECT COUNT(*) AS n FROM files').get().n;
    const file = path.join(dataDir(), 'index.db');
    const size = fs.existsSync(file) ? (fs.statSync(file).size / 1024 / 1024).toFixed(1) : '0';
    return { ok: true, text: `会话 ${files} 个、消息 ${docs} 条、倒排 ${postings} 条，索引文件 ${size} MB` };
  } finally { db.close(); }
}

function tool(name, description, parameters, run) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: typeof value?.text === 'string' ? value.text : JSON.stringify(value) }],
    },
    async execute(args) { return await run(args ?? {}); },
  };
}

function buildToolDefinitions() {
  return [
    tool(
      'search_sessions',
      'Search past conversations by EXACT Chinese/English text. Uses DeepSeek BPE tokens + AND semantics, so 2-character Chinese words work (unlike the built-in FTS5 search).',
      {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: { type: 'string', description: 'Text to look for, e.g. "波特率" or "烧写".' },
          limit: { type: 'number', description: 'Max results; default 10, max 50.' },
        },
      },
      (a) => callSearchWorker('search', a),
    ),
    tool(
      'search_reindex',
      'Build or refresh the conversation index (incremental: only files whose mtime/size changed are re-decoded). Supports progress (search_reindex_status), cancel (search_reindex_cancel) and batches (batchSize).',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          maxFiles: { type: 'number', description: 'Only index the first N session files (debugging); omit for all.' },
          batchSize: { type: 'number', description: '本批最多重做多少个「有变化」的会话文件（省略=不限）；到量即停，返回 remaining 可再调。' },
        },
      },
      async (a) => {
        REINDEX_STATE = { running: true, phase: 'reindex', total: 0, done: 0, skipped: 0, failed: 0, docs: 0, redone: 0, elapsedMs: 0, current: '' };
        try { return await callSearchWorker('reindex', a); }
        finally { REINDEX_STATE = { ...REINDEX_STATE, running: false }; }
      },
    ),
    tool(
      'search_reindex_status',
      'Show live reindex progress (running?, done/total, redone, skipped, failed, elapsed). Read-only, answered on the main thread.',
      { type: 'object', additionalProperties: false, properties: {} },
      async () => ({ ok: true, text: reindexStatusText(), ...REINDEX_STATE }),
    ),
    tool(
      'search_reindex_cancel',
      'Ask the running reindex to stop at the next file boundary (it cooperatively checks a cancel flag).',
      { type: 'object', additionalProperties: false, properties: {} },
      async () => {
        const w = SEARCH_WORKER;
        if (!w || !REINDEX_STATE.running) return { ok: true, text: '当前没有在跑的 reindex' };
        w.postMessage({ op: 'cancel' });
        return { ok: true, text: '已发出取消请求：当前文件处理完后停止' };
      },
    ),
    tool(
      'search_stats',
      'Show index statistics (sessions, messages, postings, file size).',
      { type: 'object', additionalProperties: false, properties: {} },
      () => callSearchWorker('stats'),
    ),
  ];
}

export const inject = ['tools'];

export async function apply(ctx) {
  for (const definition of buildToolDefinitions()) {
    ctx.effect(() => ctx.tools.register(definition), `dsh-search: ${definition.name}`);
  }
}
/** worker 入口用；主线程 tool 走 callSearchWorker，不直接调同步重活。 */
export const __ops = { search: opSearch, reindex: opReindex, stats: opStats };
/** 测试用出口（2026-12-31 加，给 BPE 等价性/索引事务测试）。 */
export const __test = { tokenize, mergePart, loadTokenizer, decodeFrames, allSessionFiles, indexFile, openDb, search };
// ── 命令行冒烟测试：node index.js --smoke [N] ────────────────────────────────
// 不用重启 DSH 就能验证"解码 + 分词 + 建索引 + 检索"这条链。
if (isMainThread && process.argv[1] && process.argv[1].endsWith('index.js') && process.argv.includes('--smoke')) {
  const n = Number(process.argv[process.argv.indexOf('--smoke') + 1]) || 3;
  const db = openDb();
  try {
    const files = allSessionFiles().slice(0, n);
    console.log(`会话文件 ${files.length} 个`);
    let docs = 0;
    for (const f of files) { docs += indexFile(db, f.file, f.sessionId); }
    console.log(`索引消息 ${docs} 条`);
    const st = db.prepare('SELECT COUNT(*) AS n FROM docs').get();
    const po = db.prepare('SELECT COUNT(*) AS n FROM postings').get();
    console.log(`库内：消息 ${st.n} 条，倒排 ${po.n} 条`);
    for (const q of ['ClawsGO', 'WebSocket', 'terminal', '波特率']) {
      const r = search(db, q, 3);
      console.log(`\n查询 "${q}"  tokens=${r.tokens.length}  命中=${r.rows.length}`);
      for (const row of r.rows) console.log('   ' + row.role + ' | ' + row.text.slice(0, 80));
    }
  } finally { db.close(); }
}
// ── 全量索引：node index.js --index ─────────────────────────────────────────
if (isMainThread && process.argv[1] && process.argv[1].endsWith('index.js') && process.argv.includes('--index')) {
  const db = openDb();
  const started = Date.now();
  try {
    const files = allSessionFiles();
    console.log(`待处理会话 ${files.length} 个`);
    let i = 0, docs = 0, failed = 0;
    for (const f of files) {
      try { docs += indexFile(db, f.file, f.sessionId); } catch { failed++; }
      i++;
      if (i % 25 === 0) {
        const s = ((Date.now() - started) / 1000).toFixed(0);
        console.log(`进度 ${i}/${files.length}  消息 ${docs}  失败 ${failed}  已用 ${s}s`);
      }
    }
    const total = db.prepare('SELECT COUNT(*) AS n FROM docs').get().n;
    const postings = db.prepare('SELECT COUNT(*) AS n FROM postings').get().n;
    console.log(`完成：会话 ${i}（失败 ${failed}），消息 ${total}，倒排 ${postings}，用时 ${((Date.now()-started)/1000).toFixed(1)}s`);
  } finally { db.close(); }
}
// ── 查询 CLI（测试/排错用）：node index.js --search "关键词" ────────────────
if (isMainThread && process.argv[1] && process.argv[1].endsWith('index.js') && process.argv.includes('--search')) {
  const q = process.argv[process.argv.indexOf('--search') + 1] ?? '';
  const db = openDb();
  try {
    const norm = normalizeQuery(q);
    const { tokens, rows, skipped, allStopwords } = search(db, norm, 5);
    console.log(`查询 ${JSON.stringify(q)} -> 归一化 ${JSON.stringify(norm)}`);
    console.log(`分词 ${tokens.length} 个${skipped ? `（跳过 ${skipped} 个高频词）` : ''}${allStopwords ? ' 全是停用词' : ''}`);
    console.log(`命中 ${rows.length} 条`);
    for (const r of rows) {
      console.log(`  [${new Date(r.ts).toISOString().slice(0, 16)}] ${r.role} ${r.text.slice(0, 90)}`);
    }
  } finally { db.close(); }
}
