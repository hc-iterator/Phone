import fs from 'node:fs';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function splitFrames(raw) {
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
        frames.push({ start, end: bounds[e], text: out.toString('utf8') });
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

export function slotsOf(ev) {
  const data = ev.data;
  if (!isObj(data)) return [];
  const t = ev.type;
  const out = [];
  if (t === 'user/message') out.push(['data', data]);
  else if (t === 'developer/message' || t === 'system/message' || t === 'assistant/message' || t === 'tool/result') out.push(['data.message', data.message]);
  else if (t === 'agent/inbox/spliced' && Array.isArray(data.inserted)) data.inserted.forEach((m, i) => out.push([`data.inserted[${i}]`, m]));
  else if (t === 'session/title-llm-request' && Array.isArray(data.messages)) data.messages.forEach((m, i) => out.push([`data.messages[${i}]`, m]));
  return out;
}

export function sourceProblem(msg) {
  if (!isObj(msg)) return 'message-not-object';
  const src = msg.source;
  if (!isObj(src)) return 'source-missing';
  if (typeof src.kind !== 'string' || src.kind.length === 0) return 'kind-empty';
  if (src.kind === 'plugin') return 'kind-plugin';
  return null;
}

if (process.argv[2]) {
  const path = process.argv[2];
  const frames = splitFrames(fs.readFileSync(path));
  let n = 0;
  for (const [fi, f] of frames.entries()) {
    for (const line of f.text.split('\n')) {
      if (!line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'session') continue;
      for (const [label, msg] of slotsOf(ev)) {
        const p = sourceProblem(msg);
        if (p) {
          n += 1;
          console.log(`\n[FRAME ${fi}] type=${ev.type} seq=${ev.seq} slot=${label} problem=${p}`);
          console.log('EVENT:', line.slice(0, 1200));
        }
      }
    }
  }
  console.log(`\nTOTAL VIOLATIONS: ${n}`);
}
