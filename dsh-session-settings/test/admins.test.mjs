/**
 * 管理员名单读写自测（5 条核心 + 若干边界）
 * 跑法：node test/admins.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as A from '../lib/admins.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('PASS', name); }
  else { fail += 1; console.log('FAIL', name, extra); }
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'admins-'));
const file = A.adminsFile(home);
const S1 = 'session-aaaaaaaa-1111-2222-3333-444444444444';
const S2 = 'session-bbbbbbbb-1111-2222-3333-444444444444';

// 1 读：文件不存在 → 空数组，且不创建文件
{
  const r = A.readState(home);
  ok('1 文件不存在返回空名单且不创建文件', r.exists === false && r.state.admins.length === 0 && !fs.existsSync(file));
}

// 2 加：写两个管理员，落盘正确、有备份
{
  const v = A.validateAdmins([{ sessionId: S1, title: '项目经理' }, { sessionId: S2, title: '备份管理员' }]);
  ok('2a 两条合法名单通过校验', v.ok === true && v.value.length === 2, JSON.stringify(v));
  const w = A.writeAdmins(home, v.value, Date.parse('2026-12-06T00:00:00Z'));
  ok('2b 写入成功', w.ok === true, JSON.stringify(w));
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok('2c 落盘内容正确', back.admins.length === 2 && back.admins[0].sessionId === S1 && back.admins[0].title === '项目经理', JSON.stringify(back));
  // 第一次写时文件还不存在，不该有备份；改一次之后才该出现 .bak-admins-
  A.writeAdmins(home, A.validateAdmins([{ sessionId: S1, title: '项目经理' }, { sessionId: S2, title: '再改一次' }]).value);
  ok('2d 覆盖写之前留 .bak-admins- 备份', fs.readdirSync(path.dirname(file)).some((n) => n.includes('.bak-admins-')));
}

// 3 删：退成一个管理员
{
  const v = A.validateAdmins([{ sessionId: S2, title: '备份管理员' }]);
  const w = A.writeAdmins(home, v.value);
  ok('3 删到 1 个成功', w.ok === true && A.isAdmin(home, S2) === true && A.isAdmin(home, S1) === false);
}

// 4 删到 0 被拒（文案固定）
{
  const v = A.validateAdmins([]);
  ok('4 删到 0 被拒且文案固定',
    v.ok === false && v.error === A.ZERO_ADMIN_MESSAGE && /至少保留 1 个管理员/.test(v.error),
    JSON.stringify(v));
  ok('4b 拒绝后名单没有被改写（仍是 1 个）', A.readState(home).state.admins.length === 1);
}

// 5 非管理员被拒（这里测判定函数；HTTP 层在 index.js 用同一函数）
{
  ok('5 非管理员 isAdmin=false', A.isAdmin(home, S1) === false);
  ok('5b 管理员 isAdmin=true', A.isAdmin(home, S2) === true);
  ok('5c 空 id 一律 false', A.isAdmin(home, '') === false && A.isAdmin(home, null) === false);
}

// 边界：非法 id / 重复
{
  const bad = A.validateAdmins([{ sessionId: 'not-a-session', title: 'x' }]);
  ok('6 非法 sessionId 被拒', bad.ok === false && /非法/.test(bad.error), JSON.stringify(bad));
  const dup = A.validateAdmins([{ sessionId: S1 }, { sessionId: S1, title: '重复' }]);
  ok('6b 重复 sessionId 被拒', dup.ok === false && /重复/.test(dup.error), JSON.stringify(dup));
  const notArray = A.validateAdmins('x');
  ok('6c 非数组被拒', notArray.ok === false);
}

// 边界：坏 JSON 不覆写
{
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'admins-bad-'));
  const f2 = A.adminsFile(home2);
  fs.mkdirSync(path.dirname(f2), { recursive: true });
  fs.writeFileSync(f2, '{ 坏掉的 json', 'utf8');
  const r = A.readState(home2);
  ok('7 坏文件被识别为 corrupt', r.corrupt === true);
  const w = A.writeAdmins(home2, [{ sessionId: S1, title: '' }]);
  ok('7b 坏文件拒绝覆写', w.ok === false && /拒绝覆写/.test(w.error), JSON.stringify(w));
  ok('7c 坏文件原样保留', fs.readFileSync(f2, 'utf8') === '{ 坏掉的 json');
}

// 原子性痕迹：临时文件不残留
{
  ok('8 写后没有残留 .tmp', !fs.readdirSync(path.dirname(file)).some((n) => n.endsWith('.tmp')));
  ok('8b state.json 仍是合法 JSON', (() => { try { JSON.parse(fs.readFileSync(file, 'utf8')); return true; } catch { return false; } })());
}

fs.rmSync(home, { recursive: true, force: true });

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exit(fail === 0 ? 0 : 1);
