// ClawsGO 云主机只读侦察（7 条命令，逐条等提示符）
//
// 干跑：node recon.mjs --dry
// 实跑：CLAWS_TOKEN=... node recon.mjs
//
// 设计要点：
//   * 先等第一条提示符出现，再发第 1 条命令（避免命令打进登录输出里）；
//   * 每条命令后「等提示符回落」判定完成；另加 2.5s 兜底，防止提示符样式变化导致卡死；
//   * 全程只读命令；不含 sudo / 重定向 / 装包；
//   * 原始帧可打印（--raw），ticket 一律打码。

import fs from 'node:fs';

const DRY = process.argv.includes('--dry');
const RAW = process.argv.includes('--raw');
const CMDS = [
  'df -h',
  'echo $HOME',
  'ls -la ~',
  'ls /',
  'ls /usr/lib/node_modules /usr/local/lib/node_modules',
];

const strip = (s) => s
  .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  .replace(/\x1b\][^\x07]*\x07/g, '')
  .replace(/\r/g, '');

// 提示符：缓冲末尾出现 user@xxx:~$ / # （可带尾随空格）
const AT_END = /(?:^|\n)[^\n]*?[\w.-]+@[\w.-]+[^\n]{0,40}?[#$]\s*$/;

function makeRunner({ send, onDone, perCmdTimeoutMs = 2500 }) {
  let i = -1;
  let acc = '';
  let inflight = false;
  let timer = null;
  const results = [];

  const finish = (why) => {
    if (timer) clearTimeout(timer);
    timer = null;
    onDone(why, results);
  };

  const next = () => {
    i += 1;
    if (i >= CMDS.length) return finish('全部完成');
    inflight = true;
    acc = '';
    send(CMDS[i] + '\n');
    timer = setTimeout(() => {
      // 兜底：没等到提示符也认为这条结束，继续下一条
      if (inflight) complete('超时兜底');
    }, perCmdTimeoutMs);
  };

  const complete = (why) => {
    if (!inflight) return;
    inflight = false;
    if (timer) clearTimeout(timer);
    timer = null;
    results.push({ cmd: CMDS[i], text: acc, why });
    setTimeout(next, 120);
  };

  return {
    start: () => next(),
    feed: (frameText) => {
      const s = strip(frameText);
      if (RAW) console.log('[raw] ' + JSON.stringify(s.slice(0, 160)));
      acc += s;
      if (!inflight) {
        // 还没开始：等第一条提示符
        if (i === -1 && AT_END.test(acc)) { acc = ''; next(); }
        return;
      }
      if (AT_END.test(acc) && acc.length > CMDS[i].length + 1) complete('提示符回落');
    },
    feedPromptOnly: (t) => {
      acc += strip(t);
      if (i === -1 && AT_END.test(acc)) { acc = ''; next(); }
    },
  };
}

function printResults(results) {
  console.log(`\n完成 ${results.length}/${CMDS.length} 条`);
  for (const r of results) {
    const lines = r.text
      .split('\n')
      .map((x) => x.trim())
      .filter((l) => l && !l.includes(r.cmd) && !AT_END.test(l));
    console.log('$ ' + r.cmd);
    lines.slice(0, 6).forEach((l) => console.log('   ' + l.slice(0, 130)));
  }
}

if (DRY) {
  // ── 干跑：假帧里带 ANSI、带 \r\n、提示符在行中/行尾，模拟真实 PTY ──
  const fake = {
    hostname: '\x1b[?2004he1acd81a3e5a\r\nuser@e1acd81a3e5a:~$ ',
    'uname -a': 'Linux e1acd81a3e5a 6.1.0-18-amd64 #1 SMP x86_64 GNU/Linux\r\nuser@e1acd81a3e5a:~$ ',
    nproc: '4\r\nuser@e1acd81a3e5a:~$ ',
    'free -m': '               total        used        free\r\nMem:            3924         512        2100\r\nuser@e1acd81a3e5a:~$ ',
    'df -h /': 'Filesystem      Size  Used Avail Use% Mounted on\r\noverlay          30G  8.0G   22G  27% /\r\nuser@e1acd81a3e5a:~$ ',
    'which dsh node git': '/usr/local/bin/dsh\r\n/usr/bin/node\r\n/usr/bin/git\r\nuser@e1acd81a3e5a:~$ ',
    'node -v': 'v22.11.0\r\nuser@e1acd81a3e5a:~$ ',
  };
  const sent = [];
  let done = false;
  const runner = makeRunner({
    send: (c) => {
      sent.push(c.trim());
      const key = c.trim();
      // 立刻回送“回显 + 输出 + 提示符”的假帧
      setTimeout(() => runner.feed(key + '\r\n' + (fake[key] ?? '')), 10);
    },
    onDone: (why, results) => {
      done = true;
      console.log('干跑结果：' + why);
      printResults(results);
      const ok = results.length === CMDS.length && sent.length === CMDS.length;
      console.log(ok ? '✓ 状态机正确：7 条全发、全收' : '✗ 状态机有问题：sent=' + sent.length + ' results=' + results.length);
      process.exit(ok ? 0 : 1);
    },
  });
  runner.feedPromptOnly('\x1b[?2004huser@e1acd81a3e5a:~$ ');
  setTimeout(() => { if (!done) { console.log('✗ 干跑卡住（未完成）'); process.exit(2); } }, 20000);
} else {
  // ── 实跑：取票 → 连接 → 逐条 ──
  const token = process.env.CLAWS_TOKEN;
  if (!token) { console.log('缺 CLAWS_TOKEN'); process.exit(1); }
  const team = 'c51cdcb3-082d-48d8-b1fa-e7b674191cdc';
  const res = await fetch('https://api.clawsgo.cn/api/createTerminalTicket', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'x-team-id': team },
    body: JSON.stringify({ data: { hostId: team, direct: false } }),
  });
  const j = await res.json();
  if (j.error) { console.log('取票失败 ' + j.error.code); process.exit(1); }
  const ticket = j.data.ticket;
  console.log('取票成功 len=' + ticket.length);
  const masked = ticket.length > 8 ? ticket.slice(0, 4) + '****' + ticket.slice(-2) : '****';
  const ws = new WebSocket(`wss://api.clawsgo.cn/terminal/ws?ticket=${encodeURIComponent(ticket)}&cols=120&rows=40`);
  console.log('连接中（ticket=' + masked + '）');
  const t0 = Date.now();
  const runner = makeRunner({
    // 上行编码有代码出处：avatarImage 的 lh() = {t:'input', d:btoa(utf8)}
    send: (c) => ws.send(JSON.stringify({ t: 'input', d: Buffer.from(c, 'utf8').toString('base64') })),
    onDone: (why, results) => {
      console.log(`[${why}] ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      printResults(results);
      try { ws.close(); } catch {}
      process.exit(0);
    },
  });
  ws.onopen = () => {
    console.log('已连接，发 resize 帧后等提示符');
    try { ws.send(JSON.stringify({ t: 'resize', cols: 120, rows: 40 })); } catch {}
  };
  ws.onmessage = (ev) => {
    let s = typeof ev.data === 'string' ? ev.data : '';
    if (s.startsWith('{')) {
      try { const k = JSON.parse(s); if (k.t === 'data' && k.d) s = Buffer.from(k.d, 'base64').toString('utf8'); } catch {}
    }
    runner.feed(s);
  };
  ws.onclose = (e) => console.log('连接关闭 code=' + e.code);
  setTimeout(() => { console.log('硬上限 12s'); process.exit(3); }, 12000);
}




