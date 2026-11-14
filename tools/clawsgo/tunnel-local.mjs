// claws-tunnel —— 把云主机 127.0.0.1:3080 映射到本机 127.0.0.1:3080
//
// 原理：复用 ClawsGO 的 /terminal/ws 通道（已实证的帧格式），在其上跑一个
// 多路复用的 TCP 隧道。不经过 VNC、不需要公网中转、不花钱。
//
// 帧（纯文本行，避免 PTY 二进制问题）：
//   下行（本机→容器）：o <id> | d <id> <base64> | c <id>
//   上行（容器→本机）：o <id> | d <id> <base64> | c <id>
//
// 容器端助手用 `node -e` 内联注入，不落盘。
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const LOCAL_PORT = Number(process.env.LOCAL_PORT || 3081);
const REMOTE = process.env.REMOTE || '127.0.0.1:3080';
const TEAM = 'c51cdcb3-082d-48d8-b1fa-e7b674191cdc';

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

// 容器端助手：把 stdin 的 base64 帧还原成 TCP，把 TCP 回包 base64 后写 stdout
const HELPER = `
const net=require('net');
const [host,port]=(process.env.R||'127.0.0.1:3080').split(':');
const conns=new Map();
const out=(s)=>process.stdout.write(s+'\\n');
process.stdin.setEncoding('utf8');
let buf='';
process.stdin.on('data',(chunk)=>{
  buf+=chunk;
  let i;
  while((i=buf.indexOf('\\n'))>=0){
    const line=buf.slice(0,i); buf=buf.slice(i+1);
    const sp=line.indexOf(' ');
    const cmd=sp<0?line:line.slice(0,sp);
    const rest=sp<0?'':line.slice(sp+1);
    if(cmd==='o'){
      const id=rest.trim();
      const s=net.connect(Number(port),host);
      conns.set(id,s);
      s.on('connect',()=>out('o '+id));
      s.on('data',(b)=>out('d '+id+' '+b.toString('base64')));
      s.on('close',()=>{conns.delete(id);out('c '+id);});
      s.on('error',()=>{conns.delete(id);out('c '+id);});
    } else if(cmd==='d'){
      const j=rest.indexOf(' ');
      const id=rest.slice(0,j);
      const s=conns.get(id);
      if(s && s.writable) s.write(Buffer.from(rest.slice(j+1),'base64'));
    } else if(cmd==='c'){
      const s=conns.get(rest.trim());
      if(s) s.destroy();
    }
  }
});
`;

const token = readToken();
if (!token) { console.log('找不到会话令牌'); process.exit(1); }

const res = await fetch('https://api.clawsgo.cn/api/createTerminalTicket', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'x-team-id': TEAM },
  body: JSON.stringify({ data: { hostId: TEAM, direct: false } }),
});
const j = await res.json();
if (j.error) { console.log('取票失败 ' + j.error.code); process.exit(1); }

const ws = new WebSocket(`wss://api.clawsgo.cn/terminal/ws?ticket=${encodeURIComponent(j.data.ticket)}&cols=200&rows=50`);
const sendRaw = (s) => ws.send(JSON.stringify({ t: 'input', d: Buffer.from(s).toString('base64') }));

let ready = false;
const socks = new Map();
let nextId = 1;

const local = net.createServer((sock) => {
  const id = String(nextId++);
  socks.set(id, sock);
  sendRaw('o ' + id + '\n');
  sock.on('data', (b) => sendRaw('d ' + id + ' ' + b.toString('base64') + '\n'));
  const kill = () => { if (socks.delete(id)) sendRaw('c ' + id + '\n'); };
  sock.on('close', kill);
  sock.on('error', kill);
});

ws.onopen = () => {
  ws.send(JSON.stringify({ t: 'resize', cols: 200, rows: 50 }));
  // 关回显 + raw，再把助手喂进 node 的 stdin
  setTimeout(() => {
    const b64 = Buffer.from(HELPER, 'utf8').toString('base64');
    sendRaw('stty -echo raw 2>/dev/null\n');
    setTimeout(() => {
      sendRaw('echo ' + b64 + ' | base64 -d > /tmp/t.js && echo helper-written\n');
      setTimeout(() => {
        sendRaw('R=' + REMOTE + ' node /tmp/t.js && echo helper-started\n');
        setTimeout(() => { ready = true; console.log('隧道就绪: 本机 ' + LOCAL_PORT + ' → 容器 ' + REMOTE); }, 1500);
      }, 1200);
    }, 600);
  }, 300);
};

let acc = '';
ws.onmessage = (ev) => {
  let s = typeof ev.data === 'string' ? ev.data : '';
  if (s.startsWith('{')) {
    try { const k = JSON.parse(s); if (k.t === 'data' && k.d) s = Buffer.from(k.d, 'base64').toString('utf8'); else return; } catch { return; }
  }
  acc += s;
  let i;
  while ((i = acc.indexOf('\n')) >= 0) {
    const line = acc.slice(0, i).replace(/\r/g, ''); acc = acc.slice(i + 1);
    const sp = line.indexOf(' ');
    if (sp < 0) continue;
    const cmd = line.slice(0, sp), rest = line.slice(sp + 1);
    if (cmd === 'd') {
      const k = rest.indexOf(' ');
      const sock = socks.get(rest.slice(0, k));
      if (sock && sock.writable) sock.write(Buffer.from(rest.slice(k + 1), 'base64'));
    } else if (cmd === 'c') {
      const sock = socks.get(rest.trim()); if (sock) sock.end();
    }
  }
};

ws.onclose = (e) => { console.log('WS 关闭 code=' + e.code); process.exit(0); };

const HOST = process.env.BIND_HOST || '127.0.0.1';
local.listen(LOCAL_PORT, HOST, () => console.log('本地监听 ' + HOST + ':' + LOCAL_PORT));



