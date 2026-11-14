// compare.mjs —— 比较 VNC 抓到的 PPM 与公式真值，统计误码率
// 用法: node compare.mjs <frame.ppm> <levels>
import fs from 'node:fs';

const [file, lvArg] = process.argv.slice(2);
const levels = Number(lvArg || 16);
const MOD = 4, COLS = 300, ROWS = 190, QS = 2;
const vals = Array.from({ length: levels }, (_, i) => Math.round(i * 255 / (levels - 1)));

const buf = fs.readFileSync(file);
// 解析 P6 头
let pos = 0;
const token = () => {
  while (buf[pos] === 32 || buf[pos] === 10 || buf[pos] === 13) pos++;
  let s = pos;
  while (pos < buf.length && ![32, 10, 13].includes(buf[pos])) pos++;
  return buf.subarray(s, pos).toString();
};
const magic = token();
const W = Number(token()), H = Number(token());
token(); // 255
pos++;   // 单个空白
const pix = buf.subarray(pos);
const scaleX = W / ((COLS + 2 * QS) * MOD);
const scaleY = H / ((ROWS + 2 * QS) * MOD);

// 先找非黑包围盒，用于判断偏移
let bx0 = W, by0 = H, bx1 = -1, by1 = -1;
for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
  const o = (y * W + x) * 3;
  if (pix[o] + pix[o + 1] + pix[o + 2] > 30) {
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
    if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
}
console.log(`  非黑包围盒 (${bx0},${by0})-(${bx1},${by1})`);
// 用"整行/整列覆盖率"定原点，避免孤立噪点带偏
let oy = -1, ox = -1;
for (let y = 0; y < H; y++) {
  let cnt = 0;
  for (let x = 0; x < W; x += 2) {
    const o = (y * W + x) * 3;
    if (pix[o] + pix[o + 1] + pix[o + 2] > 30) cnt++;
  }
  if (cnt > (W / 2) * 0.2) { oy = y; break; }
}
for (let x = 0; x < W; x++) {
  let cnt = 0;
  for (let y = 0; y < H; y += 2) {
    const o = (y * W + x) * 3;
    if (pix[o] + pix[o + 1] + pix[o + 2] > 30) cnt++;
  }
  if (cnt > (H / 2) * 0.2) { ox = x; break; }
}
console.log(`  原点 ox=${ox} oy=${oy}`);
let err = 0, tot = 0;
for (let idx = 0; idx < COLS * ROWS; idx++) {
  const t = (idx * 37 + 11) % levels;
  const r = Math.floor(idx / COLS), c = idx % COLS;
  const x = Math.round(ox + c * MOD);
  const y = Math.round(oy + r * MOD);
  if (x < 0 || y < 0 || x >= W || y >= H) continue;
  const o = (y * W + x) * 3;
  const lum = Math.round((pix[o] * 30 + pix[o + 1] * 59 + pix[o + 2] * 11) / 100);
  let best = 0, bd = 1e9;
  for (let i = 0; i < vals.length; i++) {
    const d = Math.abs(vals[i] - lum);
    if (d < bd) { bd = d; best = i; }
  }
  tot++;
  if (best !== t) err++;
}
console.log(`  ${magic} ${W}x${H}  档数 ${levels}  误码 ${err}/${tot} = ${(err / tot * 100).toFixed(3)}%`);







