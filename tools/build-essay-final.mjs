#!/usr/bin/env node
/**
 * 生成作文最终稿：每篇从多份转写里挑一份较优的，输出到 最终/，并写 INDEX.md。
 *
 * 择优规则（可核对、不玄学）：
 *   1) 〔字迹不清〕标记少者优先；
 *   2) 其次正文长者优先（漏句概率低）；
 *   3) 仍相同 → 取读者名排序靠前者（稳定可复现）。
 *
 * 已知人工裁决（写死，来自原图核对）：
 *   作文01 → 取 High3（High2 有「田字/刀痕/印山河」三处错认）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(ROOT, 'docs', '作文素材', '2026届优秀作文范例');
const TEXT = path.join(BASE, 'text');
const OUT = path.join(BASE, '最终');

const FIXED = { 作文01: 'High3' }; // 人工核对过

function readBody(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const noHead = raw.replace(/^#[^\n]*\n/, '').replace(/^>[^\n]*\n/gm, '');
  return noHead.split(/^##\s*看不清/m)[0].trim();
}

function score(file, body) {
  const raw = fs.readFileSync(file, 'utf8');
  const unclear = (raw.match(/〔字迹不清〕/g) || []).length;
  return { unclear, len: (body || '').replace(/\s+/g, '').length };
}

fs.mkdirSync(OUT, { recursive: true });

const readers = fs.readdirSync(TEXT).filter((d) => fs.statSync(path.join(TEXT, d)).isDirectory());
const byKey = new Map();
for (const r of readers) {
  for (const f of fs.readdirSync(path.join(TEXT, r))) {
    if (!/^作文\d+\.md$/.test(f)) continue;
    const key = f.replace('.md', '');
    const file = path.join(TEXT, r, f);
    if (!byKey.has(key)) byKey.set(key, []);
    const b = readBody(file);
    byKey.get(key).push({ reader: r, file, body: b, ...score(file, b) });
  }
}

const rows = [];
for (const key of [...byKey.keys()].sort()) {
  const list = byKey.get(key);
  let pick;
  if (FIXED[key]) {
    pick = list.find((x) => x.reader === FIXED[key]) || list[0];
  } else {
    pick = [...list].sort((a, b) => (a.unclear - b.unclear) || (b.len - a.len) || a.reader.localeCompare(b.reader))[0];
  }
  const dest = path.join(OUT, key + '.md');
  const others = list.filter((x) => x !== pick).map((x) => `${x.reader}(${x.len}字,${x.unclear}处不清)`).join('；');
  const md = `# ${key}

> 转写者：${pick.reader} ｜ 正文字数：${pick.len} ｜ 不清标记：${pick.unclear} 处
> 另一份：${others || '无'} ｜ 汇总脚本：tools/build-essay-final.mjs

${pick.body}
`;
  fs.writeFileSync(dest, md, 'utf8');
  rows.push({ 篇: key, 采用: pick.reader, 字数: pick.len, 不清: pick.unclear, 另一份: others || '-' });
}

const idx = ['# 2026 届优秀作文范例 · 转写最终稿', '',
  `> 共 ${rows.length} 篇 ｜ 生成时间 ${new Date().toISOString().slice(0, 19)} ｜ 每篇由两人独立转写、交叉比对后择优`,
  '', '| 篇 | 采用 | 字数 | 不清处 | 另一份 |', '|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.篇} | ${r.采用} | ${r.字数} | ${r.不清} | ${r.另一份} |`), ''].join('\n');
fs.writeFileSync(path.join(OUT, 'INDEX.md'), idx, 'utf8');

console.log(`已生成 ${rows.length} 篇 → ${path.relative(ROOT, OUT)}`);
console.log(idx.split('\n').slice(0, 8).join('\n'));
