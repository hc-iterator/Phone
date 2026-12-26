// eventloop.test.mjs —— 回归：G4-04 心跳的标题查找必须 async，不能挡主线程
// 跑法：node eventloop.test.mjs（TEMP 需可写；只用临时 DSH_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-evloop-'));
const HOME = path.join(ROOT, 'home');
const TMP = path.join(ROOT, 'tmp');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.DSH_HOME = HOME;
process.env.TEMP = TMP;
process.env.TMP = TMP;

let passed = 0;
function ok(name, cond, detail = '') {
  assert.ok(cond, name + (detail ? ' :: ' + detail : ''));
  passed += 1;
  console.log('  PASS ' + name);
}

const SESSION = 'session-12345678-1234-1234-1234-123456789abc';
const dir = path.join(HOME, 'sessions', 'ws-demo', SESSION);
fs.mkdirSync(dir, { recursive: true });
const frames = [
  { type: 'session/created', data: { id: SESSION } },
  { type: 'session/title', data: { title: '异步心跳测试' } },
  { type: 'user/message', data: { text: 'hi' } },
];
fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'),
  Buffer.concat(frames.map((o) => zstdCompressSync(Buffer.from(JSON.stringify(o) + '\n', 'utf8')))));

const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href);

// 1) sessionTitle 现在是 async：返回 Promise，等它完成期间 timer 必须能跑。
let ticked = false;
const t = setTimeout(() => { ticked = true; }, 0);
const titleP = mod.sessionTitle(SESSION);
ok('sessionTitle 返回 Promise', titleP && typeof titleP.then === 'function');
const title = await titleP;
clearTimeout(t);
ok('标题正确', title === '异步心跳测试', String(title));
ok('sessionTitle 期间 timer 已触发（不阻塞）', ticked === true);

// 2) heartbeatTick 是 async；旧同步版会先把整份日志解完才轮到 timer。
//    让它必须走回退路径（删掉投影缓存）— 这里本来就没有缓存。
const agents = [{ id: SESSION, status: 'running' }];
let ticked2 = false;
const t2 = setTimeout(() => { ticked2 = true; }, 0);
const hbP = mod.heartbeatTick(agents, new Date());
ok('heartbeatTick 返回 Promise', hbP && typeof hbP.then === 'function');
const hb = await hbP;
clearTimeout(t2);
ok('心跳写入成功', hb.written === true && hb.reason === 'changed', JSON.stringify(hb));
ok('心跳期间 timer 已触发（不阻塞）', ticked2 === true);
const state = JSON.parse(fs.readFileSync(path.join(HOME, 'resume', 'state.json'), 'utf8'));
ok('快照标题来自异步日志解析', state.sessions[0].title === '异步心跳测试', JSON.stringify(state.sessions[0]));

// 3) 文件不存在时也要 async 返回 null，不应抛。
ok('找不到的会话 async 返回 null', (await mod.sessionTitle('session-00000000-0000-0000-0000-000000000000')) === null);

try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
console.log(`\nRESULT: ${passed}/${passed} passed`);
