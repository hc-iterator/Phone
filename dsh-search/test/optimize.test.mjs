// 2026-12-31 优化测试：BPE 新实现与旧实现结果一致；reindex 进度/取消/增量/事务正常。
// 全部用临时 DSH_HOME；词表从真实 DSH_HOME 复制（没有就跳过相关用例）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-search-opt-'));
process.env.DSH_HOME = tmp;
fs.mkdirSync(path.join(tmp, 'search'), { recursive: true });
const realTok = 'C:/固态盘秘钥/.dsh/search/tokenizer.json';
const hasTok = fs.existsSync(realTok);
if (hasTok) fs.copyFileSync(realTok, path.join(tmp, 'search', 'tokenizer.json'));

const { __test, __ops } = await import('../index.js');
const { tokenize, loadTokenizer, indexFile, openDb, search, allSessionFiles } = __test;

// ── 旧实现（原样复制，仅作对照）────────────────────────────────────────────
function oldTokenize(text) {
  const { ranks, byteToUni } = loadTokenizer();
  const out = [];
  const parts = text.match(/[\u4e00-\u9fff\u3040-\u30ff]+|\p{N}{1,3}|[^\s\u4e00-\u9fff\u3040-\u30ff\p{N}]+|\s+/gu) || [];
  for (const part of parts) {
    if (!/[\p{L}\p{N}]/u.test(part)) continue;
    let s = '';
    for (const b of Buffer.from(part, 'utf8')) s += byteToUni.get(b);
    let syms = Array.from(s);
    while (syms.length > 1) {
      let best = Infinity, at = -1;
      for (let i = 0; i < syms.length - 1; i++) {
        const r = ranks.get(syms[i] + ' ' + syms[i + 1]);
        if (r !== undefined && r < best) { best = r; at = i; }
      }
      if (at < 0) break;
      syms = syms.slice(0, at).concat([syms[at] + syms[at + 1]], syms.slice(at + 2));
    }
    for (const sym of syms) out.push(sym);
  }
  return out;
}

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + '  ' + String(detail).slice(0, 300)); }
};

if (hasTok) {
  const samples = [
    '我国社会主要矛盾是人民日益增长的美好生活需要和不平衡不充分的发展之间的矛盾。',
    'dsh-search reindex 2026-12-31 optimization test: tokenize O(n log n) vs O(n²)',
    'ClawsGO WebSocket terminal 波特率 烧写 固件 Ω≈ç√∫˜µ≤≥÷',
    'mixed 中文English数字12345符号!@#$%^&*()[]{}<>?/\\|`~',
    '',
  ];
  for (const s of samples) {
    const a = tokenize(s), b = oldTokenize(s);
    ok('BPE 等价: ' + s.slice(0, 18), JSON.stringify(a) === JSON.stringify(b), `${a.length} vs ${b.length}`);
  }
  // 随机拼字再比 20 组
  const alphabet = '我的是了不在人有这上中到下个大来去说时和国地到，。！？abcXYZ0123456789';
  let same = true; let firstBad = '';
  for (let k = 0; k < 20 && same; k++) {
    let s = ''; const len = 20 + Math.floor(Math.random() * 160);
    for (let i = 0; i < len; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
    const a = tokenize(s), b = oldTokenize(s);
    if (JSON.stringify(a) !== JSON.stringify(b)) { same = false; firstBad = s; }
  }
  ok('BPE 等价（20 组随机串）', same, firstBad.slice(0, 120));
} else {
  console.log('SKIP BPE 等价：无 tokenizer.json');
}

// ── reindex：临时 DSH_HOME 里造 3 个会话文件 ─────────────────────────────────
function mkSession(id, text) {
  const dir = path.join(tmp, 'sessions', 'ws1', 'session-' + id);
  fs.mkdirSync(dir, { recursive: true });
  const frames = [
    zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', version: 4, id }) + '\n')),
    zstdCompressSync(Buffer.from(JSON.stringify({ type: 'user/message', time: Date.now(), data: { content: [{ type: 'text', text }] } }) + '\n')),
  ];
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(frames));
}
mkSession('a1', '测试消息：我国社会主要矛盾 12345');
mkSession('b2', 'hello world tokenize optimization 你好世界');
mkSession('c3', '第三个会话 c3 内容：波特率烧写');

const r1 = await __ops.reindex(null, {}, { onProgress: () => {}, isCancelled: () => false });
ok('reindex 处理 3 个文件', r1.ok && r1.done === 3 && r1.redone === 3, JSON.stringify(r1));
ok('reindex docs>0', r1.docs > 0, r1.docs);
ok('reindex 结果含 remaining', r1.remaining === 0, r1.remaining);

const r2 = await __ops.reindex(null, {}, { onProgress: () => {}, isCancelled: () => false });
ok('二次 reindex 全跳过（增量）', r2.skipped === 3 && r2.redone === 0, JSON.stringify(r2));

let progressCount = 0;
const r3 = await __ops.reindex(null, {}, { onProgress: () => { progressCount++; }, isCancelled: () => false });
ok('进度回调被调用', progressCount >= 3, progressCount);

// 取消：第一次进度回调后要求取消 → 应提前停
let calls = 0;
const r4 = await __ops.reindex(null, {}, { onProgress: () => { calls++; }, isCancelled: () => true });
ok('取消生效（done=0, cancelled=true）', r4.cancelled === true && r4.done === 0, JSON.stringify(r4));

// batchSize：只重做 1 个（先改两个文件，确保重做 1 个之后还有 remaining）
mkSession('d4', '新加的会话 d4');
mkSession('e5', '新加的会话 e5 还有一个');
const r5 = await __ops.reindex(null, { batchSize: 1 }, { onProgress: () => {}, isCancelled: () => false });
ok('batchSize=1 只重做 1 个并返回 remaining', r5.redone === 1 && r5.remaining > 0, JSON.stringify(r5));

// 事务后可正常读回
const db = openDb();
try {
  const n = db.prepare('SELECT COUNT(*) AS n FROM docs').get().n;
  ok('库里 docs 可读', n > 0, n);
  const s = search(db, '波特率', 5);
  ok('搜索 波特率 有命中', s.rows.length > 0, s.rows.length);
} finally { db.close(); }

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
