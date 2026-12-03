/**
 * 修复会话文件：把「磁盘上已不存在」的图片附件引用替换成文字占位，
 * 否则构造请求时抛 "Attachment object is missing."，整轮请求失败（界面显示 TRANSPORT）。
 *
 * 用法：node tools/repair-session-attachments.mjs <session.v4.jsonl.zstd> [--apply]
 *      不带 --apply 只统计。改前自动备份。
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

const file = process.argv[2];
const apply = process.argv.includes('--apply');
if (!file) { console.error('用法: node tools/repair-session-attachments.mjs <session.v4.jsonl.zstd> [--apply]'); process.exit(2); }

const OBJ = 'C:/固态盘秘钥/.dsh/attachments/v1/objects';
const exists = (hash) => fs.existsSync(`${OBJ}/${hash.slice(0, 2)}/${hash}`);

const raw = fs.readFileSync(file);
const offsets = [];
for (let i = 0; i + 4 <= raw.length; i++) {
  if (raw[i] === 0x28 && raw[i + 1] === 0xB5 && raw[i + 2] === 0x2F && raw[i + 3] === 0xFD) offsets.push(i);
}

let totalReplaced = 0;
const report = [];

function repair(text) {
  const lines = text.split('\n');
  let changed = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.includes('"attachmentId"')) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    const parts = j?.data?.message?.content ?? j?.data?.content;
    if (!Array.isArray(parts)) continue;
    let touched = false;
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k];
      const att = p?.attachment || (p?.type === 'image' ? p : null);
      const aid = att?.attachmentId;
      if (typeof aid !== 'string') continue;
      const hash = aid.replace(/^sha256:/, '');
      if (exists(hash)) continue;
      parts[k] = { type: 'text', text: `〔附件已丢失：${hash.slice(0, 12)}…（原图不可用）〕` };
      report.push(hash.slice(0, 12));
      touched = true;
      changed++;
    }
    if (touched) lines[i] = JSON.stringify(j);
  }
  return { text: lines.join('\n'), changed };
}

// 先统计
let probe = 0;
for (const off of offsets) {
  const start = off;
  const next = offsets.find((o) => o > off) ?? raw.length;
  let text;
  try { text = zlib.zstdDecompressSync(raw.subarray(start, next)).toString('utf8'); } catch { continue; }
  probe += repair(text).changed;
}
console.log(`需要替换的失效附件引用：${probe} 处（涉及 ${[...new Set(report)].length} 个附件）`);
if (!apply) { console.log('（未加 --apply，不改文件）'); process.exit(0); }
if (!probe) { console.log('无需修改。'); process.exit(0); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const bak = `${file}.bak-att-${stamp}`;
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
console.log(`写回完成：重压 ${rewritten} 帧 · 原样 ${kept} 帧`);
