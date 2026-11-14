// clawscreen —— 800×600 云主机桌面窗口
// 流程（全部来自实测）：
//   1) 从 ClawsGO 本地存储读会话令牌
//   2) POST /api/openHostView {hostId} → { url, password }
//   3) 页面用 noVNC 连该 wss 地址，带 VNC 密码
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8714;
const TEAM = 'c51cdcb3-082d-48d8-b1fa-e7b674191cdc';
const HOST_ID = process.env.CLAWS_HOST || TEAM;

function readToken() {
  const dir = path.join(process.env.APPDATA || '', 'ClawsGO', 'cn', 'Local Storage', 'leveldb');
  if (!fs.existsSync(dir)) return null;
  const rx = /clawsgo_token.{0,8}?([A-Za-z0-9_-]{20,}\.[A-Za-z0-9_\-+/=]{20,})/s;
  for (const f of fs.readdirSync(dir).sort().reverse()) {
    try {
      const m = rx.exec(fs.readFileSync(path.join(dir, f)).toString('ascii'));
      if (m) return m[1];
    } catch {}
  }
  return null;
}

async function openHostView() {
  const token = readToken();
  if (!token) throw new Error('找不到会话令牌（ClawsGO 未登录？）');
  const res = await fetch('https://api.clawsgo.cn/api/openHostView', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'x-team-id': TEAM },
    body: JSON.stringify({ data: { hostId: HOST_ID } }),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.code + ' ' + j.error.message);
  return j.data; // { url, password }
}

const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/' || url === '/index.html') {
    let view;
    try { view = await openHostView(); }
    catch (e) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<body style="background:#111;color:#f66;font:14px system-ui;padding:20px">取凭据失败: ${e.message}</body>`); return; }
    const wsUrl = view.url.replace(/^http/, 'ws');
    const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>cloud desktop 800x600</title>
<style>
 html,body{margin:0;background:#000;overflow:hidden}
 #bar{height:22px;display:flex;align-items:center;gap:8px;padding:0 8px;background:#141418;color:#bbb;font:12px system-ui}
 #dot{width:8px;height:8px;border-radius:50%;background:#f5a623}
 #scr{width:1280px;height:800px}
</style></head><body>
<div id="bar"><span id="dot"></span><span id="st">connecting…</span><input id="clip" placeholder="在此粘贴，点发送→远端 Ctrl+Shift+V" style="flex:1;margin-left:8px;background:#222;color:#ddd;border:1px solid #333;font:12px system-ui;padding:1px 6px"><button id="send" style="background:#2d6cdf;color:#fff;border:0;padding:2px 10px;font:12px system-ui;cursor:pointer">发送</button></div>
<div id="scr"></div>
<script type="module">
import RFB from '/novnc/core/rfb.js';
const st=document.getElementById('st'), dot=document.getElementById('dot');
try {
  const rfb=new RFB(document.getElementById('scr'), ${JSON.stringify(wsUrl)}, {
    credentials: { password: ${JSON.stringify(view.password)} },
    wsProtocols: ['binary'],
  });
  rfb.resizeSession=true; rfb.scaleViewport=false; rfb.clipViewport=false; rfb.focusOnClick=true;
  document.getElementById('send').onclick=()=>{const v=document.getElementById('clip').value;if(v){try{rfb.clipboardPasteFrom(v);document.getElementById('st').textContent='已发送 '+v.length+' 字符到远端剪贴板';}catch(e){document.getElementById('st').textContent='发送失败';}}};
rfb.addEventListener('connect',()=>{const u=()=>{const c=document.querySelector('#scr canvas');const w=rfb._fbWidth||'?',h=rfb._fbHeight||'?';const txt='远端 '+w+'x'+h+' | canvas '+Math.round(c?c.clientWidth:0)+'x'+Math.round(c?c.clientHeight:0)+' | dpr '+window.devicePixelRatio;document.title=txt;st.textContent='connected '+txt;};u();setTimeout(u,1500);dot.style.background='#3ecf8e';});
  rfb.addEventListener('disconnect',(e)=>{st.textContent='disconnected，2 秒后重连…';dot.style.background='#e5484d';setTimeout(()=>location.reload(),2000);});
} catch(e){ st.textContent='error: '+e.message; }
</script></body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }
  if (url.startsWith('/novnc/')) {
    const file = path.join(HERE, 'node_modules', '@novnc', 'novnc', url.slice(7));
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
    return;
  }
  res.writeHead(404); res.end('not found');
});

server.listen(PORT, '127.0.0.1', async () => {
  console.log(`clawscreen: http://127.0.0.1:${PORT}/`);
  try { const v = await openHostView(); console.log('凭据 OK: ' + v.url + '  password=' + v.password); }
  catch (e) { console.log('凭据失败: ' + e.message); }
});








