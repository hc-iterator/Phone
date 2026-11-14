// frame_rx6.mjs —— 读取轮转帧，跨帧累积好块
// 用法: node frame_rx6.mjs <frame.ppm> <state.json> [out.bin]
import fs from 'node:fs';
import zlib from 'node:zlib';

const [file, statePath, outPath] = process.argv.slice(2);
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
const ENTRY = blockSize + 8;   // data + crc + index

let state = { total, nblocks, blockSize, got: {} };
if (statePath && fs.existsSync(statePath)) {
  try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (e) { }
}
for (let slot = 0; slot < nblocks; slot++) {
  const off = 28 + slot * ENTRY;
  if (off + ENTRY > bytes.length) break;
  const blk = bytes.readUInt32LE(off + blockSize + 4);
  const crc = bytes.readUInt32LE(off + blockSize);
  if (blk >= nblocks) continue;
  if (state.got[blk] !== undefined) continue;
  const chunk = bytes.subarray(off, off + blockSize);
  if ((zlib.crc32(chunk) >>> 0) === crc) {
    state.got[blk] = chunk.toString('base64');
  }
}
fs.writeFileSync(statePath, JSON.stringify(state));
const have = Object.keys(state.got).length;
console.log(`  seq=${seq} 槽位=${nblocks} 本轮已有 ${have}/${nblocks}`);
if (have === nblocks && outPath) {
  const out = Buffer.alloc(total);
  for (let i = 0; i < nblocks; i++) {
    const c = Buffer.from(state.got[i], 'base64');
    c.copy(out, i * blockSize, 0, Math.min(blockSize, total - i * blockSize));
  }
  fs.writeFileSync(outPath, out);
  console.log('  已收齐并写出 ' + outPath);
}
