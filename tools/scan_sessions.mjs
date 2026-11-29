// scan_sessions.mjs —— 扫会话记录，找出缺少 role 字段的"消息"条目
// 背景：DSH 报 messages[393]: missing field `role`，导致整个对话无法继续。
// 怀疑来源：插件用 sessionController.prompt({...}) 注入消息时没带 role。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = 'C:\\固态盘秘钥\\.dsh\\sessions';
const MAX_FILES = 40;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.jsonl.zstd')) out.push(p);
  }
  return out;
}

const files = walk(ROOT)
  .map((p) => ({ p, m: fs.statSync(p).mtimeMs, s: fs.statSync(p).size }))
  .sort((a, b) => b.m - a.m)
  .slice(0, MAX_FILES);

let totalBad = 0;
for (const f of files) {
  let text;
  try {
    text = zlib.zstdDecompressSync(fs.readFileSync(f.p)).toString('utf8');
  } catch (e) {
    console.log(`SKIP(decompress) ${f.p} :: ${e.message}`);
    continue;
  }
  const lines = text.split('\n');
  let bad = 0;
  const samples = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    let o;
    try { o = JSON.parse(ln); } catch { continue; }
    // 只看"看起来像消息"的记录：有 content 但没 role
    const hasContent = o && (o.content !== undefined || o.message !== undefined);
    const isMsgShape = hasContent && (o.source || o.requestId || o.mode || Array.isArray(o.content));
    if (isMsgShape && o.role === undefined) {
      bad++;
      if (samples.length < 3) samples.push({ line: i + 1, keys: Object.keys(o).join(','), snippet: ln.slice(0, 160) });
    }
  }
  if (bad > 0) {
    totalBad += bad;
    console.log(`\n=== ${f.p}`);
    console.log(`  size=${f.s} 行数=${lines.length} 缺 role=${bad}`);
    for (const s of samples) console.log(`  L${s.line} keys=[${s.keys}]\n    ${s.snippet}`);
  }
}
console.log(totalBad ? `\nTOTAL-BAD=${totalBad}` : '\n没有发现缺 role 的消息条目');
