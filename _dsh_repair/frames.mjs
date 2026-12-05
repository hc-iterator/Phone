import fs from 'node:fs';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function findMagic(buf) {
  const out = [];
  let i = 0;
  for (;;) {
    const j = buf.indexOf(MAGIC, i);
    if (j < 0) break;
    out.push(j);
    i = j + 4;
  }
  return out;
}

function decodeFile(path) {
  const raw = fs.readFileSync(path);
  const marks = findMagic(raw);
  // candidate boundaries: magic offsets + EOF
  const bounds = [...marks.filter((m) => m < raw.length), raw.length];
  if (!bounds.length || bounds[0] !== 0) bounds.unshift(0);

  const frames = [];
  let i = 0; // index into bounds for start
  let start = bounds[0];
  let k = 1;
  while (start < raw.length) {
    let done = false;
    while (k < bounds.length) {
      const end = bounds[k];
      try {
        const out = zlib.zstdDecompressSync(raw.subarray(start, end));
        frames.push({ start, end, bytes: out.length });
        start = end;
        k += 1;
        done = true;
        break;
      } catch {
        k += 1; // false boundary, extend
      }
    }
    if (!done) {
      frames.push({ start, end: raw.length, bytes: -1, error: true });
      break;
    }
  }
  return { raw, marks: marks.length, frames };
}

const path = process.argv[2];
const { raw, marks, frames } = decodeFile(path);
const bad = frames.filter((f) => f.error);
const total = frames.filter((f) => !f.error).reduce((s, f) => s + f.bytes, 0);
console.log('file:', path);
console.log('compressed:', raw.length);
console.log('magic hits:', marks);
console.log('frames decoded:', frames.length - bad.length, ' failed tails:', bad.length);
console.log('decompressed total:', total);
if (bad.length) for (const b of bad.slice(0, 5)) console.log('  BAD TAIL at', b.start, '->', b.end, 'len', b.end - b.start);
const sizes = frames.filter((f) => !f.error).map((f) => f.bytes);
console.log('first sizes:', sizes.slice(0, 5), 'last sizes:', sizes.slice(-5));
