// clawsterm —— 自己的云主机终端窗口（800×600），不依赖 ClawsGO 客户端
//
// 组成：
//   1) 本地 HTTP 服务：/            → 800×600 页面（纯文本网格，无 xterm）
//                     /screen.json  → 当前屏幕快照（由 @xterm/headless 解析 ANSI 得到）
//                     /input        → POST 文本，转发到 PTY
//   2) 取票：POST /api/createTerminalTicket（鉴权头在服务端加，避免浏览器 CORS）
//   3) 连接：wss://api.clawsgo.cn/terminal/ws?ticket=…&cols=&rows=
//      帧格式（已实证）：下行 {t:'data',d:base64}；上行 {t:'input',d:base64}；{t:'resize',cols,rows}
//
// 版本/更新处理（用户要求）：
//   若服务端拒绝（帧 {t:'reject'} 或 WS code 1008），**不重试**，把原因显示在页面上并退出。
//   理由：旧协议硬顶只会让账号被判定为异常客户端。

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Terminal } = require('C:/Users/Chen/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@xterm/headless/lib-headless/xterm-headless.js');

const COLS = 100, ROWS = 30;          // 800×600 对应的字符网格（8×20 px 单元）
const PORT = 8710;
const TEAM = 'c51cdcb3-082d-48d8-b1fa-e7b674191cdc';

// ── 取 token（与应用同一份 leveldb 里的会话令牌）──
function readToken() {
  const dir = path.join(process.env.APPDATA || '', 'ClawsGO', 'cn', 'Local Storage', 'leveldb');
  if (!fs.existsSync(dir)) return null;
  const rx = /clawsgo_token.{0,8}?([A-Za-z0-9_-]{20,}\.[A-Za-z0-9_\-+/=]{20,})/s;
  for (const f of fs.readdirSync(dir).sort().reverse()) {
    try {
      const buf = fs.readFileSync(path.join(dir, f));
      const m = rx.exec(buf.toString('ascii'));
      if (m) return m[1];
    } catch { /* 被占用就跳过 */ }
  }
  return null;
}

const term = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
let status = 'connecting';
let statusDetail = '';
let ws = null;

function screenSnapshot() {
  const buf = term.buffer.active;
  const lines = [];
  for (let i = 0; i < ROWS; i++) {
    const line = buf.getLine(buf.viewportY + i);
    lines.push(line ? line.translateToString(true) : '');
  }
  return { status, detail: statusDetail, cols: COLS, rows: ROWS, lines };
}

function sendInput(text) {
  if (!ws || ws.readyState !== 1) return false;
  ws.send(JSON.stringify({ t: 'input', d: Buffer.from(text, 'utf8').toString('base64') }));
  return true;
}

async function connect() {
  const token = readToken();
  if (!token) { status = 'error'; statusDetail = '找不到会话令牌（ClawsGO 未登录？）'; return; }
  let ticket;
  try {
    const res = await fetch('https://api.clawsgo.cn/api/createTerminalTicket', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'x-team-id': TEAM },
      body: JSON.stringify({ data: { hostId: TEAM, direct: false } }),
    });
    const j = await res.json();
    if (j.error) { status = 'error'; statusDetail = '取票失败: ' + j.error.code; return; }
    ticket = j.data.ticket;
  } catch (e) { status = 'error'; statusDetail = '取票异常: ' + e.message; return; }

  ws = new WebSocket(`wss://api.clawsgo.cn/terminal/ws?ticket=${encodeURIComponent(ticket)}&cols=${COLS}&rows=${ROWS}`);
  ws.onopen = () => {
    status = 'connected'; statusDetail = '';
    ws.send(JSON.stringify({ t: 'resize', cols: COLS, rows: ROWS }));
  };
  ws.onmessage = (ev) => {
    let s = typeof ev.data === 'string' ? ev.data : '';
    if (s.startsWith('{')) {
      try {
        const k = JSON.parse(s);
        if (k.t === 'data' && k.d) { term.write(Buffer.from(k.d, 'base64').toString('utf8')); return; }
        if (k.t === 'reject') { status = 'rejected'; statusDetail = '服务端拒绝：' + (k.reason || '未知') + '（不重试）'; ws.close(); return; }
        if (k.t === 'exit' || k.t === 'detached') { status = 'closed'; statusDetail = '会话结束：' + (k.reason || k.t); return; }
      } catch {}
    }
  };
  ws.onclose = (e) => {
    if (status === 'connected') { status = 'closed'; statusDetail = '连接关闭 code=' + e.code; }
  };
  ws.onerror = () => { if (status === 'connecting') { status = 'error'; statusDetail = 'WebSocket 错误'; } };
}

// ── 页面（800×600，纯文本网格）──
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>clawsterm 800x600</title>
<style>
  html,body{margin:0;background:#0b0b0d;color:#d6d6d6;font:12px/1.24 "Cascadia Mono",Consolas,monospace;overflow:hidden}
  #wrap{width:800px;height:600px;position:relative;margin:0 auto}
  #bar{height:22px;display:flex;align-items:center;gap:8px;padding:0 8px;background:#17171b;border-bottom:1px solid #26262c}
  #dot{width:8px;height:8px;border-radius:50%;background:#f5a623}
  #st{font-size:11px;color:#9a9a9a}
  #scr{position:absolute;top:22px;left:0;right:0;bottom:0;padding:6px 8px;white-space:pre;overflow:hidden}
  #inp{position:absolute;left:-9999px}
</style></head><body>
<div id="wrap">
  <div id="bar"><span id="dot"></span><span id="st">connecting…</span></div>
  <div id="scr"></div>
  <input id="inp" autofocus>
</div>
<script>
let last='';
async function tick(){
  try{
    const r=await fetch('/screen.json'); const j=await r.json();
    const txt=j.lines.join('\\n');
    if(txt!==last){ document.getElementById('scr').textContent=txt; last=txt; }
    document.getElementById('st').textContent=j.status+(j.detail?' — '+j.detail:'');
    document.getElementById('dot').style.background = j.status==='connected'?'#3ecf8e':(j.status==='rejected'||j.status==='error'?'#e5484d':'#f5a623');
  }catch(e){ document.getElementById('st').textContent='本地服务断开'; }
  setTimeout(tick,150);
}
tick();
const inp=document.getElementById('inp');
document.body.addEventListener('keydown',async e=>{
  let s=null;
  if(e.key==='Enter') s='\\r'; else if(e.key==='Backspace') s='\\x7f';
  else if(e.key==='Tab') s='\\t'; else if(e.key==='ArrowUp') s='\\x1b[A';
  else if(e.key==='ArrowDown') s='\\x1b[B'; else if(e.key==='ArrowLeft') s='\\x1b[D';
  else if(e.key==='ArrowRight') s='\\x1b[C';
  else if(e.key.length===1) s=e.key;
  if(s){ e.preventDefault(); await fetch('/input',{method:'POST',headers:{'Content-Type':'text/plain'},body:s}); }
});
</script></body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === '/' ) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE); return; }
  if (req.url === '/screen.json') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(screenSnapshot())); return; }
  if (req.url === '/input' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => body += c);
    req.on('end', () => { sendInput(body); res.writeHead(204); res.end(); });
    return;
  }
  res.writeHead(404); res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`clawsterm: http://127.0.0.1:${PORT}/  (800x600, ${COLS}x${ROWS})`);
  connect();
});
