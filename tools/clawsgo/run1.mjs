// 通用单命令执行器：CMD 环境变量给出要跑的一条命令
// 用法：$env:CMD='ls -la ~'; node run1.mjs
import fs from 'node:fs';

const CMD = process.env.CMD;
const TOKEN = process.env.CLAWS_TOKEN;
const TEAM = 'c51cdcb3-082d-48d8-b1fa-e7b674191cdc';
if (!CMD || !TOKEN) { console.log('缺 CMD 或 CLAWS_TOKEN'); process.exit(1); }

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const PROMPT = /(?:^|\n)[^\n]*?[\w.-]+@[\w.-]+[^\n]{0,40}?[#$]\s*$/;

const res = await fetch('https://api.clawsgo.cn/api/createTerminalTicket', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', 'x-team-id': TEAM },
  body: JSON.stringify({ data: { hostId: TEAM, direct: false } }),
});
const j = await res.json();
if (j.error) { console.log('取票失败 ' + j.error.code); process.exit(1); }

const ws = new WebSocket(`wss://api.clawsgo.cn/terminal/ws?ticket=${encodeURIComponent(j.data.ticket)}&cols=140&rows=40`);
let acc = '', sent = false, done = false;
const out = (why) => {
  if (done) return; done = true;
  const body = acc.split('\n').map((x) => x.trim()).filter((l) => l && !l.includes(CMD.slice(0, 16)) && !PROMPT.test(l));
  console.log(`[${why}]`);
  body.slice(-16).forEach((l) => console.log('  ' + l.slice(0, 150)));
  try { ws.close(); } catch {}
  process.exit(0);
};
ws.onopen = () => { try { ws.send(JSON.stringify({ t: 'resize', cols: 140, rows: 40 })); } catch {} };
ws.onmessage = (ev) => {
  let s = typeof ev.data === 'string' ? ev.data : '';
  if (s.startsWith('{')) { try { const k = JSON.parse(s); if (k.t === 'data' && k.d) s = Buffer.from(k.d, 'base64').toString('utf8'); } catch {} }
  acc += strip(s);
  if (!sent && PROMPT.test(acc)) { acc = ''; sent = true; ws.send(JSON.stringify({ t: 'input', d: Buffer.from(CMD + '\n').toString('base64') })); return; }
  if (sent && PROMPT.test(acc) && acc.length > CMD.length + 1) out('完成');
};
ws.onclose = (e) => out('关闭 code=' + e.code);
setTimeout(() => out('超时'), 25000);
