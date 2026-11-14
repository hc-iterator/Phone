// frame_rx.mjs —— 从抓到的 PPM 里按块 CRC 还原数据，统计坏块
// 用法: node frame_rx.mjs <frame.ppm> [out.bin]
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

// 像素 -> 字节流（R,G,B 顺序）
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

const magic = bytes.subarray(0, 4).toString('ascii');
if (magic !== 'CFRM') { console.log('  magic 不对: ' + magic); process.exit(1); }
const seq = bytes.readUInt32LE(4);
const total = bytes.readUInt32LE(8);
const blockSize = bytes.readUInt32LE(12);
const nblocks = bytes.readUInt32LE(16);
const ENTRY = blockSize + 4;

const out = Buffer.alloc(total);
let good = 0, bad = 0, badIdx = [];
let off = 28;
for (let i = 0; i < nblocks; i++) {
  if (off + ENTRY > bytes.length) break;
  const chunk = bytes.subarray(off, off + blockSize);
  const crc = bytes.readUInt32LE(off + blockSize);
  if ((zlib.crc32(chunk) >>> 0) === crc) {
    good++;
    chunk.copy(out, i * blockSize, 0, Math.min(blockSize, total - i * blockSize));
  } else {
    bad++;
    if (badIdx.length < 10) badIdx.push(i);
  }
  off += ENTRY;
}
console.log(`  seq=${seq} 总长=${total} 块=${nblocks} 好块=${good} 坏块=${bad} ${badIdx.length ? '坏块示例 ' + badIdx.join(',') : ''}`);
if (outPath && bad === 0) {
  fs.writeFileSync(outPath, out);
  console.log('  已写出 ' + outPath);
}
