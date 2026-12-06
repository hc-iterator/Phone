/**
 * lib/store.js 自测（不依赖 DSH；全部在临时目录里跑）
 *
 * 覆盖：
 *   ① 首次启动：库不存在 → 空库，status=missing
 *   ② 存取往返：写进去再读出来，Task 原样
 *   ③ 原子写：落盘后不留 .tmp 文件，文件可解析
 *   ④ 坏文件：JSON 解析失败 → 改名 .bad-*，返回空库，onBadFile 收到路径
 *   ⑤ 版本不符：schemaVersion=2 → 抛 StoreSchemaError（不静默迁移）
 *   ⑥ 串行化：两个并发 updateStore 都生效（不互相覆盖）
 *   ⑦ savedAt 随每次写更新
 *   ⑧ 目录不存在时自动创建
 *
 * 跑法：node test/store.test.mjs；退出码 0 = 全过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const HOME = path.join(os.tmpdir(), `task-store-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
fs.mkdirSync(HOME, { recursive: true });

const S = await import('../lib/store.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  try {
    assert.ok(cond, name);
    pass += 1;
    console.log('PASS', name, extra);
  } catch {
    fail += 1;
    console.log('FAIL', name, extra);
  }
};

function task(id, name) {
  return {
    id, name, nameAliases: [], goal: '目标描述'.repeat(6), category: '测试',
    steps: ['一步'], checks: ['检查一'], checksDone: [], urgency: '一般',
    board: [], userTokens: [],
    budget: { token: { limit: 1000, used: 0, warnAt: 0.8, warned: false }, onExceed: 'stop', priceVersion: '2026-12-01#abc123', history: [] },
    owner: 'session-owner', roles: { manager: 'session-owner' }, boundSession: null, members: [],
    status: { exploring: 'not_started', coding: 'not_started', testing: 'not_started' },
    round: 1, rounds: [], approvals: [], repo: null,
    createdAt: 1, updatedAt: 1, createdBy: 'session-owner', lifecycle: 'active',
  };
}

// ① 首次启动
{
  const r = S.loadStore({ home: HOME, now: 1000 });
  ok('1 库不存在 → 空库', r.status === 'missing' && r.store.schemaVersion === 1 && Object.keys(r.store.tasks).length === 0, r.status);
}

// ② 存取往返
{
  const store = S.emptyStore(2000);
  store.tasks['task-1'] = task('task-1', '转写P01-P20');
  const saved = S.saveStore(store, { home: HOME, now: 2000 });
  ok('2a saveStore 返回路径', saved.path === S.storePath(HOME));
  const back = S.loadStore({ home: HOME, now: 3000 });
  ok('2b 读回一致', back.status === 'ok' && back.store.tasks['task-1'].name === '转写P01-P20', back.status);
  ok('2c repo 允许 null', back.store.tasks['task-1'].repo === null);
}

// ③ 原子写：不留 tmp
{
  const dir = S.storeDir(HOME);
  const leftovers = fs.readdirSync(dir).filter((f) => f.includes('.tmp-'));
  ok('3 落盘后没有 .tmp 残留', leftovers.length === 0, leftovers.join(','));
  const raw = fs.readFileSync(S.storePath(HOME), 'utf8');
  ok('3b 文件可被 JSON 解析', typeof JSON.parse(raw).tasks === 'object');
}

// ④ 坏文件留证
{
  fs.writeFileSync(S.storePath(HOME), '{ 这不是 json', 'utf8');
  let got = '';
  const r = S.loadStore({ home: HOME, now: 4000, onBadFile: (p) => { got = p; } });
  ok('4a 坏文件 → status=recovered', r.status === 'recovered' && !!r.badFile, r.status);
  ok('4b 坏文件已改名留证', !!got && fs.existsSync(got), got);
  ok('4c 坏文件内容仍在（没被覆盖）', fs.readFileSync(got, 'utf8').includes('这不是 json'));
  ok('4d 空库可继续用', Object.keys(r.store.tasks).length === 0);
}

// ⑤ 版本不符
{
  fs.writeFileSync(S.storePath(HOME), JSON.stringify({ schemaVersion: 2, savedAt: 1, tasks: {} }), 'utf8');
  let threw = null;
  try { S.loadStore({ home: HOME, now: 5000 }); } catch (e) { threw = e; }
  ok('5 版本不符抛 StoreSchemaError', threw instanceof S.StoreSchemaError && threw.from === 2, threw && threw.name);
  fs.rmSync(S.storePath(HOME), { force: true });
}

// ⑥ 串行化
{
  S._resetQueueForTest();
  const a = S.updateStore((s) => { s.tasks['task-a'] = task('task-a', 'A'); return s; }, { home: HOME, now: 6000 });
  const b = S.updateStore((s) => { s.tasks['task-b'] = task('task-b', 'B'); return s; }, { home: HOME, now: 6001 });
  const [ra, rb] = await Promise.all([a, b]);
  const final = S.loadStore({ home: HOME, now: 6002 }).store.tasks;
  ok('6a 两个并发写都生效', !!final['task-a'] && !!final['task-b'], Object.keys(final).join(','));
  ok('6b 各自返回 changed=true', ra.changed === true && rb.changed === true);
}

// ⑦ savedAt 更新
{
  const s = S.loadStore({ home: HOME, now: 7000 }).store;
  const saved = S.saveStore(s, { home: HOME, now: 7000 });
  ok('7 savedAt 写入当前时间', saved.store.savedAt === 7000 && S.loadStore({ home: HOME, now: 7000 }).store.savedAt === 7000);
}

// ⑧ 目录自动创建
{
  const fresh = path.join(HOME, 'nested', 'dsh');
  const s = S.emptyStore(8000);
  s.tasks['task-x'] = task('task-x', 'X');
  const saved = S.saveStore(s, { home: fresh, now: 8000 });
  ok('8 目录不存在时自动创建', fs.existsSync(saved.path));
}

// ⑨ 只读入口不写盘
{
  const before = fs.statSync(S.storePath(HOME)).mtimeMs;
  S.readTasks({ home: HOME, now: 9000 });
  const after = fs.statSync(S.storePath(HOME)).mtimeMs;
  ok('9 readTasks 不写盘', before === after);
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
process.exitCode = fail === 0 ? 0 : 1;
