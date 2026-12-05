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
  let start = 0;
  let k = 0;
  while (start < raw.length && k < bounds.length) {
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
const lines = decodeAll(path).split('\n').filter((l) => l.trim().length);
const evs = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const census = new Map();
let emptyText = 0;
let textBlocks = 0;
for (const e of evs) {
  if (e.type !== 'assistant/message') continue;
  const blocks = e.data?.message?.content;
  if (!Array.isArray(blocks)) continue;
  for (const b of blocks) {
    const t = b?.type ?? '(none)';
    census.set(t, (census.get(t) || 0) + 1);
    if (t === 'text') {
      textBlocks += 1;
      if (typeof b.text !== 'string' || b.text.trim().length === 0) emptyText += 1;
    }
  }
}
console.log('file:', path);
console.log('events:', evs.length);
console.log('assistant block types:', JSON.stringify([...census.entries()]));
console.log('text blocks:', textBlocks, 'of which empty:', emptyText);
