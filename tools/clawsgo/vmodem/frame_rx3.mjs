// frame_rx3.mjs —— 双份冗余帧接收：逐块先验 A 再验 B
// 用法: node frame_rx3.mjs <frame.ppm> [out.bin]
import fs from 'node:fs';
import zlib from 'node:zlib';

const [file, outPath] = process.argv.slice(2);
const b = fs.readFileSync(file);
let p = 0;
const tok = () => {
  while ([32, 10, 13].includes(b[p])) p++;
  const s = p;
  while (![32, 10, 13].includes(b[p])) p++;
  return b.subarray(s, p).toString();
};
tok();
const W = +tok(), H = +tok();
tok(); p++;
const px = b.subarray(p);

const bytes = Buffer.alloc(W * H * 3);
let k = 0;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 3;
    bytes[k++] = px[o + 2];
    bytes[k++] = px[o + 1];
    bytes[k++] = px[o];
  }
}

if (bytes.subarray(0, 4).toString('ascii') !== 'CFRM') { console.log('  magic 不对'); process.exit(1); }
const seq = bytes.readUInt32LE(4);
const total = bytes.readUInt32LE(8);
const blockSize = bytes.readUInt32LE(12);
const nblocks = bytes.readUInt32LE(16);
const ENTRY = blockSize + 4;
const CAP = W * H * 3;
const HALF = Math.floor(Math.floor(CAP / 2 / ENTRY) * ENTRY);

const out = Buffer.alloc(total);
let fromA = 0, fromB = 0, lost = 0, badIdx = [];
for (let i = 0; i < nblocks; i++) {
  let ok = false;
  for (const [base, tag] of [[28, 'A'], [HALF, 'B']]) {
    const off = base + i * ENTRY;
    if (off + ENTRY > bytes.length) continue;
    const chunk = bytes.subarray(off, off + blockSize);
    const crc = bytes.readUInt32LE(off + blockSize);
    if ((zlib.crc32(chunk) >>> 0) === crc) {
      chunk.copy(out, i * blockSize, 0, Math.min(blockSize, total - i * blockSize));
      if (tag === 'A') fromA++; else fromB++;
      ok = true;
      break;
    }
  }
  if (!ok) { lost++; if (badIdx.length < 8) badIdx.push(i); }
}
console.log(`  seq=${seq} 总长=${total} 块=${nblocks}  A好=${fromA}  B补=${fromB}  丢失=${lost} ${badIdx.length ? '丢失块 ' + badIdx.join(',') : ''}`);
if (outPath && lost === 0) {
  fs.writeFileSync(outPath, out);
  console.log('  已写出 ' + outPath);
}
