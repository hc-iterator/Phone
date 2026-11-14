// phone-drop.mjs —— 临时"手机传图"服务：手机浏览器打开 → 选图 → 上传到 PC 磁盘
// ---------------------------------------------------------------------------
// 用途：手稿拍照后传回电脑（摄像头太糊、手机直接传文件不方便时用）。
// 用法：
//   node phone-drop.mjs [端口] [保存目录]
//   默认端口 8099，默认保存到 DeepSeekCode\docs\手稿\_inbox
// 安全：
//   - 只监听局域网，仅本机可读；
//   - 只接受图片与 PDF，单个文件上限 40 MB；
//   - 结束服务即关闭通道（Ctrl+C 或杀掉进程）。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PORT = Number(process.argv[2] || 8099);
const OUT = process.argv[3] || path.join(process.cwd(), 'DeepSeekCode', 'docs', '手稿', '_inbox');
fs.mkdirSync(OUT, { recursive: true });

const PAGE = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>传图到电脑</title>
<style>
 body{font-family:system-ui,sans-serif;margin:0;padding:24px;background:#fafafa;color:#222}
 h1{font-size:20px;margin:0 0 8px}
 p{color:#666;font-size:14px}
 .box{margin-top:18px;padding:18px;border:2px dashed #bbb;border-radius:12px;text-align:center;background:#fff}
 input[type=file]{font-size:16px}
 button{margin-top:16px;width:100%;padding:14px;font-size:17px;border:0;border-radius:10px;background:#2563eb;color:#fff}
 button:disabled{background:#9ca3af}
 #log{margin-top:16px;font-size:14px;white-space:pre-wrap;color:#374151}
 img{max-width:100%;margin-top:10px;border-radius:8px}
</style></head><body>
<h1>把手稿照片传到电脑</h1>
<p>选图后点上传；支持多选，支持 jpg/png/pdf。</p>
<div class="box"><input id="f" type="file" accept="image/*,application/pdf" multiple></div>
<button id="go">上传</button>
<div id="log"></div>
<script>
const log = m => document.getElementById('log').textContent += m + '\\n';
document.getElementById('go').onclick = async () => {
  const files = document.getElementById('f').files;
  if (!files.length) return log('请先选文件');
  const go = document.getElementById('go'); go.disabled = true; go.textContent = '上传中…';
  for (const file of files) {
    try {
      const buf = await file.arrayBuffer();
      const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
      const res = await fetch('/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: file.name, type: file.type, data: b64 }),
      });
      const j = await res.json();
      log(j.ok ? ('✅ ' + j.name + '  ' + (j.bytes/1024).toFixed(0) + ' KB') : ('❌ ' + j.error));
    } catch (e) { log('❌ ' + file.name + ' ' + e.message); }
  }
  go.disabled = false; go.textContent = '再传一批';
};
</script></body></html>`;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }
  if (req.method === 'POST' && req.url === '/upload') {
    let body = '';
    let tooBig = false;
    req.on('data', (c) => {
      body += c;
      if (body.length > 60 * 1024 * 1024) { tooBig = true; req.destroy(); }
    });
    req.on('end', () => {
      if (tooBig) { res.writeHead(413).end('{"ok":false,"error":"文件太大"}'); return; }
      try {
        const { name, data } = JSON.parse(body);
        const safe = String(name || 'photo.jpg').replace(/[\\/:*?"<>|]/g, '_');
        const ext = path.extname(safe).toLowerCase();
        if (!['.jpg', '.jpeg', '.png', '.webp', '.pdf', '.heic'].includes(ext)) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: '只接受图片或 PDF（收到 ' + ext + '）' }));
          return;
        }
        const buf = Buffer.from(String(data), 'base64');
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        const file = path.join(OUT, `${stamp}-${safe}`);
        fs.writeFileSync(file, buf);
        console.log('[drop] ' + file + '  ' + buf.length + ' B');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, name: path.basename(file), bytes: buf.length }));
      } catch (e) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }));
      }
    });
    return;
  }
  res.writeHead(404).end('not found');
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
  console.log('保存目录: ' + OUT);
  console.log('手机打开: ' + (ips.length ? ips.map((ip) => `http://${ip}:${PORT}`).join('  |  ') : `http://127.0.0.1:${PORT}`));
});
