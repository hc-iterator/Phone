// rfb-speed.mjs —— 最小 VNC 客户端，只为测速：握手 + 持续请求帧 + 统计字节
// 用法: node rfb-speed.mjs <wss-url> <password> [秒数]
import crypto from 'node:crypto';

const [url, password, secsArg] = process.argv.slice(2);
const SECS = Number(secsArg || 10);
if (!url || !password) { console.log('用法: node rfb-speed.mjs <wss-url> <password> [秒数]'); process.exit(1); }

function desKey(pw) {
  const k = Buffer.alloc(8, 0);
  pw.slice(0, 8).forEach((ch, i) => { k[i] = ch; });
  // VNC: 每个字节位序反转
  for (let i = 0; i < 8; i++) {
    let b = k[i], r = 0;
    for (let j = 0; j < 8; j++) { r = (r << 1) | (b & 1); b >>= 1; }
    k[i] = r;
  }
  return k;
}

const ws = new WebSocket(url);
ws.binaryType = 'arraybuffer';
let buf = Buffer.alloc(0);
let bytes = 0;
let phase = 'version';
const start = Date.now();

const send = (b) => ws.send(b);

function pump() {
  if (phase === 'version' && buf.length >= 12) {
    const v = buf.subarray(0, 12).toString('ascii');
    buf = buf.subarray(12);
    console.log('  服务端协议: ' + v.trim());
    send(Buffer.from('RFB 003.008\n', 'ascii'));
    phase = 'seclist';
  }
  if (phase === 'seclist' && buf.length >= 1) {
    const n = buf[0];
    if (buf.length < 1 + n) return;
    const types = [...buf.subarray(1, 1 + n)];
    buf = buf.subarray(1 + n);
    console.log('  安全类型: ' + types.join(','));
    if (!types.includes(2)) { console.log('  需要 VNC 认证(2)，未提供'); process.exit(2); }
    send(Buffer.from([2]));
    phase = 'challenge';
  }
  if (phase === 'challenge' && buf.length >= 16) {
    const challenge = buf.subarray(0, 16);
    buf = buf.subarray(16);
    const key = desKey(Buffer.from(password, 'utf8'));
    const cipher = crypto.createCipheriv('des-ecb', key, null);
    cipher.setAutoPadding(false);
    const resp = Buffer.concat([cipher.update(challenge), cipher.final()]);
    send(resp);
    phase = 'authresult';
  }
  if (phase === 'authresult' && buf.length >= 4) {
    const ok = buf.readUInt32BE(0);
    buf = buf.subarray(4);
    console.log('  认证: ' + (ok === 0 ? '通过' : '失败 ' + ok));
    if (ok !== 0) process.exit(3);
    send(Buffer.from([1]));   // ClientInit shared
    phase = 'serverinit';
  }
  if (phase === 'serverinit' && buf.length >= 24) {
    const w = buf.readUInt16BE(0), h = buf.readUInt16BE(2);
    const bpp = buf[4], depth = buf[5], big = buf[6], tc = buf[7];
    buf = buf.subarray(24);
    console.log('  画面: ' + w + 'x' + h + '  bpp=' + bpp + ' depth=' + depth);
    // 直接用服务端像素格式，只设编码：Raw + CopyRect
    const enc = Buffer.alloc(4 + 8);
    enc[0] = 2; enc[1] = 0; enc.writeUInt16BE(2, 2);
    enc.writeInt32BE(0, 4); enc.writeInt32BE(1, 8);
    send(enc);    phase = 'stream';
    requestFrame();
    setTimeout(finish, SECS * 1000);
  }
}

function requestFrame() {
  if (Date.now() - start > SECS * 1000) return;
  const m = Buffer.alloc(10);
  m[0] = 3; m[1] = 0;              // FramebufferUpdateRequest incremental
  m.writeUInt16BE(0, 2); m.writeUInt16BE(0, 4);
  m.writeUInt16BE(1280, 6); m.writeUInt16BE(800, 8);
  send(m);
  setTimeout(requestFrame, 30);
}

function finish() {
  const dt = (Date.now() - start) / 1000;
  console.log('  用时 %.1fs  收到 %d 字节  平均 %.1f KB/s' % 0, 0, 0);
  console.log(`  用时 ${dt.toFixed(1)}s  收到 ${bytes} 字节  平均 ${(bytes / dt / 1024).toFixed(1)} KB/s`);
  process.exit(0);
}

ws.onmessage = (ev) => {
  const chunk = Buffer.from(ev.data);
  bytes += chunk.length;
  buf = Buffer.concat([buf, chunk]);
  pump();
  // 流阶段：把已消费的数据丢掉，避免无限增长
  if (phase === 'stream' && buf.length > 0) {
    // FramebufferUpdate 消息解析略；这里只统计字节量
  }
};
ws.onerror = () => { console.log('  WS 错误'); process.exit(4); };
ws.onopen = () => console.log('  已连接 ' + url);


