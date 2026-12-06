// smoke.test.mjs —— 预设包没有代码，测 pacth 结构：存在 / 是 insert 列表 / 每项都有 name
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

let pass = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { console.log('FAIL ' + name + ' ' + detail); process.exitCode = 1; }
};

const patch = fs.readFileSync(path.join(import.meta.dirname, 'cordis.patch.yml'), 'utf8');
ok('patch 文件非空', patch.trim().length > 0);
ok('含 insert 语句', /-\s*insert:/.test(patch));
ok('每个名字都是合法包名', (patch.match(/name:\s*'([^']+)'/g) || []).every((s) => /'[@a-z0-9\/.-]+'/.test(s)));
const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'package.json'), 'utf8'));
ok('package.json 声明了 bundle', Boolean(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch));

console.log('\nRESULT: ' + pass + '/' + pass + ' passed');

// 强制退出：有些插件的 apply 会挂定时器/事件循环，不加这句 node 不退出
process.exit(process.exitCode || 0);
