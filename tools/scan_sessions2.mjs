// scan_sessions2.mjs —— 找"写坏"的会话：无法解析的行 + 缺 role 的消息条目
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = 'C:\\固态盘秘钥\\.dsh\\sessions';
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.includes('.jsonl')) out.push(p);
  }
  return out;
}
const files = walk(ROOT).map((p) => ({ p, s: fs.statSync(p).size, m: fs.statSync(p).mtimeMs }));
let broken = 0;
for (const f of files) {
  if (!f.p.endsWith('.zstd')) continue; // 只看压缩的正式文件
  let buf;
  try { buf = fs.readFileSync(f.p); } catch { continue; }
  let text;
  try { text = zlib.zstdDecompressSync(buf).toString('utf8'); } catch (e) {
    console.log(`DECOMPRESS-FAIL ${f.p} (${f.s}B): ${e.message}`);
    broken++;
    continue;
  }
  const lines = text.split('\n');
  let bad = 0, badNoRole = 0;
  const firstBad = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln.trim()) continue;
    let o;
    try { o = JSON.parse(ln); } catch (e) {
      bad++;
      if (firstBad.length < 2) firstBad.push(`L${i + 1} 解析失败 len=${ln.length}: ${ln.slice(0, 120)}`);
      continue;
    }
    if (o && o.content !== undefined && o.role === undefined) {
      badNoRole++;
      if (firstBad.length < 4) firstBad.push(`L${i + 1} 缺role keys=[${Object.keys(o).join(',')}]`);
    }
  }
  if (bad || badNoRole) {
    console.log(`\n=== ${f.p}`);
    console.log(`  size=${f.s} 行=${lines.length} 无法解析=${bad} 缺role=${badNoRole}`);
    firstBad.forEach((s) => console.log('    ' + s));
    broken++;
  }
}
console.log(broken ? `\n有问题的会话文件数=${broken}` : '\n所有会话文件都完好');
