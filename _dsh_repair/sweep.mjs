import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const root = process.argv[2] || 'C:/固态盘秘钥/.dsh/sessions';

function splitFrames(raw) {
  const marks = [];
  let i = 0;
  for (;;) {
    const j = raw.indexOf(MAGIC, i);
    if (j < 0) break;
    marks.push(j);
    i = j + 4;
  }
  const bounds = [...marks, raw.length];
  const frames = [];
  let start = 0;
  let k = 0;
  while (start < raw.length && k < bounds.length) {
    let done = false;
    for (let e = k; e < bounds.length; e += 1) {
      if (bounds[e] <= start) continue;
      try {
        const out = zlib.zstdDecompressSync(raw.subarray(start, bounds[e]));
        frames.push(out.toString('utf8'));
        start = bounds[e];
        k = e + 1;
        done = true;
        break;
      } catch { /* extend */ }
    }
    if (!done) break;
  }
  return frames;
}

function slotsOf(ev) {
  const data = ev.data;
  if (!isObj(data)) return [];
  const t = ev.type;
  if (t === 'user/message') return [data];
  if (t === 'developer/message' || t === 'system/message' || t === 'assistant/message' || t === 'tool/result') return [data.message];
  if (t === 'agent/inbox/spliced' && Array.isArray(data.inserted)) return data.inserted;
  if (t === 'session/title-llm-request' && Array.isArray(data.messages)) return data.messages;
  return [];
}

const files = [];
for (const ws of fs.readdirSync(root, { withFileTypes: true })) {
  if (!ws.isDirectory()) continue;
  const wsPath = path.join(root, ws.name);
  for (const sess of fs.readdirSync(wsPath, { withFileTypes: true })) {
    if (!sess.isDirectory()) continue;
    const f = path.join(wsPath, sess.name, 'session.v4.jsonl.zstd');
    if (fs.existsSync(f)) files.push(f);
  }
}

console.log('logs to scan:', files.length);
let badFiles = 0;
let badMsgs = 0;
let n = 0;
for (const f of files) {
  n += 1;
  let txt = '';
  try {
    txt = splitFrames(fs.readFileSync(f)).join('');
  } catch (e) {
    console.log(`[DECODE FAIL] ${f}: ${e.message}`);
    badFiles += 1;
    continue;
  }
  let local = 0;
  const kinds = new Map();
  for (const line of txt.split('\n')) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type === 'session') continue;
    for (const msg of slotsOf(ev)) {
      if (!isObj(msg)) { local += 1; kinds.set('not-object', (kinds.get('not-object') || 0) + 1); continue; }
      const s = msg.source;
      if (!isObj(s) || typeof s.kind !== 'string' || s.kind.length === 0 || s.kind === 'plugin') {
        local += 1;
        kinds.set(`${ev.type}`, (kinds.get(`${ev.type}`, 0) || 0) + 1);
      }
    }
  }
  if (local) {
    badFiles += 1;
    badMsgs += local;
    console.log(`[BAD] ${f}  msgs=${local}  ${JSON.stringify([...kinds.entries()])}`);
  }
  if (n % 50 === 0) console.log(`... scanned ${n}/${files.length}`);
}
console.log(`\nDONE. files=${files.length} badFiles=${badFiles} badMessages=${badMsgs}`);
