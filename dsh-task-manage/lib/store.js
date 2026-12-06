/**
 * lib/store.js —— 任务库的唯一落盘层（High3 · task-acebdb11）
 * ===========================================================================
 * 结构见 `docs/任务-数据结构.md` §一（顶层）/§二（Task）/§六-7（原子写）。
 *
 * 职责只有四件：
 *   1. 读：解析 `%DSH_HOME%\dsh-task-manage\tasks.json`，坏文件改名留证、空库启动；
 *   2. 写：tmp → rename 原子落盘，绝不覆盖半截文件；
 *   3. 校验：schemaVersion 不匹配时**显式拒绝**（迁移是 tools/migrate-tasks.mjs 的活）；
 *   4. 串行：updateStore() 把并发的"读-改-写"排成队列，避免互相覆盖。
 *
 * 不做的（守边界）：
 *   · 不做业务校验（字段长度、状态机）→ 那是 lib/task.js；
 *   · 不 spawn 进程、不联网、不读 git → 那是 tools/ 与 lib/repo.js；
 *   · 不自己造 Task 结构 → 由调用方传入，本模块只保证存得住、读得回。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 只认这一版；将来升级由 migrate-tasks.mjs 负责改写，本模块不偷偷迁移。 */
export const SCHEMA_VERSION = 1;

/** 库文件所在目录。`home` 省略时取 DSH_HOME，再退到 ~/.dsh。 */
export function storeDir(home) {
  const base = home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(base, 'dsh-task-manage');
}

/** 库文件路径。 */
export function storePath(home) {
  return path.join(storeDir(home), 'tasks.json');
}

/** 空库（首次启动 / 坏文件重建都用它）。 */
export function emptyStore(now = Date.now()) {
  return { schemaVersion: SCHEMA_VERSION, savedAt: now, tasks: {} };
}

/** 结构版本不符时抛这个，调用方能分辨"库是新的"还是"库坏了"。 */
export class StoreSchemaError extends Error {
  constructor(from, to = SCHEMA_VERSION) {
    super(`任务库 schemaVersion=${from}，本实现只认 ${to}；请先跑 tools/migrate-tasks.mjs`);
    this.name = 'StoreSchemaError';
    this.from = from;
    this.to = to;
  }
}

/**
 * 读库。
 * @returns {{store: object, status: 'ok'|'missing'|'recovered', badFile?: string}}
 *  - ok：正常读到且版本匹配；
 *  - missing：文件不存在（首次启动），返回空库；
 *  - recovered：文件解析失败，已改名留证（badFile 给出新路径），返回空库。
 */
export function loadStore({ home, now = Date.now(), onBadFile } = {}) {
  const file = storePath(home);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { store: emptyStore(now), status: 'missing' };
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const badFile = `${file}.bad-${now}`;
    try { fs.renameSync(file, badFile); } catch { /* 改名失败也不能丢数据：下面照常返回空库 */ }
    try { onBadFile?.(badFile); } catch { /* 回调失败不影响启动 */ }
    return { store: emptyStore(now), status: 'recovered', badFile };
  }

  if (!parsed || typeof parsed !== 'object' || typeof parsed.tasks !== 'object' || parsed.tasks === null) {
    const badFile = `${file}.bad-${now}`;
    try { fs.renameSync(file, badFile); } catch { /* 同上 */ }
    try { onBadFile?.(badFile); } catch { /* 同上 */ }
    return { store: emptyStore(now), status: 'recovered', badFile };
  }

  if (parsed.schemaVersion !== SCHEMA_VERSION) {
    // 不静默迁移、不覆盖：让调用方显式处理（迁移脚本或人工）。
    throw new StoreSchemaError(parsed.schemaVersion);
  }

  return {
    store: {
      schemaVersion: SCHEMA_VERSION,
      savedAt: Number(parsed.savedAt) || now,
      tasks: parsed.tasks,
    },
    status: 'ok',
  };
}

/**
 * 写库（原子）：先写 `<file>.tmp-<pid>-<n>`，fsync 后 rename 覆盖。
 * @returns {{store: object, path: string}}
 */
export function saveStore(store, { home, now = Date.now() } = {}) {
  if (!store || typeof store !== 'object' || typeof store.tasks !== 'object' || store.tasks === null) {
    throw new TypeError('saveStore 需要 { schemaVersion, savedAt, tasks }');
  }
  if (store.schemaVersion !== SCHEMA_VERSION) throw new StoreSchemaError(store.schemaVersion);

  const file = storePath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  const next = { ...store, schemaVersion: SCHEMA_VERSION, savedAt: now };
  const tmp = `${file}.tmp-${process.pid}-${tmpSeq()}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(next, null, 2), 'utf8');
    try { fs.fsyncSync(fd); } catch { /* 某些文件系统不支持，忽略 */ }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);   // 同盘 rename 是原子的
  return { store: next, path: file };
}

let seq = 0;
function tmpSeq() { seq += 1; return seq; }

/**
 * 串行的"读-改-写"。同一进程内的并发调用会排队，避免后写覆盖先写。
 * mutator 返回新 store（或原地改后返回同一个）；返回 null/undefined 表示"不改，只读"。
 * @returns {Promise<{store: object, changed: boolean, status: string}>}
 */
let chain = Promise.resolve();
export function updateStore(mutator, { home, now = Date.now() } = {}) {
  const run = chain.then(async () => {
    const loaded = loadStore({ home, now });
    const draft = { schemaVersion: SCHEMA_VERSION, savedAt: loaded.store.savedAt, tasks: { ...loaded.store.tasks } };
    const out = await mutator(draft);
    if (out === null || out === undefined) {
      return { store: draft, changed: false, status: loaded.status };
    }
    const saved = saveStore(out, { home, now });
    return { store: saved.store, changed: true, status: loaded.status };
  });
  // 队列不能因为一次失败就断掉：吞掉异常只影响本次，下一次照常排队。
  chain = run.then(() => undefined, () => undefined);
  return run;
}

/** 只读快照：给"列表/查询"这类不该写盘的操作。 */
export function readTasks({ home, now = Date.now() } = {}) {
  return loadStore({ home, now }).store.tasks;
}

/** 清空队列（仅测试用）。 */
export function _resetQueueForTest() {
  chain = Promise.resolve();
}
