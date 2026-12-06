/**
 * tools/migrate-tasks.mjs 自测（不依赖 DSH；全部在临时目录里造旧库、真跑）
 *
 * 覆盖：
 *   ① 幂等：--apply 之后再跑一次，必须 0 变更（skipped）
 *   ② 无 fuse 的卡：budget.*.limit 必须是 null（0 会立刻熔断）
 *   ③ 时间统一：createdAt / updatedAt / board[].at 的 ISO → 毫秒数字
 *   ④ 只读库强制 --apply：退出码 1、旧库一字不改、无 .tmp 残留、留备份
 *   ⑤ 备份不带只读属性（否则回滚盖不回去）
 *   ⑥ --dry 不写盘
 *   ⑦ 未知 fuse 维度保留在 budget.extra，不丢
 *
 * 跑法：node test/migrate.test.mjs；退出码 0 = 全过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = path.join(os.tmpdir(), `migrate-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
fs.mkdirSync(ROOT, { recursive: true });

const M = await import('../tools/migrate-tasks.mjs');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  try { assert.ok(cond, name); pass += 1; console.log('PASS', name, extra); }
  catch { fail += 1; console.log('FAIL', name, extra); }
};

let n = 0;
function freshHome() {
  n += 1;
  const home = path.join(ROOT, `h${n}`);
  const dir = path.join(home, 'dsh-task-manage');
  fs.mkdirSync(dir, { recursive: true });
  return { home, dir, file: path.join(dir, 'tasks.json') };
}

const LEGACY = {
  version: 1,
  tasks: {
    'task-a': {
      id: 'task-a', name: '有熔断卡',
      goal: '验证 fuse 的三档能落到 budget.limit，且 used 从 0 起。',
      steps: ['读'], checks: ['查'], urgency: '紧急',
      fuse: { token: 20000000, money: { limit: 5 }, time: 3600, cpu: 4 },
      status: { exploring: 'completed', coding: 'running', testing: 'not_started' },
      board: [{ at: '2026-12-01T10:00:00.000Z', by: 'session-a', role: 'worker', text: '进度' }],
      userTokens: [], owner: 'session-owner', roles: {}, members: ['session-a'],
      createdAt: '2026-11-30T13:19:48.913Z', updatedAt: '2026-12-01T10:00:00.000Z',
    },
    'task-b': {
      id: 'task-b', name: '无熔断卡',
      goal: '没有 fuse 字段，budget.limit 必须是 null，不能是 0。',
      steps: [], checks: [], urgency: '一般',
      status: { exploring: 'not_started', coding: 'not_started', testing: 'not_started' },
      board: [], userTokens: [], owner: 'session-owner', roles: {}, members: [],
      createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z',
    },
  },
};

function writeLegacy(file, data = LEGACY) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

// ① 幂等
{
  const { file } = freshHome();
  writeLegacy(file);
  const a1 = M.migrateFile(file, { apply: true });
  const a2 = M.migrateFile(file, { apply: true });
  ok('1a 首次 apply 成功', a1.ok === true && a1.applied === true, a1.error || '');
  ok('1b 二次 apply 跳过（0 变更）', a2.ok === true && a2.skipped === true && a2.reason === 'already-v1', JSON.stringify(a2.reason));
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok('1c 落盘结构为 v1', onDisk.schemaVersion === 1 && typeof onDisk.tasks === 'object');
}

// ② 无 fuse → limit=null
{
  const { file } = freshHome();
  writeLegacy(file);
  M.migrateFile(file, { apply: true });
  const t = JSON.parse(fs.readFileSync(file, 'utf8')).tasks['task-b'];
  const allNull = t.budget.token.limit === null && t.budget.money.limit === null && t.budget.time.limit === null;
  ok('2a 无 fuse 时三档 limit 均为 null', allNull, JSON.stringify(t.budget.token));
  ok('2b 不是 0（0 会立刻熔断）', t.budget.token.limit !== 0 && t.budget.money.limit !== 0);
  ok('2c used 从 0 起', t.budget.token.used === 0 && t.budget.money.used === 0);
}

// ③ ISO → ms
{
  const { file } = freshHome();
  writeLegacy(file);
  M.migrateFile(file, { apply: true });
  const t = JSON.parse(fs.readFileSync(file, 'utf8')).tasks['task-a'];
  ok('3a createdAt 是毫秒数字', typeof t.createdAt === 'number' && t.createdAt === Date.parse('2026-11-30T13:19:48.913Z'), String(t.createdAt));
  ok('3b updatedAt 是毫秒数字', typeof t.updatedAt === 'number' && t.updatedAt === Date.parse('2026-12-01T10:00:00.000Z'));
  ok('3c board[0].at 是毫秒数字', typeof t.board[0].at === 'number' && t.board[0].at === Date.parse('2026-12-01T10:00:00.000Z'), String(t.board[0].at));
}

// ④ 只读库强制 apply：失败但不毁库
{
  const { file } = freshHome();
  writeLegacy(file);
  const before = fs.readFileSync(file, 'utf8');
  fs.chmodSync(file, 0o444);   // 只读

  const r = M.migrateFile(file, { apply: true });
  const after = fs.readFileSync(file, 'utf8');
  const dir = path.dirname(file);
  const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  const backups = fs.readdirSync(dir).filter((f) => f.includes('.bak-'));

  ok('4a 只读时 apply 失败并报错', r.ok === false && typeof r.error === 'string' && r.error.length > 0, r.error);
  ok('4b 旧库内容一字未改', before === after);
  ok('4c 没有 .tmp 残留', leftovers.length === 0, leftovers.join(','));
  ok('4d 留了备份（便于人工恢复）', backups.length === 1, backups.join(','));

  // ⑤ 备份不带只读（否则回滚盖不回去）
  const bak = path.join(dir, backups[0]);
  let bakWritable = true;
  try { fs.chmodSync(bak, 0o644); } catch { /* 忽略 */ }
  try {
    const st = fs.statSync(bak);
    // Windows 上只读位反映在 mode & 0o200
    bakWritable = (st.mode & 0o200) !== 0;
  } catch { bakWritable = false; }
  ok('5 备份可写（未继承只读）', bakWritable, `mode=${(fs.statSync(bak).mode & 0o777).toString(8)}`);

  fs.chmodSync(file, 0o644);
}

// ⑥ --dry 不写盘
{
  const { file } = freshHome();
  writeLegacy(file);
  const before = fs.readFileSync(file, 'utf8');
  const r = M.migrateFile(file, { apply: false });
  const after = fs.readFileSync(file, 'utf8');
  ok('6a dry 返回未应用', r.ok === true && r.applied === false);
  ok('6b dry 未改文件', before === after);
  ok('6c dry 统计可用', r.stats.tasks === 2 && r.stats.withFuse === 1 && r.stats.withoutFuse === 1, JSON.stringify({ t: r.stats.tasks, w: r.stats.withFuse }));
}

// ⑦ 未知 fuse 维度保留
{
  const { file } = freshHome();
  writeLegacy(file);
  M.migrateFile(file, { apply: true });
  const t = JSON.parse(fs.readFileSync(file, 'utf8')).tasks['task-a'];
  ok('7 未知维度 cpu 保留在 budget.extra', !!t.budget.extra && t.budget.extra.cpu === 4, JSON.stringify(t.budget.extra));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
process.exitCode = fail === 0 ? 0 : 1;
