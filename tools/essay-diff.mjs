#!/usr/bin/env node
/**
 * 作文转写交叉比对
 *
 * 用法：
 *   node tools/essay-diff.mjs                       # 自动扫描 text/<读者>/ 两两对比
 *   node tools/essay-diff.mjs --one 作文01           # 只看某一篇
 *
 * 输出：每篇一行结论（一致 / 轻微差异 / 需复核），差异大的列前 3 处不同。
 * 判定：字数差 ≤5% 且句子集合重合 ≥95% → 一致；≤15% → 轻微；否则需复核。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TEXT = path.join(ROOT, 'docs', '作文素材', '2026届优秀作文范例', 'text');

function body(file) {
  const raw = fs.readFileSync(file, 'utf8');
  // 去掉 front-matter 引用行与「## 看不清」之后的内容
  let s = raw.replace(/^#.*$/m, '');
  s = s.split(/^##\s*看不清/m)[0];
  s = s.replace(/^>.*$/gm, '');
  return s.replace(/\s+/g, '').trim();
}

function sentences(text) {
  return text.split(/[。！？；!?;]/).map((x) => x.trim()).filter((x) => x.length >= 6);
}

function bigrams(s) {
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

function jaccardish(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.min(A.size, B.size); // 以较短一方为分母，衡量"覆盖"
}

const one = process.argv.includes('--one') ? process.argv[process.argv.indexOf('--one') + 1] : null;

const readers = fs.readdirSync(TEXT).filter((d) => fs.statSync(path.join(TEXT, d)).isDirectory());
const map = new Map(); // 作文NN → [{reader, file, body}]

for (const r of readers) {
  const dir = path.join(TEXT, r);
  for (const f of fs.readdirSync(dir)) {
    if (!/^作文\d+\.md$/.test(f)) continue;
    const key = f.replace('.md', '');
    if (one && key !== one) continue;
    const b = body(path.join(dir, f));
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ reader: r, file: path.join(dir, f), body: b });
  }
}

const keys = [...map.keys()].sort();
let same = 0, slight = 0, need = 0, single = 0;
const rows = [];

for (const k of keys) {
  const list = map.get(k);
  if (list.length < 2) { single++; rows.push({ 篇: k, 份数: list.length, 结论: '仅一份', 差异: '-' }); continue; }

  // 两两比（多于两份时取最长与最短）
  const sorted = [...list].sort((a, b) => b.body.length - a.body.length);
  const a = sorted[0], b = sorted[sorted.length - 1];
  const lenDiff = Math.abs(a.body.length - b.body.length) / Math.max(a.body.length, b.body.length);
  const sim = jaccardish(a.body, b.body);

  let verdict;
  if (lenDiff <= 0.03 && sim >= 0.92) { verdict = '一致'; same++; }
  else if (lenDiff <= 0.08 && sim >= 0.85) { verdict = '轻微差异'; slight++; }
  else { verdict = '需复核'; need++; }

  // 找出短那份里、长那份没有的句子（漏句线索）
  const A = new Set(sentences(a.body));
  const missing = sentences(b.body).filter((s) => !A.has(s)).slice(0, 3);

  rows.push({
    篇: k,
    份数: list.length,
    结论: verdict,
    差异: `${(lenDiff * 100).toFixed(1)}% / 重合 ${(sim * 100).toFixed(0)}%`,
    对比: `${a.reader}(${a.body.length}字) vs ${b.reader}(${b.body.length}字)`,
    漏句: missing.join(' | ').slice(0, 120) || '-',
  });
}

console.log('篇    份 结论       差异                     对比');
for (const r of rows) {
  console.log(`${r.篇}  ${r.份数}  ${String(r.结论).padEnd(8)}  ${String(r.差异).padEnd(22)}  ${r.对比 || ''}`);
  if (r.漏句 && r.漏句 !== '-' && r.结论 !== '一致') console.log(`      └ 短份缺: ${r.漏句}`);
}
console.log(`\n合计 ${rows.length} 篇：一致 ${same} · 轻微 ${slight} · 需复核 ${need} · 仅一份 ${single}`);
