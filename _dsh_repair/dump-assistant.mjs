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

const assistant = evs.filter((e) => e.type === 'assistant/message');
console.log('total events:', evs.length, 'assistant/message:', assistant.length);

for (const e of assistant.slice(-3)) {
  const m = e.data.message;
  console.log('\n=== seq', e.seq, 'surfaceOp:', JSON.stringify(e.surfaceOp), 'role:', m.role);
  console.log('message keys:', Object.keys(m).join(','));
  console.log('source:', JSON.stringify(m.source));
  const blocks = Array.isArray(m.content) ? m.content : [];
  console.log('blocks:', blocks.map((b) => b.type ?? '?').join(','));
  for (const b of blocks) {
    if (b.type === 'text') console.log('  TEXT:', JSON.stringify(b.text)?.slice(0, 300));
    else if (b.type === 'thinking') console.log('  THINKING:', JSON.stringify(b.thinking ?? b.text)?.slice(0, 120));
    else console.log('  ' + b.type + ':', JSON.stringify(b).slice(0, 160));
  }
}
