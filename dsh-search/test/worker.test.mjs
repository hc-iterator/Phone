// 2026-12-31：经 search-worker.js 真跑一遍：进度消息能到、取消能停、结果形状不变。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { Worker } from 'node:worker_threads';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-search-worker-'));
process.env.DSH_HOME = tmp;
fs.mkdirSync(path.join(tmp, 'search'), { recursive: true });
const realTok = 'C:/固态盘秘钥/.dsh/search/tokenizer.json';
if (fs.existsSync(realTok)) fs.copyFileSync(realTok, path.join(tmp, 'search', 'tokenizer.json'));

function mkSession(id, text) {
  const dir = path.join(tmp, 'sessions', 'ws1', 'session-' + id);
  fs.mkdirSync(dir, { recursive: true });
  const frames = [
    zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', version: 4, id }) + '\n')),
    zstdCompressSync(Buffer.from(JSON.stringify({ type: 'user/message', time: Date.now(), data: { content: [{ type: 'text', text }] } }) + '\n')),
  ];
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(frames));
}
mkSession('w1', 'worker 测试一：波特率烧写');
mkSession('w2', 'worker 测试二 hello worker');

const w = new Worker(new URL('../search-worker.js', import.meta.url));
const progress = [];
const pending = new Map();
w.on('message', (m) => {
  if (m && m.type === 'reindex-progress') { progress.push(m); if (pending.get('onProgress')) pending.get('onProgress')(m); return; }
  const r = pending.get(m.id); if (r) { pending.delete(m.id); r.resolve(m); }
});
const rpc = (id, op, args) => new Promise((resolve) => { pending.set(id, { resolve }); w.postMessage({ id, op, args }); });

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + ' ' + d); } };

const res1 = await rpc(1, 'reindex', {});
ok('worker reindex 成功', res1.ok && res1.result && res1.result.ok === true, JSON.stringify(res1).slice(0, 300));
ok('收到进度消息', progress.length >= 2, 'progress=' + progress.length);

// 取消：给一个新文件，发 reindex 后收到第一条进度就发 cancel
mkSession('w3', 'worker 测试三 待取消');
let sentCancel = false;
pending.set('onProgress', (m) => { if (!sentCancel) { sentCancel = true; w.postMessage({ op: 'cancel' }); } });
const res2 = await rpc(2, 'reindex', {});
pending.delete('onProgress');
ok('取消：返回 cancelled=true 且提前停', res2.ok && res2.result && res2.result.cancelled === true && res2.result.done < res2.result.total, JSON.stringify(res2.result || res2).slice(0, 300));

let exited = false;
w.once('exit', () => { exited = true; });
await w.terminate();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
