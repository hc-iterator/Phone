// 接口可暂停化 · 自测（不碰硬件）。用法: node _pause_selftest.mjs
import { spawn } from 'node:child_process';
import { createGate, pausableTimeout, gates } from './pause-core.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = [];
const ok = (name, pass, detail = '') => { out.push(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!pass) process.exitCode = 1; };

// 1) 计时器：暂停期间冻结，恢复后继续倒计时并触发。
{
  const gate = createGate();
  let fired = false;
  pausableTimeout(gate, () => { fired = true; }, 250);
  await sleep(80);
  await gate.pause();
  await sleep(500);
  ok('timer frozen while paused', fired === false, `fired=${fired}`);
  await gate.resume();
  await sleep(350);
  ok('timer fires after resume', fired === true, `fired=${fired}`);
  ok('gate is a gate map-candidate', gates instanceof Map);
}

// 2) 真进程：NtSuspendProcess 挂起后不再产生输出，恢复后继续输出（没被杀）。
{
  const gate = createGate();
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>process.stdout.write("tick\\n"),100)'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let ticks = 0;
  child.stdout.on('data', (d) => { ticks += d.toString().split('tick').length - 1; });
  gate.trackChild(child);
  await sleep(1500);
  const before = ticks;
  ok('child ticks before pause', before >= 2, `ticks=${before}`);
  const t0 = Date.now();
  const paused = await gate.pause();
  const pauseMs = Date.now() - t0;
  ok('pause returned ok', paused === true, `pauseMs=${pauseMs}`);
  const atPause = ticks;
  await sleep(700);
  const during = ticks;
  ok('child suspended (no ticks while paused)', during - atPause <= 1, `delta=${during - atPause} (atPause=${atPause})`);
  ok('child still alive while paused', child.exitCode === null, `exitCode=${child.exitCode}`);
  await gate.resume();
  await sleep(550);
  ok('child resumes ticking (not killed)', ticks > during, `before=${during} after=${ticks}`);
  child.kill();
  await sleep(50);
}

console.log(out.join('\n'));
