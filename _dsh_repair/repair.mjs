import fs from 'node:fs';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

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
        frames.push({ start, end: bounds[e], text: out.toString('utf8') });
        start = bounds[e];
        k = e + 1;
        done = true;
        break;
      } catch { /* extend */ }
    }
    if (!done) throw new Error('frame split failed at ' + start);
  }
  return frames;
}

function slotsOf(ev) {
  const data = ev.data;
  if (!isObj(data)) return [];
  const t = ev.type;
  if (t === 'user/message') return [[data]];
  if (t === 'developer/message' || t === 'system/message' || t === 'assistant/message' || t === 'tool/result') return [data.message];
  if (t === 'agent/inbox/spliced' && Array.isArray(data.inserted)) return data.inserted;
  if (t === 'session/title-llm-request' && Array.isArray(data.messages)) return data.messages;
  return [];
}

function needsFix(msg) {
  if (!isObj(msg)) return false;
  const s = msg.source;
  return !isObj(s) || typeof s.kind !== 'string' || s.kind.length === 0 || s.kind === 'plugin';
}

function kindFor(text) {
  if (typeof text === 'string' && /^任务task-/.test(text)) return 'session-task-manage';
  return 'session-task-manage';
}

const file = process.argv[2];
const apply = process.argv.includes('--apply');
const raw = fs.readFileSync(file);
const frames = splitFrames(raw);

let fixed = 0;
let touchedFrames = 0;
const out = [];

for (const f of frames) {
  const lines = f.text.split('\n');
  let changed = false;
  const rebuilt = lines.map((line) => {
    if (!line.trim()) return line;
    let ev;
    try { ev = JSON.parse(line); } catch { return line; }
    if (ev.type === 'session') return line;
    let localChange = false;
    for (const msg of slotsOf(ev)) {
      if (!needsFix(msg)) continue;
      const text = Array.isArray(msg.content) ? msg.content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('') : '';
      if (msg.id === undefined) msg.id = randomUUID();
      msg.source = { kind: 'agent-message', form: 'relay', senderSessionId: kindFor(text) };
      localChange = true;
      fixed += 1;
    }
    if (!localChange) return line;
    changed = true;
    return JSON.stringify(ev);
  });
  if (!changed) {
    out.push(raw.subarray(f.start, f.end));
  } else {
    touchedFrames += 1;
    out.push(zlib.zstdCompressSync(Buffer.from(rebuilt.join('\n'), 'utf8')));
  }
}

console.log(`file: ${file}`);
console.log(`frames: ${frames.length}, touched: ${touchedFrames}, messages repaired: ${fixed}`);

if (!apply) {
  console.log('DRY RUN — 加 --apply 才会落盘');
} else if (fixed === 0) {
  console.log('无需修改，未写盘');
} else {
  const bak = `${file}.bak-repair-${Date.now()}`;
  fs.copyFileSync(file, bak);
  const tmp = `${file}.repair-tmp`;
  fs.writeFileSync(tmp, Buffer.concat(out));
  fs.renameSync(tmp, file);
  console.log('backup:', bak);
  console.log('written:', file, fs.statSync(file).size, 'bytes');
}
