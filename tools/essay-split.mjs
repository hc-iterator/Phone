/**
 * 作文切分器 v1：把 最终\作文NN.md 切成"真篇目"。
 *
 * 背景（2026-12-05 发现）：
 *  - 33 个 md 里有 2 个文件各含 2 篇（一页拍了两篇），真实篇数 = 35；
 *  - 标题确实存在，但有的被"## 20（8 分）｜1 分（满分 6 分）"这类分数行挡在前面；
 *  - 生成器按"一文件一篇"处理，于是标题丢了、多出来的篇目没有独立分页。
 *
 * 规则：
 *  1. 丢掉 `# 作文NN`、`> …` 元信息、`---`、空行；
 *  2. 分数行（`## 20（8 分）…`、`（试卷第 20 题，6 分/满分 6 分）`、`（作文题，55 分/满分 60 分）`）
 *     视为**篇目分隔标记**，本身不进正文；
 *  3. 分隔标记之后的第一行若 ≤20 字且不含「。」→ 当标题；否则标题留空（不猜）；
 *  4. 其余行为正文段落。
 *
 * 输出：JSON 数组，每项 { source, seq, title, score, paragraphs[] }
 * 用法：node tools/essay-split.mjs <最终目录> [输出json]
 */

import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const outFile = process.argv[3] || path.join(dir, '_切分结果.json');
if (!dir) { console.error('用法: node tools/essay-split.mjs <最终目录> [输出json]'); process.exit(2); }

const SCORE_LINE = [
  /^#*\s*\d{1,2}\s*[（(]\s*\d+\s*分\s*[）)]/,          // ## 20（8 分）｜1 分（满分 6 分）
  /^[（(]\s*试卷第\s*\d+\s*题/,                         // （试卷第 20 题，6 分/满分 6 分）
  /^[（(]\s*作文题/,                                     // （作文题，55 分/满分 60 分）
];
const isScore = (s) => SCORE_LINE.some((re) => re.test(s));

const files = fs.readdirSync(dir).filter((f) => /^作文\d+\.md$/.test(f)).sort();
const essays = [];

for (const f of files) {
  const raw = fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/);
  const clean = [];
  for (const l of raw) {
    const t = l.trim();
    if (!t) continue;
    if (/^#\s*作文\d+/.test(t)) continue;      // 文件头
    if (/^>/.test(t)) continue;                 // 元信息
    if (/^-{3,}$/.test(t)) continue;            // 分隔线
    clean.push(t);
  }

  // 按分数行切段
  let sections = [];
  let cur = { score: '', lines: [] };
  for (const t of clean) {
    if (isScore(t)) {
      if (cur.lines.length) sections.push(cur);
      cur = { score: t.replace(/^#+\s*/, ''), lines: [] };
    } else {
      cur.lines.push(t);
    }
  }
  if (cur.lines.length) sections.push(cur);
  if (!sections.length) sections = [{ score: '', lines: clean }];

  sections.forEach((sec, i) => {
    const lines = [...sec.lines];
    let title = '';
    const first = lines[0] || '';
    const bad = /^##/.test(first) || /^——/.test(first) || /^[（(]/.test(first);
    if (first.length <= 20 && !first.includes('。') && !bad) {
      title = first.replace(/^#+\s*/, '').trim();
      lines.shift();
    }
    // 保险：若标题行带了 ## 前缀
    else if (/^##\s+/.test(first)) {
      const t = first.replace(/^##\s+/, '').trim();
      if (t.length <= 20 && !t.includes('。')) { title = t; lines.shift(); }
    }
    const paragraphs = lines.filter((x) => x && !/^#/.test(x));
    essays.push({
      source: f,
      seq: essays.length + 1,
      title,
      score: sec.score,
      paragraphs,
    });
  });
}

const missing = essays.filter((e) => !e.title);
fs.writeFileSync(outFile, JSON.stringify(essays, null, 2), 'utf8');

console.log(`文件 ${files.length} 个 → 切出 ${essays.length} 篇`);
console.log(`有标题 ${essays.length - missing.length} 篇，无标题 ${missing.length} 篇`);
if (missing.length) missing.forEach((e) => console.log(`  无标题: ${e.source} 第${e.seq}篇 score="${e.score}" 首段="${(e.paragraphs[0] || '').slice(0, 30)}"`));
console.log(`输出: ${outFile}`);
