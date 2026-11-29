// find_restart_msgs.mjs —— 找出会话里"重启通知"这类注入消息，打印其字段结构
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = 'C:\\固态盘秘钥\\.dsh\\sessions';
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.jsonl.zstd')) out.push(p);
  }
  return out;
}
const keys = new Set([
  'DSH 重启已完成', 'DSH 重启完成', 'DSH 重启请求', 'DSH 重启已放行', 'restartdsh'
]);
for (const p of walk(ROOT)) {
  let text;
  try { text = zlib.zstdDecompressSync(fs.readFileSync(p)).toString('utf8'); } catch { continue; }
  if (!/DSH 重启/.test(text)) continue;
  const lines = text.split('\n');
  console.log(`\n=== ${path.basename(path.dirname(p))}  (${lines.length} 行)`);
  let shown = 0;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln.includes('DSH 重启')) continue;
    let o;
    try { o = JSON.parse(ln); } catch { console.log(`  L${i + 1} 解析失败`); continue; }
    const dump = (obj, label) => {
      if (shown >= 3) return;
      shown++;
      console.log(`  L${i + 1} [${label}] keys=[${Object.keys(obj).join(',')}]`);
      if (obj.role !== undefined) console.log(`      role=${obj.role}`);
      else console.log('      *** 没有 role ***');
      if (obj.content) console.log(`      content[0].type=${obj.content[0] && obj.content[0].type}`);
      if (obj.source) console.log(`      source=${JSON.stringify(obj.source).slice(0, 80)}`);
    };
    dump(o, 'top');
    // 有些记录把消息放在 payload/message/entry 里
    for (const k of ['payload', 'message', 'entry', 'msg']) if (o[k] && typeof o[k] === 'object') dump(o[k], k);
  }
  if (shown === 0) console.log('  （含"DSH 重启"但没打印出结构）');
}
