// 第 8 项：4 条只读命令（定位 dsh 是否已装在持久盘 / PATH 来源）
// 复用 recon.mjs 的帧编码与状态机；命令表在这里单列，避免误替换。
import fs from 'node:fs';

const DRY = process.argv.includes('--dry');
const CMDS = ["ls -la ~/.dsh/profiles/headless/ ~/.dsh/profiles/web/ 2>/dev/null | head -20"]; ls -la ~/.dsh/.credentials.yaml ~/.dsh/profiles 2>/dev/null | head -8; grep -rn \"DEEPSEEK_API_KEY\" ~/.dsh/.credentials.yaml | sed \"s/sk-[A-Za-z0-9]*/sk-****/\"; grep -c \"refs:\" ~/.dsh/.credentials.yaml"];

const strip = (s) => s
  .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  .replace(/\x1b\][^\x07]*\x07/g, '')
  .replace(/\r/g, '');

const AT_END = /(?:^|\n)[^\n]*?[\w.-]+@[\w.-]+[^\n]{0,40}?[#$]\s*$/;

function makeRunner({ send, onDone, perCmdTimeoutMs = 8000 }) {
  let i = -1, acc = '', inflight = false, timer = null;
  const results = [];
  const finish = (why) => { if (timer) clearTimeout(timer); timer = null; onDone(why, results); };
  const next = () => {
    i += 1;
    if (i >= CMDS.length) return finish('全部完成');
    inflight = true; acc = ''; send(CMDS[i] + '\n');
    timer = setTimeout(() => complete('超时兜底'), perCmdTimeoutMs);
  };
  const complete = () => {
    if (!inflight) return;
    inflight = false;
    if (timer) clearTimeout(timer); timer = null;
    results.push({ cmd: CMDS[i], text: acc });
    setTimeout(next, 150);
  };
  return {
    feed: (frameText) => {
      acc += strip(frameText);
      if (!inflight) { if (i === -1 && AT_END.test(acc)) { acc = ''; next(); } return; }
      if (AT_END.test(acc) && acc.length > CMDS[i].length + 1) complete();
    },
  };
}

function printResults(results) {
  console.log(`\n完成 ${results.length}/${CMDS.length} 条`);
  for (const r of results) {
    const lines = r.text.split('\n').map((x) => x.trim())
      .filter((l) => l && !l.includes(r.cmd.slice(0, 20)) && !AT_END.test(l));
    console.log('$ ' + r.cmd);
    lines.slice(0, 14).forEach((l) => console.log('   ' + l.slice(0, 140)));
  }
}

if (DRY) {
  const sent = [];
  const fake = (c) => c + '\r\nOK\r\nuser@e1acd81a3e5a:~$ ';
  const runner = makeRunner({
    send: (c) => { sent.push(c.trim()); setTimeout(() => runner.feed('/echo ' + fake(c.trim())), 5); },
    onDone: (why, results) => {
      console.log('干跑 ' + why + ' sent=' + sent.length + ' results=' + results.length);
      process.exit(results.length === CMDS.length && sent.length === CMDS.length ? 0 : 1);
    },
  });
  runner.feed('user@e1acd81a3e5a:~$ ');
  setTimeout(() => { console.log('干跑卡住'); process.exit(2); }, 15000);
} else {
  const token = process.env.CLAWS_TOKEN;
  if (!token) { console.log('缺 CLAWS_TOKEN'); process.exit(1); }
  const team = 'c51cdcb3-082d-48d8-b1fa-e7b674191cdc';
  const res = await fetch('https://api.clawsgo.cn/api/createTerminalTicket', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'x-team-id': team },
    body: JSON.stringify({ data: { hostId: team, direct: false } }),
  });
  const j = await res.json();
  if (j.error) { console.log('取票失败 ' + j.error.code + ' ' + j.error.message); process.exit(1); }
  const ws = new WebSocket(`wss://api.clawsgo.cn/terminal/ws?ticket=${encodeURIComponent(j.data.ticket)}&cols=120&rows=40`);
  const t0 = Date.now();
  const runner = makeRunner({
    send: (c) => ws.send(JSON.stringify({ t: 'input', d: Buffer.from(c, 'utf8').toString('base64') })),
    onDone: (why, results) => {
      console.log(`[${why}] ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      printResults(results);
      try { ws.close(); } catch {}
      process.exit(0);
    },
  });
  ws.onopen = () => { try { ws.send(JSON.stringify({ t: 'resize', cols: 120, rows: 40 })); } catch {} };
  ws.onmessage = (ev) => {
    let s = typeof ev.data === 'string' ? ev.data : '';
    if (s.startsWith('{')) { try { const k = JSON.parse(s); if (k.t === 'data' && k.d) s = Buffer.from(k.d, 'base64').toString('utf8'); } catch {} }
    runner.feed(s);
  };
  ws.onclose = (e) => console.log('连接关闭 code=' + e.code);
  setTimeout(() => { console.log('硬上限 15s'); process.exit(3); }, 15000);
}









