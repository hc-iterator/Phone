#!/usr/bin/env node
/**
 * 打通校验：任务卡 ←→ 手稿事实库
 *
 * 用途：任务卡（task-memory / task-manage 的卡）里若引用了手稿事实，
 *      这些 fact key 必须在 projectdb 里真实存在，否则卡不算完成。
 *
 * 约定（写进卡片 keyFacts 或 pointers）：
 *   proj:手稿/2026-12-02/丙        ← subject 精确匹配
 *   proj:#墓碑                     ← 关键词检索（命中任意一条即算通过）
 *
 * 用法：
 *   node tools/check-card-facts.mjs <卡片 JSON 文件或目录>
 *   node tools/check-card-facts.mjs --inline "proj:手稿/2026-12-02/丙,proj:#墓碑"
 *
 * 退出码：0 全通过 / 1 有缺失
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DB_CLI = path.join(ROOT, 'dsh-plugins', 'dsh-projectdb', 'index.js');

const args = process.argv.slice(2);
const inlineIdx = args.indexOf('--inline');
let targets = [];

if (inlineIdx >= 0) {
  targets = String(args[inlineIdx + 1] || '').split(',').map((s) => s.trim()).filter(Boolean);
} else if (args.length) {
  for (const p of args) {
    const abs = path.resolve(p);
    if (!fs.existsSync(abs)) { console.error(`找不到: ${p}`); continue; }
    const files = fs.statSync(abs).isDirectory()
      ? fs.readdirSync(abs).filter((f) => f.endsWith('.json')).map((f) => path.join(abs, f))
      : [abs];
    for (const f of files) {
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        // 兼容两种存法：单张卡对象；或 { version, tasks: { id: card } } 容器
        const cards = [];
        if (j && typeof j === 'object' && j.tasks && typeof j.tasks === 'object' && !Array.isArray(j.tasks)) {
          for (const v of Object.values(j.tasks)) if (v && typeof v === 'object') cards.push(v);
        } else {
          cards.push(j);
        }
        for (const card of cards) {
          const bag = [];
          if (Array.isArray(card.keyFacts)) bag.push(...card.keyFacts);
          if (Array.isArray(card.checks)) bag.push(...card.checks);
          if (Array.isArray(card.steps)) bag.push(...card.steps);
          if (Array.isArray(card.card?.keyFacts)) bag.push(...card.card.keyFacts);
          if (Array.isArray(card.card?.checks)) bag.push(...card.card.checks);
          if (Array.isArray(card.card?.pointers)) bag.push(...card.card.pointers.map((x) => (typeof x === 'string' ? x : x.ref || x.path || '')));
          if (Array.isArray(card.pointers)) bag.push(...card.pointers.map((x) => (typeof x === 'string' ? x : x.ref || x.path || '')));
          targets.push(...bag.filter((s) => typeof s === 'string'));
        }
      } catch (e) { console.error(`解析失败 ${f}: ${e.message}`); }
    }
  }
}

const projRefs = targets.filter((t) => t.startsWith('proj:')).map((t) => t.slice(5).trim());
if (!projRefs.length) {
  console.log('没有 proj: 引用，跳过');
  process.exit(0);
}

let fail = 0;
for (const ref of projRefs) {
  const isKeyword = ref.startsWith('#');
  const q = isKeyword ? ref.slice(1) : ref;
  let out = '';
  try {
    out = execFileSync(process.execPath, [DB_CLI, '--search', q], { encoding: 'utf8', timeout: 30000 });
  } catch (e) {
    console.log(`❌ ${ref} → 查询失败: ${e.message}`);
    fail++;
    continue;
  }
  const hit = /命中\s*(\d+)\s*条/.exec(out);
  const n = hit ? Number(hit[1]) : 0;
  if (n > 0) {
    console.log(`✅ ${ref} → 命中 ${n} 条`);
  } else {
    console.log(`❌ ${ref} → 库里查不到`);
    fail++;
  }
}

console.log(fail ? `\n未通过：${fail} 条缺失` : '\n全部通过');
process.exit(fail ? 1 : 0);
