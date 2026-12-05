import fs from 'node:fs';
import zlib from 'node:zlib';

const path = process.argv[2];
const raw = fs.readFileSync(path);
const txt = zlib.zstdDecompressSync(raw).toString('utf8');
const lines = txt.split('\n');
console.log('FILE:', path);
console.log('compressed bytes:', raw.length);
console.log('decompressed bytes:', txt.length);
console.log('lines:', lines.length);

const nonEmpty = lines.map((l, i) => [i, l]).filter(([, l]) => l.trim().length);
console.log('non-empty lines:', nonEmpty.length);

for (const [i, l] of nonEmpty.slice(0, 3)) {
  console.log(`--- line ${i} (first 600 chars) ---`);
  console.log(l.slice(0, 600));
}

// key census
const keyCount = new Map();
let parseErrors = 0;
const seen = [];
for (const [i, l] of nonEmpty) {
  let o;
  try { o = JSON.parse(l); } catch { parseErrors++; if (seen.length < 5) seen.push([i, 'PARSE_FAIL', l.slice(0, 160)]); continue; }
  const k = Object.keys(o).sort().join(',');
  keyCount.set(k, (keyCount.get(k) || 0) + 1);
}
console.log('parse errors:', parseErrors);
console.log('distinct key-shapes:', keyCount.size);
for (const [k, c] of [...keyCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
  console.log(`  ${c}  ${k}`);
}
for (const s of seen) console.log('  SAMPLE FAIL', s[0], s[1], s[2]);
