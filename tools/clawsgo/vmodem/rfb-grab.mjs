// rfb-grab.mjs —— 通过真实 VNC 通道抓一帧，存成 PPM（P6）
// 用法: node rfb-grab.mjs <wss-url> <password> <out.ppm>
import crypto from 'node:crypto';
import fs from 'node:fs';

const [url, password, outPath = 'frame.ppm'] = process.argv.slice(2);
const ws = new WebSocket(url);
ws.binaryType = 'arraybuffer';
let buf = Buffer.alloc(0);
let phase = 'version', width = 0, height = 0;
const send = (b) => ws.send(b);

function desKey(pw) {
  const k = Buffer.alloc(8, 0);
  for (let i = 0; i < 8; i++) k[i] = i < pw.length ? pw.charCodeAt(i) : 0;
  for (let i = 0; i < 8; i++) {
    let b = k[i], r = 0;
    for (let j = 0; j < 8; j++) { r = (r << 1) | (b & 1); b >>= 1; }
    k[i] = r;
  }
  return k;
}

const need = (n) => buf.length >= n;
const take = (n) => { const b = buf.subarray(0, n); buf = buf.subarray(n); return b; };

function step() {
  if (phase === 'version' && need(12)) {
    take(12);
    send(Buffer.from('RFB 003.008\n', 'ascii'));
    phase = 'sec';
  }
  if (phase === 'sec' && need(1)) {
    const n = buf[0];
    if (!need(1 + n)) return;
    take(1 + n);
    send(Buffer.from([2]));
    phase = 'chal';
  }
  if (phase === 'chal' && need(16)) {
    const ch = take(16);
    const c = crypto.createCipheriv('des-ecb', desKey(password), null);
    c.setAutoPadding(false);
    send(Buffer.concat([c.update(ch), c.final()]));
    phase = 'auth';
  }
  if (phase === 'auth' && need(4)) {
    const ok = take(4).readUInt32BE(0);
    if (ok !== 0) { console.log('认证失败'); process.exit(2); }
    send(Buffer.from([1]));
    phase = 'init';
  }
  if (phase === 'init' && need(24)) {
    const h = take(24);
    width = h.readUInt16BE(0); height = h.readUInt16BE(2);
    const nameLen = h.readUInt32BE(20);
    if (!need(nameLen)) return;
    take(nameLen);
    // 定像素格式：32bpp/24depth/little-endian/truecolor RGB888
    const pf = Buffer.alloc(20);
    pf[4] = 32; pf[5] = 24; pf[6] = 0; pf[7] = 1;
    pf.writeUInt16BE(255, 8); pf.writeUInt16BE(255, 10); pf.writeUInt16BE(255, 12);
    pf[14] = 16; pf[15] = 8; pf[16] = 0;
    send(pf);
    const enc = Buffer.alloc(12);
    enc[0] = 2; enc[3] = 2; enc[7] = 0; enc[11] = 1;
    send(enc);
    const req = Buffer.alloc(10);
    req[0] = 3;
    req.writeUInt16BE(width, 6); req.writeUInt16BE(height, 8);
    send(req);
    phase = 'frame';
    console.log(`  画面 ${width}x${height}，等帧…`);
  }
  if (phase === 'frame' && need(4)) {
    const hdr = buf.subarray(0, 4);
    if (hdr[0] !== 0) { take(1); return; }
    if (!need(4)) return;
    const nrect = hdr.readUInt16BE(2);
    let off = 4, rects = [];
    for (let i = 0; i < nrect; i++) {
      if (buf.length < off + 12) return;
      const x = buf.readUInt16BE(off), y = buf.readUInt16BE(off + 2);
      const w = buf.readUInt16BE(off + 4), h = buf.readUInt16BE(off + 6);
      const encType = buf.readInt32BE(off + 8);
      if (encType !== 0) { console.log('  编码不是 Raw: ' + encType); process.exit(3); }
      rects.push({ x, y, w, h, dataOff: off + 12 });
      off += 12 + w * h * 4;
    }
    if (buf.length < off) return;
    const frame = Buffer.alloc(width * height * 3, 0);
    for (const r of rects) {
      for (let row = 0; row < r.h; row++) {
        for (let col = 0; col < r.w; col++) {
          const o = r.dataOff + (row * r.w + col) * 4;
          const px = ((r.y + row) * width + (r.x + col)) * 3;
          frame[px] = buf[o];        // B (little-endian 里最先出现)
          frame[px + 1] = buf[o + 1]; // G
          frame[px + 2] = buf[o + 2]; // R
        }
      }
    }
    const head = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
    fs.writeFileSync(outPath, Buffer.concat([head, frame]));
    console.log('  已保存 ' + outPath);
    process.exit(0);
  }
}

ws.onmessage = (ev) => { buf = Buffer.concat([buf, Buffer.from(ev.data)]); step(); };
ws.onerror = () => { console.log('WS 错误'); process.exit(4); };
setTimeout(() => { console.log('超时'); process.exit(5); }, 30000);
