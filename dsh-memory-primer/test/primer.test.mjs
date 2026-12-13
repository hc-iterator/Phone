/** dsh-memory-primer v0.2 自测：真实库读取 / 同步 text / 缓存与指纹 / 字数上限 / 缺库不崩 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as P from '../index.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

// 沙箱 HOME：造一份"真实结构"的库
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'primer2-'));
process.env.DSH_HOME = HOME;
fs.mkdirSync(path.join(HOME, 'projectdb'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'task-memory', 'tasks'), { recursive: true });

const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(path.join(HOME, 'projectdb', 'project.db'));
db.exec(`create table events(id integer primary key, at integer, kind text, subject text, summary text, source_session text, refs text, created_at integer);
create table facts(id integer primary key, subject text, attribute text, value text, unit text, source text, confidence text, source_session text, created_at integer, updated_at integer, version integer, deleted_at integer);`);
db.prepare('insert into events(at,kind,subject,summary) values(?,?,?,?)').run(1797000000000, 'incident', '事故甲', '误删了状态文件');
db.prepare('insert into events(at,kind,subject,summary) values(?,?,?,?)').run(1797000100000, 'decision', '决定乙', '改成原子写');
db.prepare('insert into facts(subject,attribute,value,unit,confidence,updated_at) values(?,?,?,?,?,?)').run('任务库', '结构', 'version+tasks', null, '高', 1797000200000);
db.close();

fs.writeFileSync(path.join(HOME, 'task-memory', 'index.json'), JSON.stringify([
  { id: 'tm-a', kind: 'tombstone', level: 'L1', tokens: 100, oneLine: 'tm-a [L1] 已完成的活', closedAt: '2026-12-06T00:00:00.000Z' },
]), 'utf8');
fs.writeFileSync(path.join(HOME, 'task-memory', 'tasks', 'tm-b.json'), JSON.stringify({
  id: 'tm-b', kind: 'task-card', level: 'L2', goal: '把记忆底稿做成自动汇总', status: 'open', pinned: false, card: { result: '' },
}), 'utf8');

// ① 三处数据都读到了
const c1 = P._internals.collectPrimer({ home: HOME });
check('① 读到高危事件', c1.body.includes('事故甲'), c1.counts && JSON.stringify(c1.counts));
check('① 读到事件时间线', c1.body.includes('决定乙'));
check('① 读到高危事实', c1.body.includes('任务库.结构'));
check('① 读到活跃卡', c1.body.includes('tm-b') && c1.body.includes('记忆底稿'));
check('① 读到墓碑索引', c1.body.includes('tm-a'));
check('① counts 对得上', c1.counts.incidents === 1 && c1.counts.events === 2 && c1.counts.facts === 1 && c1.counts.cards === 1 && c1.counts.tombstones === 1, JSON.stringify(c1.counts));

// ② 字数上限
const c2 = P._internals.collectPrimer({ home: HOME, opts: { maxChars: 60 } });
check('② 超限截断并标注', c2.truncated === true && c2.body.includes('已截断'), c2.body.slice(-30));

// ③ 指纹随数据变化
const sig1 = P._internals.sourceSignature(HOME);
fs.writeFileSync(path.join(HOME, 'task-memory', 'tasks', 'tm-c.json'), JSON.stringify({ id: 'tm-c', kind: 'task-card', level: 'L1', goal: '新卡', status: 'open' }), 'utf8');
const sig2 = P._internals.sourceSignature(HOME);
check('③ 数据变化后指纹变化', sig1 !== sig2, `${sig1.slice(0, 30)} → ${sig2.slice(0, 30)}`);

// ④ 缺库 ⇒ 不崩、标注原因
{
  const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'primer-empty-'));
  const c = P._internals.collectPrimer({ home: EMPTY });
  check('④ 缺库不抛错', typeof c.body === 'string');
  check('④ 标注未找到事件库', c.body.includes('未找到 projectdb'), c.body.slice(0, 60));
  check('④ errors 里有 missing', c.errors.includes('missing'), JSON.stringify(c.errors));
  fs.rmSync(EMPTY, { recursive: true, force: true });
}

// ⑤ 契约：apply 注册的 text 同步可调用且返回字符串
{
  const calls = [];
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    systemPrompt: { context: (def) => { calls.push(def); return () => {}; } },
  };
  P.apply(ctx, { maxChars: 2000, order: 21 });
  const def = calls[0];
  check('⑤ 注册了 context', calls.length === 1);
  check('⑤ text 是同步函数', typeof def.text === 'function');
  const out = def.text({});
  check('⑤ text 返回字符串（不返回 Promise）', typeof out === 'string' && !(out instanceof Promise), typeof out);
  check('⑤ order 用配置值', def.order === 21, String(def.order));
  check('⑤ 名字默认 memory-primer', def.name === 'memory-primer', def.name);
}

// ⑥ 只读：数据文件 mtime 不变
{
  const p = path.join(HOME, 'task-memory', 'index.json');
  const before = fs.statSync(p).mtimeMs;
  P._internals.collectPrimer({ home: HOME });
  check('⑥ 汇总不修改数据文件', fs.statSync(p).mtimeMs === before);
}

// ⑦ 注入文本包装
check('⑦ 包装带标题', P._internals.primerText({ body: 'x' }).includes('记忆底稿'));
check('⑦ 空正文不注入', P._internals.primerText({ body: '' }) === '');

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
