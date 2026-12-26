/** lib/workspace.js 自测：init / clean / find / delete / push */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as W from '../lib/workspace.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
process.env.DSH_HOME = HOME;
const CODE = path.join(HOME, 'proj', 'code');
fs.mkdirSync(CODE, { recursive: true });
fs.writeFileSync(path.join(CODE, 'a.txt'), 'v1', 'utf8');
fs.mkdirSync(path.join(CODE, 'sub'), { recursive: true });
fs.writeFileSync(path.join(CODE, 'sub', 'b.txt'), 'b1', 'utf8');

// ① init
const i1 = await W.init({ home: HOME, name: 'ws-a', codeDir: CODE });
check('① init 成功', i1.ok === true, JSON.stringify(i1));
check('① workspaceid 是 4 位 hex', W.WORKSPACE_ID_RE.test(i1.workspaceid), i1.workspaceid);
check('① 落在 workspaces/<id> 下', i1.path.includes(path.join('dsh-task-manage', 'workspaces')), i1.path);
check('① 代码被复制/克隆过来', fs.readFileSync(path.join(i1.codePath, 'a.txt'), 'utf8') === 'v1' && fs.existsSync(path.join(i1.codePath, 'sub', 'b.txt')));
check('① 记录了模式（clone 或 mirror）', ['clone', 'mirror'].includes(i1.mode), i1.mode);

// ② 重名拒
const i2 = await W.init({ home: HOME, name: 'ws-a', codeDir: CODE });
check('② 重名被拒', i2.ok === false && i2.code === 'name_taken', JSON.stringify(i2));

// ③ 非法名字拒
const i3 = await W.init({ home: HOME, name: '../evil', codeDir: CODE });
check('③ 越界名字被拒', i3.ok === false && i3.code === 'bad_name', JSON.stringify(i3));

// ④ 第二个工作区 id 不同
const i4 = await W.init({ home: HOME, name: 'ws-b', codeDir: CODE });
check('④ 第二份 id 不同', i4.ok === true && i4.workspaceid !== i1.workspaceid, `${i1.workspaceid} / ${i4.workspaceid}`);

// ⑤ clean：丢掉工作区改动，用 /code 覆盖
fs.writeFileSync(path.join(i1.codePath, 'a.txt'), '工作区改过了', 'utf8');
fs.writeFileSync(path.join(i1.codePath, 'extra.txt'), '临时文件', 'utf8');
const c1 = await W.clean({ home: HOME, name: 'ws-a' });
check('⑤ clean 成功', c1.ok === true, JSON.stringify(c1));
check('⑤ 改动被覆盖回源内容', fs.readFileSync(path.join(i1.codePath, 'a.txt'), 'utf8') === 'v1');
check('⑤ 多出来的文件被清掉', fs.existsSync(path.join(i1.codePath, 'extra.txt')) === false);
check('⑤ 报告丢弃了多少文件（a.txt + sub/b.txt + extra.txt = 3）', c1.discarded === 3, String(c1.discarded));

// ⑥ find：id / 正则 / time
const f1 = W.find({ home: HOME, id: i1.workspaceid });
check('⑥ 按 id 找到 1 条', f1.ok === true && f1.total === 1 && f1.items[0].name === 'ws-a', JSON.stringify(f1.total));
const f2 = W.find({ home: HOME, nameRe: '^ws-' });
check('⑥ 正则找到 2 条', f2.total === 2, String(f2.total));
const f3 = W.find({ home: HOME, time: Date.now() + 60000 });
check('⑥ time 过滤（未来）⇒ 0 条', f3.total === 0);

// ⑦ push：工作区内容同步回 /code
fs.writeFileSync(path.join(i1.codePath, 'new.txt'), '工作区新增', 'utf8');
const p1 = await W.push({ home: HOME, id: i1.workspaceid });
check('⑦ push 成功', p1.ok === true, JSON.stringify(p1));
check('⑦ /code 收到了新文件', fs.existsSync(path.join(CODE, 'new.txt')));

// ⑧ delete
const d1 = await W.remove({ home: HOME, name: 'ws-b' });
check('⑧ 删除成功', d1.ok === true && d1.workspaceid === i4.workspaceid, JSON.stringify(d1));
check('⑧ 目录真的没了', fs.existsSync(i4.path) === false);
check('⑧ 注册表里也没了', W.find({ home: HOME, name: 'ws-b' }).total === 0);

// ⑨ 找不到的统一报错
check('⑨ clean 未知 ⇒ not_found', (await W.clean({ home: HOME, name: 'nope' })).code === 'not_found');
check('⑨ push 未知 ⇒ not_found', (await W.push({ home: HOME, name: 'nope' })).code === 'not_found');
check('⑨ delete 未知 ⇒ not_found', (await W.remove({ home: HOME, name: 'nope' })).code === 'not_found');

// ⑩ 注册表落盘且结构正确
const reg = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-task-manage', 'workspaces.json'), 'utf8'));
check('⑩ 注册表 version=1 且有 items', reg.version === 1 && Object.keys(reg.items).length === 1, JSON.stringify(Object.keys(reg.items)));
check('⑩ push 留了记录', (reg.items[i1.workspaceid].pushes || []).length === 1);

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
