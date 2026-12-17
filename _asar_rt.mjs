import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const asar = 'C:/Users/Chen/Desktop/Pico/PicoPhone/ClawsGO-Science/resources/app.asar';
const work = process.argv[2];
const src = fs.readFileSync(asar);
const jsonLen = src.readUInt32LE(12);
const base = 16 + jsonLen;
const header = JSON.parse(src.subarray(16, 16 + jsonLen).toString('utf8'));
const files = [];
(function walk(n, p) { for (const [k, v] of Object.entries(n.files || {})) { const q = p ? p + '/' + k : k; if (v.files) walk(v, q); else files.push({ path: q, size: v.size, offset: v.offset, unpacked: v.unpacked }); } })(header, '');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const usable = files.filter(f => !f.unpacked);
console.log('old sha256', sha(src), 'files', files.length, 'unpacked', files.length - usable.length, 'base', base);

const unpackDir = path.join(work, 'unpacked');
fs.rmSync(unpackDir, { recursive: true, force: true });
for (const f of usable) {
  const dst = path.join(unpackDir, f.path);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, src.subarray(base + Number(f.offset), base + Number(f.offset) + f.size));
}
console.log('unpacked', usable.length, 'to', unpackDir);

// repack from unpacked dir into a fresh Buffer, same header/layout
const out = Buffer.alloc(src.length);
src.copy(out, 0, 0, base);
let bad = 0;
for (const f of usable) {
  const data = fs.readFileSync(path.join(unpackDir, f.path));
  if (data.length !== f.size) { bad++; continue; }
  data.copy(out, base + Number(f.offset));
}
console.log('size mismatch', bad);
const newPath = path.join(work, 'app.repacked.asar');
fs.writeFileSync(newPath, out);
console.log('new sha256', sha(out), 'identical', Buffer.compare(out, src) === 0);

// verify: re-extract from repacked and compare with unpacked
let ok = 0, ng = 0;
for (const f of usable) {
  const p = path.join(unpackDir, f.path);
  const a = out.subarray(base + Number(f.offset), base + Number(f.offset) + f.size);
  if (Buffer.compare(a, fs.readFileSync(p)) === 0) ok++; else ng++;
}
console.log('re-extract compare ok', ok, 'bad', ng);
