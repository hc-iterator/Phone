import fs from 'node:fs';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function decodeAll(path) {
  const raw = fs.readFileSync(path);
  const marks = [];
  let i = 0;
  for (;;) {
    const j = raw.indexOf(MAGIC, i);
    if (j < 0) break;
    marks.push(j);
    i = j + 4;
  }
  const bounds = [...marks, raw.length];
  const parts = [];
  let start = 0;
  let k = 0;
  while (start < raw.length && k < bounds.length) {
    let done = false;
    for (let e = k; e < bounds.length; e += 1) {
      if (bounds[e] <= start) continue;
      try {
        parts.push(zlib.zstdDecompressSync(raw.subarray(start, bounds[e])));
        start = bounds[e];
        k = e + 1;
        done = true;
        break;
      } catch { /* extend */ }
    }
    if (!done) break;
  }
  return Buffer.concat(parts).toString('utf8');
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// mirror of mapEventMessages: returns [label, message] pairs
function slots(ev) {
  const data = ev.data;
  if (!isObj(data)) return [];
  const out = [];
  const t = ev.type;
  if (t === 'user/message') out.push(['data', data]);
  else if (t === 'developer/message' || t === 'system/message' || t === 'assistant/message' || t === 'tool/result') out.push(['data.message', data.message]);
  else if (t === 'agent/inbox/spliced') {
    if (Array.isArray(data.inserted)) data.inserted.forEach((m, i) => out.push([`data.inserted[${i}]`, m]));
  } else if (t === 'session/title-llm-request') {
    if (Array.isArray(data.messages)) data.messages.forEach((m, i) => out.push([`data.messages[${i}]`, m]));
  }
  return out;
}

const path = process.argv[2];
const lines = decodeAll(path).split('\n').filter((l) => l.trim().length);

let checked = 0;
const bad = [];
const byType = new Map();

for (let li = 0; li < lines.length; li += 1) {
  let ev;
  try { ev = JSON.parse(lines[li]); } catch { continue; }
  if (!ev || ev.type === 'session') continue;
  for (const [label, msg] of slots(ev)) {
    checked += 1;
    if (!isObj(msg)) {
      bad.push({ li, type: ev.type, seq: ev.seq, label, reason: 'message-not-object', raw: JSON.stringify(msg)?.slice(0, 200) });
      continue;
    }
    const src = msg.source;
    let reason = null;
    if (!isObj(src)) reason = 'source-not-object';
    else if (typeof src.kind !== 'string' || src.kind.length === 0) reason = 'kind-missing-or-empty';
    else if (src.kind === 'plugin') reason = 'kind-plugin';
    if (reason) {
      byType.set(ev.type, (byType.get(ev.type) || 0) + 1);
      bad.push({ li, type: ev.type, seq: ev.seq, label, reason, source: JSON.stringify(src)?.slice(0, 160), role: msg.role, keys: Object.keys(msg).join(',') });
    }
  }
}

console.log('file:', path);
console.log('lines:', lines.length, 'message slots checked:', checked, 'violations:', bad.length);
console.log('by event type:', JSON.stringify([...byType.entries()]));
for (const b of bad.slice(0, 10)) console.log('\n', JSON.stringify(b, null, 2));
