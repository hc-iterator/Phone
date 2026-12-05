import fs from 'node:fs';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function decodeAll(path) {
  const raw = fs.readFileSync(path);
  const marks = [];
  let i = 0;
  for (;;) {
    const j = raw.indexOf(MAGIC, i);
    if (j < 0) break;
    marks.push(j);
    i = j + 4;
  }
  const bounds = [...marks, raw.length];
  const parts = [];
  let k = 0;
  let start = 0;
  while (k < bounds.length && start < raw.length) {
    let done = false;
    for (let e = k; e < bounds.length; e += 1) {
      if (bounds[e] <= start) continue;
      try {
        parts.push(zlib.zstdDecompressSync(raw.subarray(start, bounds[e])));
        start = bounds[e];
        k = e + 1;
        done = true;
        break;
      } catch { /* extend */ }
    }
    if (!done) break;
  }
  return Buffer.concat(parts).toString('utf8');
}

const path = process.argv[2];
const txt = decodeAll(path);
const lines = txt.split('\n').filter((l) => l.trim().length);
console.log('lines:', lines.length, 'text bytes:', txt.length);

const typeCount = new Map();
const shapeByType = new Map();
let parseFail = 0;
const failSamples = [];
for (const l of lines) {
  let o;
  try { o = JSON.parse(l); } catch { parseFail++; if (failSamples.length < 3) failSamples.push(l.slice(0, 200)); continue; }
  const t = o.type ?? '(no type)';
  typeCount.set(t, (typeCount.get(t) || 0) + 1);
  const shape = Object.keys(o).sort().join(',');
  if (!shapeByType.has(t)) shapeByType.set(t, new Map());
  const m = shapeByType.get(t);
  m.set(shape, (m.get(shape) || 0) + 1);
}
console.log('parse failures:', parseFail);
for (const s of failSamples) console.log('  FAIL:', s);
for (const [t, c] of [...typeCount.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`\n== type=${t}  count=${c}`);
  for (const [shape, n] of [...shapeByType.get(t).entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) {
    console.log(`   ${n}\t${shape}`);
  }
}
