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

function* walk(node, path = '$') {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) yield* walk(node[i], `${path}[${i}]`);
    return;
  }
  yield [path, node];
  for (const [k, v] of Object.entries(node)) yield* walk(v, `${path}.${k}`);
}

const path = process.argv[2];
const txt = decodeAll(path);
const lines = txt.split('\n').filter((l) => l.trim().length);

const violations = [];
const stats = { messages: 0, badSource: 0, noSource: 0, pluginKind: 0, emptyKind: 0 };

for (let li = 0; li < lines.length; li += 1) {
  let ev;
  try { ev = JSON.parse(lines[li]); } catch { continue; }
  for (const [p, node] of walk(ev)) {
    if (typeof node.role !== 'string' || !Array.isArray(node.content)) continue;
    stats.messages += 1;
    const src = node.source;
    let reason = null;
    if (src === undefined) { reason = 'no-source'; stats.noSource += 1; }
    else if (src === null || typeof src !== 'object' || Array.isArray(src)) { reason = 'source-not-object'; stats.noSource += 1; }
    else if (typeof src.kind !== 'string' || src.kind.length === 0) { reason = 'kind-missing-or-empty'; stats.emptyKind += 1; }
    else if (src.kind === 'plugin') { reason = 'kind-plugin'; stats.pluginKind += 1; }
    if (reason) {
      stats.badSource += 1;
      if (violations.length < 12) {
        violations.push({ line: li, type: ev.type, seq: ev.seq, path: p, role: node.role, reason, source: JSON.stringify(src)?.slice(0, 200), sample: JSON.stringify(node).slice(0, 300) });
      }
    }
  }
}

console.log('file:', path);
console.log('lines:', lines.length);
console.log(JSON.stringify(stats, null, 2));
for (const v of violations) {
  console.log('\n--- violation ---');
  for (const [k, val] of Object.entries(v)) console.log(`  ${k}: ${val}`);
}
