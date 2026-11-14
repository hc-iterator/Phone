// fix-apk-paths.mjs —— 把 aapt2 在 Windows 上生成的 `\` 路径改成 `/`（重新打包）
// 用法: node fix-apk-paths.mjs <in.apk> <out.apk>
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('用法: node fix-apk-paths.mjs <in.apk> <out.apk>');
  process.exit(2);
}

// 用 python 的 zipfile 重写条目名，避免引入依赖
const script = `
import sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zout:
    fixed = 0
    for item in zin.infolist():
        name = item.filename.replace('\\\\', '/')
        if name != item.filename:
            fixed += 1
        data = zin.read(item.filename)
        zout.writestr(name, data)
print('fixed', fixed)
`;
const tmp = path.join(os.tmpdir(), `fix-apk-${Date.now()}.py`);
fs.writeFileSync(tmp, script, 'utf8');
try {
  const out = execFileSync('python', [tmp, input, output], { encoding: 'utf8' });
  console.log(out.trim());
} finally {
  fs.rmSync(tmp, { force: true });
}
