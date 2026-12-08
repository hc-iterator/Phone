/**
 * 侧边栏层级树 · 宿主侧桥（独立插件条目，避免改动 index.js）
 * ===========================================================================
 * 为什么单独一个文件：这张卡的边界是"别碰 index.js"（那边有人在改）。
 * 但桥必须由宿主提供——浏览器读不了 %DSH_HOME% 的卡文件。于是把桥做成
 * **同一个包里的第二个插件条目**（`@local/dsh-task-manage/bridge`），
 * 由 cordis.patch.yml 单独插入，两者互不干扰：桥挂了也不影响任务工具本身。
 *
 * 做什么：
 *   GET /.dsh-task-tree/data → { ok, tree, counts }
 *   tree 由 lib/tree.js 推导（唯一一份算法），前端只负责画，不重算结构。
 *
 * 数据来源（两份现成的，不新建）：
 *   · 任务卡：lib/store.js 的 readTasks（磁盘上的 tasks.json）
 *   · 会话：ctx.get('agents').list()（运行中的会话），拿不到就退化为空列表
 *
 * 桥失败一律**不抛错**：树只是视图，不能因为它把任务插件带崩。
 */
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import * as store from './lib/store.js';
import { buildTree, defaultExpanded } from './lib/tree.js';

export const name = '@local/dsh-task-manage/bridge';
/*
 * agents 也声明进来：桥要拿会话列表做树，没有它 ctx.get('agents') 在某些装载顺序下
 * 会拿到 undefined，树就只剩卡、没有会话标题。required:false 表示缺了也照常挂载
 * （树退化成用 id 当标题，但不影响任务工具）。
 */
export const inject = {
  webServer: { required: false },
  agents: { required: false },
};

/** DSH 主目录：与 index.js 同一套解析，避免两边指向不同库。 */
export function resolveHome(home) {
  return home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function log(message) {
  try { console.error(`dsh-task-manage/bridge: ${message}`); } catch { /* ignore */ }
}

function jsonReply(res, code, value) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(value));
}

/* ── 会话标题：agents 未必带标题，得从会话日志里取 ───────────────────── */

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
/** file -> { mtimeMs, size, title }：标题几乎不变，按 (mtime,size) 缓存即可。 */
const titleCache = new Map();

/** 找某个会话的日志文件（工作区目录名不可枚举，只能遍历）。 */
function findSessionLog(home, sessionId) {
  const root = path.join(home, 'sessions');
  const bare = String(sessionId).replace(/^session-/, '');
  let workspaces = [];
  try { workspaces = fs.readdirSync(root, { withFileTypes: true }); } catch { return null; }
  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue;
    const file = path.join(root, ws.name, `session-${bare}`, 'session.v4.jsonl.zstd');
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/**
 * 从会话日志里读最后一条 `session/title`。
 *
 * 日志是**追加写入**的多段 zstd 帧（不是单帧），标准解码器只认第一帧会报错，
 * 所以按 magic 逐帧定位、各自解压后合并。只取最后一条标题事件。
 */
export function readSessionTitle(home, sessionId) {
  const file = findSessionLog(home, sessionId);
  if (!file) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const hit = titleCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.title;

  let title = null;
  try {
    const buf = fs.readFileSync(file);
    let i = 0;
    while ((i = buf.indexOf(ZSTD_MAGIC, i)) !== -1) {
      try {
        const text = zstdDecompressSync(buf.subarray(i)).toString('utf8');
        for (const line of text.split('\n')) {
          if (!line) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev && ev.type === 'session/title' && ev.data && typeof ev.data.title === 'string') title = ev.data.title;
        }
      } catch { /* 单帧坏掉就跳过，别让整次读取失败 */ }
      i += ZSTD_MAGIC.length;
    }
  } catch {
    return null;
  }
  titleCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, title });
  return title;
}

/**
 * 读会话列表：标题依次尝试 agents 的 title/name → 会话日志的 session/title → 短 id。
 * 短 id 只取 uuid 前 8 位并加省略号，避免侧边栏被一长串 uuid 撑爆。
 */
function readSessions(ctx, home) {
  try {
    const agents = ctx && typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
    if (!agents || typeof agents.list !== 'function') return [];
    return agents.list().map((a) => {
      const id = String((a && a.id) || '');
      const direct = String((a && (a.title || a.name)) || '').trim();
      const shortId = String(id).replace(/^session-/, '').slice(0, 8);
      const fromLog = direct === '' ? readSessionTitle(home, id) : null;
      return {
        id,
        title: direct || fromLog || (shortId || id),
        role: a && a.identity ? String(a.identity) : undefined,
      };
    }).filter((s) => s.id !== '');
  } catch {
    return [];
  }
}

/**
 * 读任务卡（**只读、不修坏文件、不迁移**）。
 *
 * 两条路径，判据不混用：
 *   · `schemaVersion === 1`（迁移后）→ 走 lib/store.js 的 readTasks（有校验、有坏文件处理）；
 *   · 旧格式（无 schemaVersion）→ 直接读 JSON 原样显示，标 legacy。
 * 桥只是视图：库长什么样就该显示什么样，不能因为版本号不对就整块空掉。
 *
 * @returns {{tasks:Array, status:string, schemaVersion?:number|undefined, file:string}}
 */
export function readTaskList(home) {
  const base = resolveHome(home);
  const file = path.join(base, 'dsh-task-manage', 'tasks.json');
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const missing = error && error.code === 'ENOENT';
    if (!missing) log(`读任务卡失败：${(error && error.message) || error}`);
    return { tasks: [], status: missing ? 'missing' : 'unreadable', file };
  }
  const schemaVersion = parsed && parsed.schemaVersion;

  // 新库：交给 store（唯一真相源的读写实现），坏文件由它按既有规矩处理
  if (schemaVersion === 1) {
    try {
      const tasks = store.readTasks({ home: base });
      return {
        tasks: normalizeTaskList(tasks),
        status: 'ok',
        schemaVersion,
        file,
      };
    } catch (error) {
      log(`store.readTasks 失败，回退直读：${(error && error.message) || error}`);
    }
  }

  const rawTasks = parsed && typeof parsed.tasks === 'object' && parsed.tasks !== null ? parsed.tasks : {};
  return {
    tasks: normalizeTaskList(rawTasks),
    status: schemaVersion === 1 ? 'ok' : 'legacy',
    schemaVersion,
    file,
  };
}

/** 把 {id: task} 统一成数组；字段缺失不补脑。 */
function normalizeTaskList(tasksObj) {
  if (!tasksObj || typeof tasksObj !== 'object') return [];
  return Object.entries(tasksObj).map(([id, t]) => ({
    id: String((t && t.id) || id),
    name: String((t && t.name) || id),
    owner: String((t && t.owner) || ''),
    roles: (t && t.roles) || {},
    members: Array.isArray(t && t.members) ? t.members : [],
    lifecycle: String((t && t.lifecycle) || 'active'),
    // 显式锁标记原样传下去，判据只有 lib/tree.js 一处
    entryLocked: (t && t.entryLocked) === true,
    locked: (t && t.locked) === true,
  }));
}

/**
 * 组装一次树快照。导出供测试/其它入口直接调用。
 */
export function snapshot(ctx, { home } = {}) {
  const base = resolveHome(home);
  const sessions = readSessions(ctx, base);
  const loaded = readTaskList(base);
  const tree = buildTree({ sessions, tasks: loaded.tasks }, { workspaceLabel: 'PicoPhone' });
  return {
    ok: true,
    at: new Date().toISOString(),
    tree,
    expanded: [...defaultExpanded(tree)],
    counts: { sessions: sessions.length, tasks: loaded.tasks.length },
    // 库的状态要能被看见：legacy 表示还没跑迁移脚本，树照显示，但不假装它是新库
    store: { status: loaded.status, schemaVersion: loaded.schemaVersion, file: loaded.file },
  };
}

function handleHttpRequest(req, res) {
  const url = new URL(req.url || '/.dsh-task-tree', 'http://127.0.0.1');
  const action = url.pathname.replace(/^\/\.dsh-task-tree\/?/, '').replace(/\/+$/, '') || '';
  try {
    if (req.method === 'GET' && (action === 'data' || action === '')) {
      jsonReply(res, 200, snapshot(activeCtx));
      return;
    }
    jsonReply(res, 404, { ok: false, error: 'not-found' });
  } catch (error) {
    // 树是视图：出错也返回 200 + ok:false，前端能显示原因，而不是一个纯 500
    jsonReply(res, 200, { ok: false, error: String((error && error.message) || error) });
  }
}

/** HTTP 处理器是模块级函数，拿不到 ctx，用模块变量带进来。 */
let activeCtx = null;

export function apply(ctx) {
  activeCtx = ctx;
  const webServer = ctx && typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
  if (!webServer || typeof webServer.register !== 'function') {
    log('webServer 不可用 -> 树的数据路由未注册（任务工具本身不受影响）');
    return;
  }
  try {
    ctx.effect(() => {
      const dispose = webServer.register({
        kind: 'prefix',
        path: '/.dsh-task-tree',
        handler: handleHttpRequest,
      });
      log('route registered -> /.dsh-task-tree/data');
      return typeof dispose === 'function' ? dispose : () => {};
    }, 'dsh-task-manage: tree route');
  } catch (error) {
    log(`route register THREW: ${(error && error.message) || error}`);
  }
}
