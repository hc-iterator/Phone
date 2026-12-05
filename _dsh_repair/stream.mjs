import fs from 'node:fs';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const path = process.argv[2];
const raw = fs.readFileSync(path);
const chunks = [];
await pipeline(Readable.from([raw]), zlib.createZstdDecompress(), async function* (src) {
  for await (const c of src) { chunks.push(c); yield c; }
});
const buf = Buffer.concat(chunks);
console.log('compressed:', raw.length, 'decompressed:', buf.length);
const txt = buf.toString('utf8');
const lines = txt.split('\n').filter((l) => l.trim().length);
console.log('non-empty lines:', lines.length);
let fail = 0;
for (const l of lines) { try { JSON.parse(l); } catch { fail++; } }
console.log('json parse failures:', fail);
console.log('--- first line ---');
console.log(lines[0].slice(0, 400));
console.log('--- last line ---');
console.log(lines[lines.length - 1].slice(0, 400));
