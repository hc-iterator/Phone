/**
 * dsh-account 核心逻辑（余额 + token 用量）—— 全异步版本。
 *
 * 2026-12-23 改造（事件循环阻塞审计 P0）：
 *   - 原来 decodeFrames/indexFile/opUsage/opCost/opReindex 全程同步（readFileSync + zstdDecompressSync
 *     + 同步 SQLite），一次 usage_tokens(all) / usage_reindex 能把事件循环堵上数分钟（README 自记约 10 分钟）。
 *   - 现在：fs 全部用 fs.promises；zstd 用异步 zstdDecompress；每批帧 / 每个文件 setImmediate 让出事件循环；
 *     正常运行时本模块跑在 worker_threads 里（见 lib/worker.js），主线程不碰 DB。
 *   - 语义不变：同样的 SQL schema、同样的增量规则（mtime,size）、同样的输出文本。
 */
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

const zstdAsync = promisify(zstdDecompress);

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const BALANCE_TTL_MS = 60000;
const sleep0 = () => new Promise((resolve) => setImmediate(resolve));

export function createCore({ home }) {
  // ── 凭据 ────────────────────────────────────────────────────────────────
  async function credentialFromFile(name) {
    const file = path.join(home, '.credentials.yaml');
    let raw;
    try { raw = await fsp.readFile(file, 'utf8'); } catch { return null; }
    let inRefs = false;
    for (const line of raw.split(/\r?\n/)) {
      if (/^refs:\s*$/.test(line)) { inRefs = true; continue; }
      if (inRefs && /^\S/.test(line)) { inRefs = false; continue; }
      if (!inRefs) continue;
      const m = line.match(/^\s{2}([A-Za-z0-9_]+):\s*(.*)$/);
      if (!m || m[1] !== name) continue;
      const v = m[2].trim().replace(/^["']|["']$/g, '');
      if (!v || /^#/.test(v)) return null;
      return v;
    }
    return null;
  }

  async function apiKey() {
    const fromEnv = process.env.DEEPSEEK_API_KEY;
    if (fromEnv && fromEnv.trim()) return fromEnv.trim();
    return credentialFromFile('DEEPSEEK_API_KEY');
  }

  // ── 余额 ────────────────────────────────────────────────────────────────
  let BALANCE_CACHE = { at: 0, payload: null, error: null };

  async function fetchBalance(force = false) {
    const now = Date.now();
    if (!force && BALANCE_CACHE.payload && now - BALANCE_CACHE.at < BALANCE_TTL_MS) return BALANCE_CACHE;

    const key = await apiKey();
    if (!key) {
      BALANCE_CACHE = { at: now, payload: null, error: '没有找到 DEEPSEEK_API_KEY（环境变量或 .credentials.yaml 的 refs）' };
      return BALANCE_CACHE;
    }
    try {
      const res = await fetch('https://api.deepseek.com/user/balance', {
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        BALANCE_CACHE = { at: now, payload: null, error: `HTTP ${res.status}` };
        return BALANCE_CACHE;
      }
      const data = await res.json();
      const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : [];
      const cny = infos.find((i) => String(i?.currency).toUpperCase() === 'CNY') ?? infos[0] ?? null;
      BALANCE_CACHE = {
        at: now,
        error: null,
        payload: {
          available: data?.is_available === true,
          currency: cny?.currency ?? null,
          total: cny?.total_balance != null ? Number(cny.total_balance) : null,
          toppedUp: cny?.topped_up_balance != null ? Number(cny.topped_up_balance) : null,
          granted: cny?.granted_balance != null ? Number(cny.granted_balance) : null,
          others: infos.filter((i) => i !== cny).map((i) => ({ currency: i.currency, total: Number(i.total_balance) })),
        },
      };
      return BALANCE_CACHE;
    } catch (error) {
      BALANCE_CACHE = { at: now, payload: null, error: error instanceof Error ? error.message : String(error) };
      return BALANCE_CACHE;
    }
  }

  function money(n, currency) {
    if (!Number.isFinite(n)) return '—';
    const sym = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : (currency ? currency + ' ' : '');
    return sym + n.toFixed(2);
  }

  async function opBalance(args = {}) {
    const snap = await fetchBalance(args.force === true);
    if (!snap.payload) return { ok: false, text: `查不到余额：${snap.error}` };
    const p = snap.payload;
    const lines = [
      `余额：${money(p.total, p.currency)}（充值 ${money(p.toppedUp, p.currency)} + 赠金 ${money(p.granted, p.currency)}）`,
      `账户状态：${p.available ? '可用' : '⚠️ 不可用'}`,
    ];
    if (p.others.length) lines.push('其它币种：' + p.others.map((o) => `${o.currency} ${o.total.toFixed(2)}`).join('、'));
    lines.push(`（缓存 ${Math.round((Date.now() - snap.at) / 1000)} 秒，force:true 可强制刷新）`);
    return { ok: true, text: lines.join('\n') };
  }

  // ── token 用量索引 ──────────────────────────────────────────────────────
  let DB = null;

  function db() {
    if (DB) return DB;
    const dir = path.join(home, 'usage');
    fs.mkdirSync(dir, { recursive: true });
    DB = new DatabaseSync(path.join(dir, 'usage.db'));
    DB.exec('PRAGMA journal_mode = WAL;');
    DB.exec('PRAGMA synchronous = NORMAL;');
    DB.exec('PRAGMA busy_timeout = 8000;');
    DB.exec(`
      CREATE TABLE IF NOT EXISTS calls(
        id INTEGER PRIMARY KEY,
        file TEXT,
        session TEXT NOT NULL,
        ts INTEGER NOT NULL,
        input INTEGER NOT NULL,
        output INTEGER NOT NULL,
        cache_read INTEGER NOT NULL,
        cache_write INTEGER NOT NULL,
        total INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ix_calls_ts ON calls(ts);
      CREATE INDEX IF NOT EXISTS ix_calls_session ON calls(session);
      CREATE TABLE IF NOT EXISTS files(
        path TEXT PRIMARY KEY,
        mtime INTEGER NOT NULL,
        size INTEGER NOT NULL,
        calls INTEGER NOT NULL
      );
    `);
    const cols = DB.prepare("PRAGMA table_info(calls)").all().map((c) => c.name);
    if (!cols.includes('file')) DB.exec('ALTER TABLE calls ADD COLUMN file TEXT');
    DB.exec('CREATE INDEX IF NOT EXISTS ix_calls_file ON calls(file)');
    return DB;
  }

  async function ensureDbDir() {
    await fsp.mkdir(path.join(home, 'usage'), { recursive: true });
  }

  /** 异步逐帧解码。语义与原 decodeFrames 相同（读失败/半帧返回 null）。 */
  async function decodeFrames(file) {
    let buf;
    try { buf = await fsp.readFile(file); } catch { return null; }
    const events = [];
    let i = 0;
    let frames = 0;
    let badFrames = 0;
    while ((i = buf.indexOf(ZSTD_MAGIC, i)) !== -1) {
      frames++;
      try {
        const text = (await zstdAsync(buf.subarray(i))).toString('utf8');
        for (const line of text.split('\n')) {
          if (!line) continue;
          try { events.push(JSON.parse(line)); } catch { /* 半行 */ }
        }
      } catch { badFrames++; }
      i += ZSTD_MAGIC.length;
      if ((frames & 31) === 0) await sleep0(); // 每 32 帧让出一次事件循环
    }
    if (frames > 0 && badFrames > 0) return null;
    return events;
  }

  async function sessionFiles() {
    const root = path.join(home, 'sessions');
    const out = [];
    let wsDirs = [];
    try { wsDirs = await fsp.readdir(root, { withFileTypes: true }); } catch { return out; }
    for (const ws of wsDirs) {
      if (!ws.isDirectory()) continue;
      let dirs = [];
      try { dirs = await fsp.readdir(path.join(root, ws.name), { withFileTypes: true }); } catch { continue; }
      for (const s of dirs) {
        if (!s.isDirectory()) continue;
        const file = path.join(root, ws.name, s.name, 'session.v4.jsonl.zstd');
        try { await fsp.access(file); out.push({ file, session: s.name }); } catch { /* 没有该会话日志 */ }
      }
    }
    return out;
  }

  async function indexFile(file, session) {
    const st = await fsp.stat(file);
    const known = db().prepare('SELECT mtime, size FROM files WHERE path=?').get(file);
    if (known && known.mtime === Math.floor(st.mtimeMs) && known.size === st.size) return 0;

    const events = await decodeFrames(file);
    if (events === null) return -1;

    const ins = db().prepare('INSERT INTO calls(file, session, ts, input, output, cache_read, cache_write, total) VALUES(?,?,?,?,?,?,?,?)');
    let n = 0;
    db().exec('BEGIN IMMEDIATE');
    try {
      db().prepare('DELETE FROM calls WHERE file=?').run(file);
      db().prepare('DELETE FROM calls WHERE session=? AND file IS NULL').run(session);
      for (const e of events) {
        if (e?.type !== 'assistant/message') continue;
        const u = e.data?.usage;
        if (!u) continue;
        ins.run(
          file,
          session,
          Number(e.time) || 0,
          Number(u.inputTokens) || 0,
          Number(u.outputTokens) || 0,
          Number(u.cacheReadTokens) || 0,
          Number(u.cacheWriteTokens) || 0,
          Number(u.totalTokens) || 0,
        );
        n++;
      }
      db().prepare('INSERT OR REPLACE INTO files(path, mtime, size, calls) VALUES(?,?,?,?)')
        .run(file, Math.floor(st.mtimeMs), st.size, n);
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch { /* 已经回滚 */ }
      throw error;
    }
    return n;
  }

  function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  const PRICING = {
    'deepseek-flash': {
      peak: { cacheRead: 0.04, input: 2, output: 8 },
      offpeak: { cacheRead: 0.02, input: 1, output: 4 },
    },
    'deepseek-v4-pro': {
      peak: { cacheRead: 0.3, input: 9, output: 27 },
      offpeak: { cacheRead: 0.15, input: 4.5, output: 13.5 },
    },
  };

  const PRICING_SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing';

  // ── 余额快照 ────────────────────────────────────────────────────────────
  function snapshotPath() {
    return path.join(home, 'usage', 'balance-snapshots.json');
  }

  async function loadSnapshots() {
    try {
      const raw = await fsp.readFile(snapshotPath(), 'utf8');
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list : [];
    } catch { return []; }
  }

  async function saveSnapshots(list) {
    try {
      const p = snapshotPath();
      await fsp.mkdir(path.dirname(p), { recursive: true });
      const trimmed = list.slice(-500);
      await fsp.writeFile(p, JSON.stringify(trimmed), 'utf8');
    } catch { /* 写不进去不影响主流程 */ }
  }

  async function recordSnapshot(total, at = Date.now()) {
    if (total == null || !Number.isFinite(total)) return loadSnapshots();
    const list = await loadSnapshots();
    const last = list[list.length - 1];
    if (last && at - Number(last.at) < 60000 && Number(last.total) === total) return list;
    list.push({ at, total });
    await saveSnapshots(list);
    return list;
  }

  function baselineFor(list, since) {
    const inRange = list.filter((s) => Number(s.at) >= since);
    return inRange.length ? inRange[0] : null;
  }

  function isPeakTime(ts) {
    const d = new Date(ts + 8 * 3600 * 1000);
    const day = d.getUTCDay();
    if (day === 0 || day === 6) return false;
    const h = d.getUTCHours();
    return (h >= 9 && h < 12) || (h >= 14 && h < 18);
  }

  function pricingFor(model) {
    const key = String(model || 'deepseek-flash');
    return PRICING[key] ?? null;
  }

  function costOf(usage, price) {
    const MILLION = 1e6;
    return (usage.input / MILLION) * price.input
      + (usage.cacheRead / MILLION) * price.cacheRead
      + (usage.output / MILLION) * price.output;
  }

  async function opUsage(args = {}, sessionId = '') {
    const scope = String(args.scope ?? 'today');
    let days = 7;
    if (args.days !== undefined && args.days !== null) {
      const parsed = Number(args.days);
      if (!Number.isFinite(parsed)) return { ok: false, text: `days 必须是数字（收到 ${JSON.stringify(args.days)}）` };
      if (parsed < 1) return { ok: false, text: `days 必须 ≥ 1（收到 ${parsed}）` };
      days = Math.min(parsed, 36500);
    }
    let since = 0;
    let until = Date.now();

    if (scope === 'today') since = startOfToday();
    else if (scope === 'days') since = Date.now() - days * 86400000;
    else if (scope === 'session') since = 0;
    else if (scope === 'all') since = 0;
    else return { ok: false, text: 'scope 只能是 today / days / session / all' };

    await ensureDbDir();
    const files = await sessionFiles();
    let scanned = 0;
    let sliceStart = Date.now();
    for (const f of files) {
      try {
        const st = await fsp.stat(f.file);
        if (since > 0 && Math.floor(st.mtimeMs) < since) continue;
        if ((await indexFile(f.file, f.session)) > 0) scanned++;
      } catch { /* 单个文件失败不影响整体 */ }
      if (Date.now() - sliceStart > 40) { await sleep0(); sliceStart = Date.now(); }
    }

    const where = [];
    const params = [];
    if (scope === 'session') { where.push('session = ?'); params.push(String(sessionId || 'session-')); }
    if (since > 0) { where.push('ts >= ?'); params.push(since); }
    if (until > 0) { where.push('ts <= ?'); params.push(until); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    let row;
    try {
      row = db().prepare(`
        SELECT COUNT(*) AS calls,
               COALESCE(SUM(input),0) AS input,
               COALESCE(SUM(output),0) AS output,
               COALESCE(SUM(cache_read),0) AS cacheRead,
               COALESCE(SUM(cache_write),0) AS cacheWrite,
               COALESCE(SUM(total),0) AS total
        FROM calls ${whereSql}`).get(...params);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/locked|busy/i.test(msg)) return { ok: false, text: '用量库正被另一个进程写入（锁超时），稍后重试即可。' };
      return { ok: false, text: `查询用量失败：${msg}` };
    }

    const scopeLabel = scope === 'today' ? '今天'
      : scope === 'days' ? `最近 ${days} 天`
        : scope === 'session' ? '本会话' : '全部历史';
    const fmt = (n) => n.toLocaleString('zh-CN');
    const lines = [
      `${scopeLabel}：${fmt(row.total)} tokens（${row.calls} 次模型调用）`,
      `  输入 ${fmt(row.input)} · 输出 ${fmt(row.output)} · 缓存命中 ${fmt(row.cacheRead)} · 缓存写入 ${fmt(row.cacheWrite)}`,
      `（本轮重解了 ${scanned} 个会话文件）`,
    ];
    if (row.calls === 0) lines.push('提示：索引可能还没建，先调 usage_reindex 跑一次全量。');
    return { ok: true, text: lines.join('\n') };
  }

  async function opCost(args = {}, sessionId = '') {
    const scope = String(args.scope ?? 'today');
    const model = String(args.model ?? 'deepseek-flash');
    const price = pricingFor(model);
    if (!price) {
      return { ok: false, text: `未知模型 ${model}，可选：${Object.keys(PRICING).join(' / ')}` };
    }

    let since = 0;
    let until = Date.now();
    if (scope === 'today') since = startOfToday();
    else if (scope === 'all') since = 0;
    else if (scope === 'session') since = 0;
    else return { ok: false, text: 'scope 只能是 session / today / all' };

    const before = await fetchBalance(false);
    let realText = '';
    if (before.payload && before.payload.total != null) {
      const list = await recordSnapshot(before.payload.total, before.at);
      const base = baselineFor(list, since === 0 ? 0 : since);
      if (base && base !== list[list.length - 1]) {
        const delta = Number(base.total) - Number(before.payload.total);
        realText = `  自 ${new Date(Number(base.at)).toLocaleString('zh-CN')} 起的余额差值：¥${delta.toFixed(2)}（未覆盖更早时段）`
          + `（基线 ${new Date(Number(base.at)).toLocaleString('zh-CN')} ¥${Number(base.total).toFixed(2)} → 现在 ¥${Number(before.payload.total).toFixed(2)}）`;
      } else if (list.length <= 1) {
        realText = '  真实花费：还没基线。这次已记下当前余额，下次再查就能给出差值。';
      } else {
        realText = `  真实花费：本次范围内只有一条余额观测（¥${Number(before.payload.total).toFixed(2)}），多查几次就能算出差值。`;
      }
    } else {
      realText = '  真实花费：取不到余额（' + (before.error || '未知原因') + '）';
    }

    await ensureDbDir();
    const files = await sessionFiles();
    let sliceStart = Date.now();
    for (const f of files) {
      try {
        const st = await fsp.stat(f.file);
        if (since > 0 && Math.floor(st.mtimeMs) < since) continue;
        await indexFile(f.file, f.session);
      } catch { /* 单个文件失败不影响整体 */ }
      if (Date.now() - sliceStart > 40) { await sleep0(); sliceStart = Date.now(); }
    }

    const where = [];
    const params = [];
    if (scope === 'session') { where.push('session = ?'); params.push(String(sessionId || 'session-')); }
    if (since > 0) { where.push('ts >= ?'); params.push(since); }
    if (until > 0) { where.push('ts <= ?'); params.push(until); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

    let rows;
    try {
      rows = db().prepare(
        `SELECT ts, input, output, cache_read AS cacheRead FROM calls ${whereSql} ORDER BY ts`
      ).all(...params);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/locked|busy/i.test(msg)) return { ok: false, text: '用量库正被另一个进程写入（锁超时），稍后重试即可。' };
      return { ok: false, text: `查询用量失败：${msg}` };
    }

    const peakU = { input: 0, output: 0, cacheRead: 0 };
    const offU = { input: 0, output: 0, cacheRead: 0 };
    for (const r of rows) {
      const bucket = isPeakTime(Number(r.ts)) ? peakU : offU;
      bucket.input += Number(r.input) || 0;
      bucket.output += Number(r.output) || 0;
      bucket.cacheRead += Number(r.cacheRead) || 0;
    }

    const peakCost = costOf(peakU, price.peak);
    const offCost = costOf(offU, price.offpeak);
    const total = peakCost + offCost;

    const scopeLabel = scope === 'session' ? '本会话'
      : scope === 'today' ? '今天' : '全部历史';
    const fmt = (n) => n.toLocaleString('zh-CN');
    const money2 = (n) => '¥' + n.toFixed(4);
    const tok = (u) => `输入 ${fmt(u.input)} · 输出 ${fmt(u.output)} · 缓存命中 ${fmt(u.cacheRead)}`;

    const sum = {
      input: peakU.input + offU.input,
      output: peakU.output + offU.output,
      cacheRead: peakU.cacheRead + offU.cacheRead,
    };

    const lines = [
      `${scopeLabel} token 结构（${model}）：`,
      `  覆盖时间：${rows.length ? new Date(Number(rows[0].ts)).toLocaleString('zh-CN') : '-'}`
        + ` → ${rows.length ? new Date(Number(rows[rows.length - 1].ts)).toLocaleString('zh-CN') : '-'}`,
      `  估计费用 ${money2(total)}`,
      `  高峰时段 ${money2(peakCost)}（${tok(peakU)}）`,
      `  空闲时段 ${money2(offCost)}（${tok(offU)}）`,
      `  合计 tokens：${fmt(sum.input + sum.output + sum.cacheRead)}（${rows.length} 次调用）`,
      `  单价（元/百万 tokens）：缓存命中 ${price.peak.cacheRead}/${price.offpeak.cacheRead} · `
        + `输入 ${price.peak.input}/${price.offpeak.input} · 输出 ${price.peak.output}/${price.offpeak.output}（高峰/空闲）`,
      `  价格来源：${PRICING_SOURCE}（法定节假日按工作日计，属已知偏差）`,
      '',
      `对账参考（余额差值，最接近真实扣费）：`,
      realText,
    ];
    if (rows.length === 0) lines.push('提示：范围内没有调用记录，先调 usage_reindex 建索引。');
    return { ok: true, text: lines.join('\n') };
  }

  async function opReindex(args = {}) {
    const maxFiles = Number.isFinite(args.maxFiles) ? Number(args.maxFiles) : 0;
    const started = Date.now();
    await ensureDbDir();
    const files = await sessionFiles();
    const list = maxFiles > 0 ? files.slice(0, maxFiles) : files;
    let calls = 0, done = 0, failed = 0;
    let sliceStart = Date.now();
    for (const f of list) {
      try { calls += await indexFile(f.file, f.session); done++; } catch { failed++; }
      if (Date.now() - sliceStart > 40) { await sleep0(); sliceStart = Date.now(); }
    }
    const total = db().prepare('SELECT COALESCE(SUM(total),0) AS t, COUNT(*) AS c FROM calls').get();
    return {
      ok: true,
      text: `扫描 ${done} 个会话（失败 ${failed}），新增 ${calls} 次调用记录\n`
        + `库里共 ${total.c} 次调用 / ${total.t.toLocaleString('zh-CN')} tokens，用时 ${((Date.now() - started) / 1000).toFixed(1)}s`,
    };
  }

  return { opBalance, opUsage, opCost, opReindex, db, decodeFrames, sessionFiles };
}
