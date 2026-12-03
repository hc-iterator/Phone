#!/usr/bin/env node
/**
 * 手稿 → 事实库 抽取器
 *
 * 作用：把 DeepSeekCode/docs/手稿 下的转写稿，抽成 projectdb 能吃的 JSONL。
 *     每条事实 = { subject, attribute, value, source, confidence }
 *
 * 用法：
 *   node tools/manuscript-facts.mjs                 # 只生成 JSONL（预览）
 *   node tools/manuscript-facts.mjs --out x.jsonl   # 指定输出
 *   node tools/manuscript-facts.mjs --apply         # 生成并直接导入 projectdb
 *
 * 设计要点（对应手稿辛页）：
 *   - 每条事实必须带 **日期 + 版面 + 原句 + 出处行号**，可回溯；
 *   - subject 用 `手稿/<日期>/<版面>`，attribute 用句子前若干字，value 存原句；
 *   - 幂等：同 subject+attribute 同 value 时，projectdb 侧会判“未变”；
 *   - 不抽“红章已过时”的时效数据（价格/回本数字），只抽约束与结论。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MS_DIR = path.join(ROOT, 'DeepSeekCode', 'docs', '手稿');
const DB_CLI = path.join(ROOT, 'dsh-plugins', 'dsh-projectdb', 'index.js');

// 这些词出现，说明是“结论/约束/决定”，值得入库
const KEEP = ['必须', '不得', '不许', '禁止', '应当', '只能', '一律', '默认',
  '决定', '改为', '取代', '作废', '优先', '原则', '约束', '失败',
  '墓碑', '换出', '卡片', '卡', '门禁', '熔断', '预算', '状态机', '归档', '指针'];

// 纯时效数据（价格/算力/回本），按用户裁定不入库
const DROP = [/元\/百万/, /回本/, /token 价格/i, /缓存 0\.0\d/, /输出 4/];

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : path.join(ROOT, 'debug_logs', 'manuscript-facts.jsonl');
const apply = args.includes('--apply');

function listTranscripts(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTranscripts(p));
    else if (/.md$/i.test(entry.name) && /(转写|转录)/i.test(entry.name) && !/README/i.test(entry.name)) out.push(p);
  }
  return out;
}

function pageTag(file, lines) {
  // 目录名形如 2026-12-02-记忆层级与插件完善
  const dirName = path.basename(path.dirname(file));
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(dirName);
  const date = m ? m[1] : '未知日期';
  // 版面：找文件里最近的 “## 甲/乙/丙 …” 标题
  let page = path.basename(file, '.md');
  for (let i = lines.length - 1; i >= 0; i--) {
    const h = /^##\s*(P\d+|[甲乙丙丁戊己庚辛壬癸])/.exec(lines[i]);
    if (h) { page = h[1]; break; }
  }
  return { date, page };
}

function clean(text) {
  return text
    .replace(/^\s*[-*>]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/〔[^〕]*〕/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const records = [];
const seen = new Set();

for (const file of listTranscripts(MS_DIR)) {
  const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');

  let page = null;
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i];
    const h = /^##\s*(P\d+|[甲乙丙丁戊己庚辛壬癸])\s*[·、.]?\s*(.*)$/.exec(line);
    if (h) { page = h[1]; continue; }

    const text = clean(line);
    if (text.length < 12 || text.length > 220) continue;      // 太短没信息，太长是段落
    if (/^(#|用法|参考|原则|来源)/.test(text)) continue;
    if (!KEEP.some((k) => text.includes(k))) continue;         // 不含约束类关键词就跳过
    if (DROP.some((re) => re.test(text))) continue;            // 时效数据丢弃

    const dirName = path.basename(path.dirname(file));
    const dm = /^(\d{4}-\d{2}-\d{2})/.exec(dirName);
    const date = dm ? dm[1] : '未知日期';
    const pg = page || path.basename(file, '.md');

    const subject = `手稿/${date}/${pg}`;
    const attribute = text.slice(0, 24);
    const key = subject + '|' + attribute;
    if (seen.has(key)) continue;
    seen.add(key);

    records.push({
      subject,
      attribute,
      value: text,
      source: `${rel}:${i + 1}`,
      confidence: '高',
    });
  }
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

console.log(`抽取完成：${records.length} 条 → ${path.relative(ROOT, outFile)}`);
const byDate = {};
for (const r of records) {
  const d = r.subject.split('/')[1];
  byDate[d] = (byDate[d] || 0) + 1;
}
for (const d of Object.keys(byDate).sort()) console.log(`  ${d}: ${byDate[d]} 条`);

if (apply) {
  console.log('\n导入 projectdb …');
  const out = execFileSync(process.execPath, [DB_CLI, '--import', outFile], { encoding: 'utf8' });
  console.log(out.trim());
}
