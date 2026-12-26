// eventloop.test.mjs —— 回归：G4-01 不许再在 apply()/scan 里同步阻塞主线程
// 跑法：node eventloop.test.mjs（TEMP 需可写；本测试只用临时 DSH_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-evloop-'));
const HOME = path.join(ROOT, 'home');
const SESSIONS = path.join(HOME, 'sessions');
process.env.DSH_HOME = HOME;

let passed = 0;
function ok(name, cond, detail = '') {
  assert.ok(cond, name + (detail ? ' :: ' + detail : ''));
  passed += 1;
  console.log('  PASS ' + name);
}

function frame(obj) {
  return zstdCompressSync(Buffer.from(JSON.stringify(obj) + '\n', 'utf8'));
}

// 两个骨架完全真实的会话：一个只有 header+policy（空草稿），一个有 user/message（有工作）。
function makeSession(ws, id, events, old = true) {
  const dir = path.join(SESSIONS, ws, id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(file, Buffer.concat(events.map(frame)));
  if (old) {
    const t = new Date(Date.now() - 2 * 3600 * 1000); // 2h 前 → 过 minAgeHours:1
    fs.utimesSync(file, t, t);
  }
  return dir;
}

const emptyDir = makeSession('ws-a', 'session-empty-1', [
  { type: 'session/created', data: { id: 'session-empty-1' } },
  { type: 'permission/preset', data: {} },
]);
const workDir = makeSession('ws-b', 'session-work-1', [
  { type: 'session/created', data: { id: 'session-work-1' } },
  { type: 'user/message', data: { text: 'hi' } },
]);
const freshDir = makeSession('ws-c', 'session-fresh-1', [
  { type: 'session/created', data: { id: 'session-fresh-1' } },
], false);

const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href);

const tools = [];
const cleanups = [];
const ctx = {
  effect(cb) { const c = cb(); if (typeof c === 'function') cleanups.push(c); return c; },
  tools: { register(def) { tools.push(def); return undefined; } },
};

// 1) apply 立刻返回：不再在加载钩子里同步扫全部日志。
const t0 = performance.now();
await mod.apply(ctx);
const applyMs = performance.now() - t0;
ok('apply 注册两个工具', tools.length === 2, String(tools.length));
ok('apply 立即返回（< 1000ms，不跑全量扫描）', applyMs < 1000, applyMs.toFixed(1) + 'ms');

const scanTool = tools.find((t) => t.name === 'session_gc_scan');
const applyTool = tools.find((t) => t.name === 'session_gc_apply');
ok('scan/apply 工具都存在', !!scanTool && !!applyTool);

// 2) 工具扫描期间定时器必须能跑：旧同步版会先跑完整个扫描才轮到 timer。
let ticked = false;
const timer = setTimeout(() => { ticked = true; }, 0);
const scanP = scanTool.execute({ minAgeHours: 1 }, { agent: { id: 'session-current' } });
ok('async scan 把控制权交回事件循环', !ticked); // 刚调用时还没 await，正常
const scanRes = await scanP;
clearTimeout(timer);
ok('扫描完成且定时器在扫描期间已触发（非阻塞）', ticked === true);
ok('扫描结果正确：只算空草稿', /总会话 3 个/.test(scanRes.text) && /有对话 1/.test(scanRes.text) && /可清理候选：1 个/.test(scanRes.text), scanRes.text);

// 3) apply:true 异步搬移：空草稿被 move 到 trash，有工作/太新的保持不动。
const applyRes = await applyTool.execute({ apply: true, minAgeHours: 1 }, { agent: { id: 'session-current' } });
ok('apply:true 成功', applyRes.ok === true, applyRes.text);
ok('空草稿已被移走', !fs.existsSync(emptyDir));
ok('有工作的会话未动', fs.existsSync(workDir));
ok('太新的会话未动（emptyFresh）', fs.existsSync(freshDir));
const trashRoot = path.join(HOME, 'trash', 'session-gc');
const stamps = fs.readdirSync(trashRoot);
ok('回收站里能找到它', stamps.length === 1 && fs.existsSync(path.join(trashRoot, stamps[0], 'session-empty-1')));

// 4) idle scan 期间多次 timers：证明目录读/stat/解压都不是同步整段。
let ticks = 0;
const iv = setInterval(() => { ticks += 1; }, 1);
await scanTool.execute({ minAgeHours: 0 }, { agent: { id: 'session-current' } });
clearInterval(iv);
ok('异步扫描期间 1ms 定时器有机会跑', ticks >= 1, 'ticks=' + ticks);

for (const c of cleanups) { try { c(); } catch {} }
try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
console.log(`\nRESULT: ${passed}/${passed} passed  applyMs=${applyMs.toFixed(1)}`);
