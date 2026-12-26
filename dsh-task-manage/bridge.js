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
import fsp from 'node:fs/promises';
import { zstdDecompress } from 'node:zlib';
import { promisify } from 'node:util';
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
const zstdDecompressAsync = promisify(zstdDecompress);
/** `${home}|${sessionId}` -> { title, expiresAt }：标题极少变，短 TTL 缓存避免每个轮询都读盘。 */
const titleCache = new Map();
/** `${home}|${sessionId}` -> 日志路径：工作区目录不常变，找到一次就记住。 */
const fileCache = new Map();
const TITLE_TTL_MS = 30_000;
/** 兜底读日志时最多只看尾部 512 KiB（异步读），绝不整读 50 MB 级日志。 */
const TAIL_BYTES = 512 * 1024;

/** 找某个会话的日志文件（工作区目录名不可枚举，只能遍历）。 */
async function findSessionLog(home, sessionId) {
  const key = `${home}|${sessionId}`;
  const remembered = fileCache.get(key);
  if (remembered) {
    try { await fsp.access(remembered); return remembered; } catch { fileCache.delete(key); }
  }
  const root = path.join(home, 'sessions');
  const bare = String(sessionId).replace(/^session-/, '');
  let workspaces = [];
  try { workspaces = await fsp.readdir(root, { withFileTypes: true }); } catch { return null; }
  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue;
    const file = path.join(root, ws.name, `session-${bare}`, 'session.v4.jsonl.zstd');
    try {
      if ((await fsp.stat(file)).isFile()) { fileCache.set(key, file); return file; }
    } catch { /* 换下一个工作区 */ }
  }
  return null;
}

/**
 * 从投影缓存里取标题：一份 JSON 小读，比扫整份会话日志便宜几个数量级。
 * 结构与 dsh-session-resume 的 titleFromProjCache 一致：
 *   <DSH_HOME>/storages/session_projcache/sessions/<id>.json → record.rows.title.val
 */
async function titleFromProjCache(home, sessionId) {
  const raw = String(sessionId || '');
  const bare = raw.replace(/^session-/, '');
  const dir = path.join(home, 'storages', 'session_projcache', 'sessions');
  const names = new Set([`session-${bare}.json`, `${bare}.json`, `${raw}.json`]);
  for (const name of names) {
    try {
      const j = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'));
      const v = j && j.record && j.record.rows && j.record.rows.title && j.record.rows.title.val;
      if (typeof v === 'string' && v) return v;
    } catch { /* 换下一个文件名 */ }
  }
  return null;
}

/**
 * 兜底：异步读会话日志**尾部**一小块，从后往前找 `session/title`。
 * 只消费末尾 TAIL_BYTES（不是整份日志）；解压走异步 zstd（libuv 线程池，不堵主线程）。
 */
async function readTitleFromLogTail(home, sessionId) {
  const file = await findSessionLog(home, sessionId);
  if (!file) return null;
  let fh = null;
  try {
    fh = await fsp.open(file, 'r');
    const st = await fh.stat();
    if (!st.size) return null;
    const start = Math.max(0, st.size - TAIL_BYTES);
    const len = st.size - start;
    const buf = Buffer.allocUnsafe(len);
    const { bytesRead } = await fh.read(buf, 0, len, start);
    if (!bytesRead) return null;
    const view = bytesRead === len ? buf : buf.subarray(0, bytesRead);
    const offsets = [];
    let i = -1;
    while ((i = view.indexOf(ZSTD_MAGIC, i + 1)) !== -1) offsets.push(i);
    let title = null;
    for (let k = offsets.length - 1; k >= 0 && !title; k -= 1) {
      try {
        const text = (await zstdDecompressAsync(view.subarray(offsets[k]))).toString('utf8');
        for (const line of text.split('\n')) {
          if (!line) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev && ev.type === 'session/title' && ev.data && typeof ev.data.title === 'string') title = ev.data.title;
        }
      } catch { /* 尾部第一帧可能被截断；单帧坏掉就跳过 */ }
    }
    return title;
  } catch {
    return null;
  } finally {
    if (fh) { try { await fh.close(); } catch { /* ignore */ } }
  }
}

/**
 * 取某个会话的标题（异步）：投影缓存优先 → 日志尾部有限扫描兜底 → null。
 * 不再在 HTTP 请求路径里同步整读 + 同步解压整份会话日志。
 */
export async function readSessionTitle(home, sessionId) {
  const key = `${home}|${sessionId}`;
  const hit = titleCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.title;
  let title = null;
  try { title = await titleFromProjCache(home, sessionId); } catch { /* ignore */ }
  if (!title) { try { title = await readTitleFromLogTail(home, sessionId); } catch { /* ignore */ } }
  titleCache.set(key, { title: title || null, expiresAt: Date.now() + TITLE_TTL_MS });
  return title;
}

/**
 * 读会话列表：标题依次尝试 agents 的 title/name → 投影缓存/日志尾部（异步）→ 短 id。
 * 短 id 只取 uuid 前 8 位并加省略号，避免侧边栏被一长串 uuid 撑爆。
 */
async function readSessions(ctx, home) {
  try {
    const agents = ctx && typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
    if (!agents || typeof agents.list !== 'function') return [];
    const rows = await Promise.all((agents.list() || []).map(async (a) => {
      const id = String((a && a.id) || '');
      const direct = String((a && (a.title || a.name)) || '').trim();
      const shortId = String(id).replace(/^session-/, '').slice(0, 8);
      const fromLog = direct === '' && id ? await readSessionTitle(home, id) : null;
      return {
        id,
        title: direct || fromLog || (shortId || id),
        role: a && a.identity ? String(a.identity) : undefined,
      };
    }));
    return rows.filter((s) => s.id !== '');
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
export async function readTaskList(home) {
  const base = resolveHome(home);
  const file = path.join(base, 'dsh-task-manage', 'tasks.json');
  let parsed;
  try {
    parsed = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (error) {
    const missing = error && error.code === 'ENOENT';
    if (!missing) log(`读任务卡失败：${(error && error.message) || error}`);
    return { tasks: [], status: missing ? 'missing' : 'unreadable', file };
  }
  const schemaVersion = parsed && parsed.schemaVersion;

  // 新库：一次读、一次 parse 后直接按同一 schema 取 tasks（原实现这里会再同步读一遍）。
  // 桥是只读视图，不在这里改名/修复坏文件；坏形状按 unreadable 返回。
  if (schemaVersion === 1) {
    if (parsed.tasks && typeof parsed.tasks === 'object' && parsed.tasks !== null) {
      return {
        tasks: normalizeTaskList(parsed.tasks),
        status: 'ok',
        schemaVersion,
        file,
      };
    }
    log('tasks.json schemaVersion=1 但缺 tasks 对象，按 unreadable 返回');
    return { tasks: [], status: 'unreadable', schemaVersion, file };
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
export async function snapshot(ctx, { home } = {}) {
  const base = resolveHome(home);
  const [sessions, loaded] = await Promise.all([readSessions(ctx, base), readTaskList(base)]);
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

async function handleHttpRequest(req, res) {
  const url = new URL(req.url || '/.dsh-task-tree', 'http://127.0.0.1');
  const action = url.pathname.replace(/^\/\.dsh-task-tree\/?/, '').replace(/\/+$/, '') || '';
  try {
    if (req.method === 'GET' && (action === 'data' || action === '')) {
      jsonReply(res, 200, await snapshot(activeCtx));
      return;
    }
    jsonReply(res, 404, { ok: false, error: 'not-found' });
  } catch (error) {
    // 树是视图：出错也返回 200 + ok:false，前端能显示原因，而不是一个纯 500
    try { jsonReply(res, 200, { ok: false, error: String((error && error.message) || error) }); } catch { /* headers 已发 */ }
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
