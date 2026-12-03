/**
 * 修复会话文件：给「reasoning 文本为空/缺失」的 assistant 消息补上占位文本。
 *
 * 背景：思考模式下 DeepSeek 要求回传的每条 assistant 消息都带 reasoning_content；
 *      字段缺失会导致整份请求 400（界面上显示成 TRANSPORT）。
 *
 * 用法：node tools/repair-session-reasoning.mjs <session.v4.jsonl.zstd> [--apply]
 *      不带 --apply 只统计。改前自动备份 .bak-<时间戳>。
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

const file = process.argv[2];
const apply = process.argv.includes('--apply');
if (!file) { console.error('用法: node tools/repair-session-reasoning.mjs <session.v4.jsonl.zstd> [--apply]'); process.exit(2); }

const PLACEHOLDER = '（原推理内容为空，由修复脚本补占位，不影响正文）';

// ── 1. 找出所有 zstd 帧的起点
const raw = fs.readFileSync(file);
const offsets = [];
for (let i = 0; i + 4 <= raw.length; i++) {
  if (raw[i] === 0x28 && raw[i + 1] === 0xB5 && raw[i + 2] === 0x2F && raw[i + 3] === 0xFD) offsets.push(i);
}

// ── 2. 逐起点尝试解压（帧是独立的，从帧头解开即可）
const frames = [];
const seenText = new Set();
for (const off of offsets) {
  try {
    const text = zlib.zstdDecompressSync(raw.subarray(off)).toString('utf8');
    if (seenText.has(text)) continue;   // 同一帧被多次命中时去重
    seenText.add(text);
    frames.push(text);
  } catch { /* 非帧头或校验失败，跳过 */ }
}
console.log(`可解压帧 ${frames.length} 个 · 文件 ${(raw.length / 1048576).toFixed(1)} MB`);

// ── 3. 逐帧修补
function repair(text) {
  const lines = text.split('\n');
  let changed = 0, assistants = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.includes('"assistant/message"')) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    const parts = j?.data?.message?.content;
    if (!Array.isArray(parts)) continue;
    assistants++;
    const r = parts.find((c) => c.type === 'reasoning');
    if (r && typeof r.text === 'string' && r.text.trim()) continue;   // 已有内容，不动
    if (r) r.text = PLACEHOLDER;
    else parts.unshift({ type: 'reasoning', text: PLACEHOLDER });
    lines[i] = JSON.stringify(j);
    changed++;
  }
  return { text: lines.join('\n'), changed, assistants };
}

let totalChanged = 0, totalAssist = 0;
const rebuilt = [];
for (const f of frames) {
  const r = repair(f);
  totalChanged += r.changed;
  totalAssist += r.assistants;
  rebuilt.push(r.text);
}

console.log(`assistant 消息 ${totalAssist} 条 · 需要补占位 ${totalChanged} 条`);
if (!apply) { console.log('（未加 --apply，不改文件）'); process.exit(0); }
if (!totalChanged) { console.log('无需修改。'); process.exit(0); }

// ── 4. 备份 + 写回（只重写改动过的帧，未改动的原样保留字节）
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const bak = `${file}.bak-${stamp}`;
fs.copyFileSync(file, bak);
console.log('已备份 →', bak);

const pieces = [];
let rewritten = 0, kept = 0;
for (let i = 0; i < offsets.length; i++) {
  const start = offsets[i];
  const end = i + 1 < offsets.length ? offsets[i + 1] : raw.length;
  const slice = raw.subarray(start, end);
  let text;
  try { text = zlib.zstdDecompressSync(slice).toString('utf8'); } catch { pieces.push(slice); kept++; continue; }
  const r = repair(text);
  if (r.changed) { pieces.push(zlib.zstdCompressSync(Buffer.from(r.text, 'utf8'))); rewritten++; }
  else { pieces.push(slice); kept++; }
}
fs.writeFileSync(file, Buffer.concat(pieces));
console.log(`写回完成：重压 ${rewritten} 帧 · 原样保留 ${kept} 帧 · 新大小 ${(fs.statSync(file).size / 1048576).toFixed(1)} MB`);
