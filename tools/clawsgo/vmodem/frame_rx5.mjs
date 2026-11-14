// frame_rx5.mjs —— 读取 frame_tx5 的画面：数据区 1272x796，块 CRC 校验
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

const DW = 1272, DH = 796;
const CAP = DW * DH * 3;
const bytes = Buffer.alloc(CAP);
let k = 0;
for (let y = 0; y < DH; y++) {
  for (let x = 0; x < DW; x++) {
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
const out = Buffer.alloc(total);
let good = 0, bad = 0, badIdx = [];
let off = 28;
for (let i = 0; i < nblocks && off + ENTRY <= bytes.length; i++) {
  const chunk = bytes.subarray(off, off + blockSize);
  const crc = bytes.readUInt32LE(off + blockSize);
  if ((zlib.crc32(chunk) >>> 0) === crc) {
    good++;
    chunk.copy(out, i * blockSize, 0, Math.min(blockSize, total - i * blockSize));
  } else {
    bad++;
    if (badIdx.length < 8) badIdx.push(i);
  }
  off += ENTRY;
}
console.log(`  seq=${seq} 总长=${total} 块=${nblocks} 好=${good} 坏=${bad} ${badIdx.length ? '坏块 ' + badIdx.join(',') : ''}`);
if (outPath && bad === 0) fs.writeFileSync(outPath, out);
