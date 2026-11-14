// idx.mjs —— 为 ClawsGO 打包产物建立"字符串索引"，供快速检索
// 用法: node idx.mjs <目录> <输出.jsonl>
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
const out = process.argv[3] || 'strings.jsonl';
if (!root) {
  console.error('用法: node idx.mjs <目录> [输出.jsonl]');
  process.exit(2);
}

const exts = new Set(['.js', '.mjs', '.cjs', '.json', '.ts', '.html', '.css', '.map']);
const files = [];

(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p);
    else if (exts.has(path.extname(ent.name)) && fs.statSync(p).size < 16 * 1024 * 1024) files.push(p);
  }
})(root);

const chunks = [];
let count = 0;
const t0 = Date.now();

for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  const rel = path.relative(root, file).replace(/\\/g, '/');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 抽出被引号包裹的片段（单/双/反引号）
    const re = /(["'`])((?:\\.|(?!\1)[^\\]){2,200})\1/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const value = m[2].replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\\'/g, "'");
      if (value.length < 2) continue;
      chunks.push(JSON.stringify({ f: rel, l: i + 1, v: value }));
      count++;
    }
  }
}
fs.writeFileSync(out, chunks.join('\n') + '\n');

const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`扫描 ${files.length} 个文件，抽到 ${count} 条字符串，用时 ${secs}s -> ${out}`);

