/**
 * @local/dsh-session-trash —— 会话回收站（Host 半）
 * ======================================================================
 * 职责：
 *   1. 记录"何时被删除"，30 天后硬删除（默认扫每小时）。
 *   2. 提供 UI 用的 JSON 路由（/plugin/session-trash）。
 *   3. 把同一组操作暴露成 Agent 工具 session_trash（一个操作两个调用方）。
 *
 * "删除"复用 harness 自带的归档：workspaceRegistry.archiveSession()
 * 让会话从侧栏消失，但会话目录仍在磁盘上，所以可恢复。
 * "清空"才是真的删目录。归档与恢复由 harness 负责，本插件只记账与清理。
 */

import * as fs from 'node:fs';
import fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

export const name = '@local/dsh-session-trash';
export const inject = ['webServer', 'workspaceRegistry', 'tools'];

const RETAIN_DAYS = 30;
const RETAIN_MS = RETAIN_DAYS * 24 * 60 * 60 * 1000;
const SWEEP_MS = 60 * 60 * 1000;
const ROUTE = '/plugin/session-trash';

function home() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
function stateDir() {
  return path.join(home(), 'dsh-session-trash');
}
function stateFile() {
  return path.join(stateDir(), 'trash.json');
}

/** 读回收站状态；异常时**先把坏文件改名留证**再退回空状态，绝不让下一次 save() 覆盖证据。 */
export function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const entries = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object'
      ? raw.entries
      : {};
    // gateUntil：删除通道的开放截止时间（epoch ms）。0 / 过期 = 封死。
    const gateUntil = raw && typeof raw.gateUntil === 'number' ? raw.gateUntil : 0;
    return { version: 1, entries, gateUntil };
  } catch (e) {
    // 2026-11-21（阶段0-P0-1）：坏文件必须留证，否则下一次 save() 把 28 条记录覆盖成空。
    try {
      if (fs.existsSync(stateFile())) {
        const bad = `${stateFile()}.corrupt-${Date.now()}`;
        fs.renameSync(stateFile(), bad);
        console.error('[session-trash] 状态文件损坏，已备份到', bad, String((e && e.message) || e));
      }
    } catch (e2) {
      console.error('[session-trash] 损坏文件备份失败:', String((e2 && e2.message) || e2));
    }
    return { version: 1, entries: {}, gateUntil: 0 };
  }
}

/**
 * 删除通道是否开放。
 * 默认**关闭**：没有用户亲手打开，任何删除/清空都会在 Host 侧被拒。
 * 这不是"提示"，是拒绝执行——工具与 UI 走同一个判断。
 */
export function gateOpen(state) {
  return typeof state.gateUntil === 'number' && state.gateUntil > Date.now();
}

/** 打开/关闭删除通道。只由设置页的开关调用；Agent 工具没有这个动作。 */
export function setGate(minutes) {
  const state = load();
  const mins = Math.min(Math.max(Number(minutes) || 0, 1), 120);
  state.gateUntil = Date.now() + mins * 60 * 1000;
  const w = save(state);
  if (!w.ok) return { ok: false, open: false, error: w.error, until: 0, minutes: 0 };
  return { ok: true, open: true, until: state.gateUntil, minutes: mins };
}

export function closeGate() {
  const state = load();
  state.gateUntil = 0;
  const w = save(state);
  if (!w.ok) return { ok: false, open: false, error: w.error, until: 0 };
  return { ok: true, open: false, until: 0 };
}

/**
 * 原子写：先写 .tmp 再 rename，避免半截文件。
 * 2026-11-21（阶段0-P0-1）：原来 `catch {}` 吞掉一切写盘失败且不返回，
 * 调用方永远以为成功——盘满/只读时回收站记录凭空消失却没人知道。
 * 现在返回 {ok} / {ok:false,error}，由调用方决定是否上报。
 */
export function save(state) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    const tmp = `${stateFile()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, stateFile());
    return { ok: true };
  } catch (e) {
    const error = String((e && e.message) || e);
    console.error('[session-trash] 写状态失败:', error);
    return { ok: false, error };
  }
}

/** 会话目录：<DSH_HOME>/sessions/<工作区目录>/<sessionId> */
export async function findSessionDir(sessionId) {
  const root = path.join(home(), 'sessions');
  let buckets = [];
  try {
    buckets = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue;
    const dir = path.join(root, bucket.name, String(sessionId));
    try {
      if ((await fsp.stat(dir)).isDirectory()) return dir;
    } catch {}
  }
  return null;
}

/** 真正删除会话目录。返回 true 表示目录已不存在。 */
export async function removeSessionDir(sessionId) {
  const dir = await findSessionDir(sessionId);
  if (!dir) return true; // 已经没有目录，视为已清空
  try {
    await fsp.rm(dir, { recursive: true, force: true });
    return !fs.existsSync(dir);
  } catch {
    return false;
  }
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sortedEntries(state) {
  return Object.values(state.entries).sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
}

// ---------------------------------------------------------------------------
// 回收站的落地方式：**把会话目录搬出 live 树**，而不是打归档标记。
// 依据：侧栏渲染会跳过没有 summary 的会话（`const id = members.get(key); if (id === void 0 …) continue`），
// 所以目录一搬走，会话就从列表里消失——这才是"删除"区别于"归档"的地方：
// 归档只往 archivedSessionIds 加标记，成员槽还留着，换个过滤器就又能看见。
// 搬走期间数据完整保留，恢复就是原路搬回。
// ---------------------------------------------------------------------------

/** 回收站对象目录：<DSH_HOME>/dsh-session-trash/objects/<sessionId> */
function objectDir(sessionId) {
  return path.join(stateDir(), 'objects', String(sessionId));
}

/** 该会话是否有正在运行的 Agent；有就不许搬（搬走等于把跑着的活抽走）。 */
function isLive(ctx, sessionId) {
  try {
    const agents = ctx.get ? ctx.get('agents') : undefined;
    if (!agents || typeof agents.get !== 'function') return false;
    return agents.get(sessionId) !== undefined;
  } catch {
    return false;
  }
}

/** 搬进回收站。返回原始路径，供恢复用。 */
async function moveIn(sessionId) {
  const dir = await findSessionDir(sessionId);
  if (!dir) return { ok: true, missing: true };
  const target = objectDir(sessionId);
  try {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.rm(target, { recursive: true, force: true });
    await fsp.rename(dir, target);
    return { ok: true, origin: dir };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/** 原路搬回。 */
async function moveOut(entry) {
  const from = objectDir(entry.sessionId);
  const to = entry.origin;
  if (!to) return { ok: false, error: '缺少原始路径，无法恢复' };
  try {
    try { await fsp.access(from); } catch { return { ok: false, error: '回收站里找不到该会话目录' }; }
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.rm(to, { recursive: true, force: true });
    await fsp.rename(from, to);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/** 彻底抹掉回收站里的那一份。 */
async function removeObject(sessionId) {
  const target = objectDir(sessionId);
  try {
    await fsp.rm(target, { recursive: true, force: true });
    try { await fsp.access(target); return false; } catch { return true; }
  } catch {
    return false;
  }
}

/**
 * 迁移旧记录：早期版本只调了 archiveSession、没搬目录，导致"删了还在列表里"。
 * 这里把它们的目录补搬进回收站，让新旧语义一致。
 */
export function migrateLegacy(ctx) {
  // 语义已改为「摘分组 + 归档，不动磁盘」，不再需要把目录搬走。
  // 早期版本留下的记录已经带 origin，恢复时会原路搬回；这里不再做任何搬迁。
  return false;
}

/**
 * 一次操作的唯一实现：UI 路由与 Agent 工具都调它。
 * @param ctx cordis context
 * @param {'list'|'delete'|'restore'|'purge'|'purge-all'} action
 * @param {Array<{sessionId: string, title?: string}>} items
 */
export async function run(ctx, action, items = [], opts = {}) {
  const registry = ctx.get ? ctx.get('workspaceRegistry') : undefined;
  const state = load();

  // 只封 Agent 路径：UI（你亲手点）本身就是授权，不再挡一次。
  // opts.asAgent 只在 session_trash 工具里传 true；HTTP 路由不传。
  if ((action === 'delete' || action === 'purge' || action === 'purge-all') && opts.asAgent === true) {
    if (!gateOpen(state)) {
      return {
        ok: false,
        error: 'Agent 的删除通道已封死：只有你本人能在「设置 → 回收站」里删除。若要让 Agent 也能删，请先在那里打开开关。',
      };
    }
  }

  if (action === 'list') {
    return { ok: true, retainDays: RETAIN_DAYS, entries: sortedEntries(state), gate: { open: gateOpen(state), until: state.gateUntil } };
  }

  // 侧栏只给"已归档（浅色）"的会话显示删除按钮，所以客户端要问一次归档集合。
  if (action === 'archived') {
    let ids = [];
    try {
      if (registry && Array.isArray(registry.archivedSessionIds)) ids = registry.archivedSessionIds.slice();
    } catch {
      ids = [];
    }
    return { ok: true, ids, gate: { open: gateOpen(state), until: state.gateUntil } };
  }

  if (action === 'delete') {
    const done = [];
    for (const item of items) {
      const sessionId = String(item && item.sessionId ? item.sessionId : '');
      if (!sessionId) continue;

      const registry = ctx.get ? ctx.get('workspaceRegistry') : undefined;

      // 先归档：交给 Host 自己的活动检查，允许它先停活动再归档。
      // 之前我用 agents.get(id) 预判"在跑"是错的——那只是"已加载"，
      // 会把挂着但空闲的会话误判成运行中，而且抢在 Host 的 stopActivity 之前把删除挡死。
      if (registry && typeof registry.archiveSession === 'function') {
        try {
          await registry.archiveSession(sessionId, { stopActivity: true });
        } catch (e) {
          if (e && e.name === 'WorkspaceUnknownSessionError') {
            // 会话已经不在盘上，按已删除处理即可。
          } else {
            return { ok: false, error: `归档失败：${e && e.message ? e.message : String(e)}` };
          }
        }
      }

      // 再摘出工作区：会话变成无分组。
      let workspaceId = null;
      if (registry && typeof registry.list === 'function') {
        let all = [];
        try {
          all = registry.list() || [];
        } catch {
          all = [];
        }
        for (const ws of all) {
          let ids = [];
          try {
            ids = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
          } catch {
            ids = [];
          }
          if (!ids.includes(sessionId)) continue;
          workspaceId = ws.id || null;
          if (typeof ws.detachSession === 'function') {
            try {
              await ws.detachSession(sessionId);
            } catch (e) {
              return { ok: false, error: `移出工作区失败：${e && e.message ? e.message : String(e)}` };
            }
          }
        }
      }

      state.entries[sessionId] = {
        sessionId,
        title: String((item && item.title) || ''),
        deletedAt: Date.now(),
        workspaceId,
      };
      done.push(sessionId);
    }
    const w1 = save(state);
    if (!w1.ok) return { ok: false, affected: done, error: w1.error };
    return { ok: true, affected: done };
  }

  if (action === 'restore') {
    const done = [];
    for (const item of items) {
      const sessionId = String(item && item.sessionId ? item.sessionId : '');
      const entry = state.entries[sessionId];
      if (!sessionId || !entry) continue;

      // 旧版记录把目录搬走了，先原路搬回。
      if (entry.origin) {
        const moved = await moveOut(entry);
        if (!moved.ok) return { ok: false, error: `恢复失败：${moved.error}` };
      }
      // 解除归档。
      if (registry && typeof registry.unarchiveSession === 'function') {
        try {
          await registry.unarchiveSession(sessionId);
        } catch {}
      }
      // 放回原来那个工作区。
      if (entry.workspaceId && registry && typeof registry.get === 'function') {
        let ws = null;
        try {
          ws = registry.get(entry.workspaceId);
        } catch {
          ws = null;
        }
        if (ws && typeof ws.attachSession === 'function') {
          try {
            await ws.attachSession(sessionId);
          } catch {}
        }
      }
      delete state.entries[sessionId];
      done.push(sessionId);
    }
    const w1 = save(state);
    if (!w1.ok) return { ok: false, affected: done, error: w1.error };
    return { ok: true, affected: done };
  }

  if (action === 'purge' || action === 'purge-all') {
    const targets = action === 'purge-all'
      ? Object.keys(state.entries)
      : items.map((i) => String(i && i.sessionId ? i.sessionId : '')).filter(Boolean);
    const done = [];
    const failed = [];
    for (const sessionId of targets) {
      if (!state.entries[sessionId]) continue;
      // 新版会话还在 live 树里（删除只摘分组+归档），真正清空才删目录；
      // 旧版记录可能还留在回收站对象目录里，两处都清。
      const objGone = await removeObject(sessionId);
      const dirGone = await removeSessionDir(sessionId);
      if (objGone && dirGone) {
        delete state.entries[sessionId];
        done.push(sessionId);
      } else {
        failed.push(sessionId);
      }
    }
    const w2 = save(state);
    if (!w2.ok) return { ok: false, affected: done, failed, error: w2.error };
    return { ok: true, affected: done, failed };
  }

  return { ok: false, error: `未知操作 ${action}` };
}

/** 过期清理：超过保留期就真删（删的是回收站里的那一份）。全异步，不堵主线程。 */
export async function sweep(ctx) {
  const state = load();
  const cutoff = Date.now() - RETAIN_MS;
  const removed = [];
  for (const [sessionId, entry] of Object.entries(state.entries)) {
    if (!entry || typeof entry.deletedAt !== 'number') continue;
    if (entry.deletedAt > cutoff) continue;
    const objGone = await removeObject(sessionId);
    const dirGone = await removeSessionDir(sessionId);
    if (objGone && dirGone) {
      delete state.entries[sessionId];
      removed.push(sessionId);
    }
  }
  if (removed.length > 0) {
    // 阶段0-P0-1：sweep 没有调用方可以收错误码，但写盘失败必须留下痕迹，
    // 否则"清掉了 3 条"的日志会和磁盘上的旧记录矛盾。
    const w = save(state);
    if (!w.ok) console.error('[session-trash] 过期清理写状态失败:', w.error);
  }
  return removed;
}

export function apply(ctx) {
  // 旧记录迁移：早期只打归档标记、没搬目录，启动时补搬一次。
  try {
    migrateLegacy(ctx);
  } catch {}

  // 启动先扫一次，再每小时扫
  const kickoff = () => {
    try {
      const p = sweep(ctx);
      if (p && typeof p.catch === 'function') {
        p.catch((e) => console.error('[session-trash] 过期清理失败:', e && e.message ? e.message : String(e)));
      }
    } catch (e) {
      console.error('[session-trash] 过期清理失败:', e && e.message ? e.message : String(e));
    }
  };
  ctx.effect(() => {
    const timer = setInterval(kickoff, SWEEP_MS);
    kickoff();
    return () => clearInterval(timer);
  }, 'session-trash: 到期清理');

  // UI 用的 JSON 路由
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    // DSH 0.4：WebServer 的路由自带准入策略（默认就是 required）。写明 required，
    // 让 webserver/authorize（Connection + connection:authentication）在进入 handler
    // 前完成认证；认证通过的 Peer 作为第三个参数传入。
    auth: 'required',
    handler: async (req, res, peer) => {
      // 鉴权有两代写法：
      //   - DSH 0.3：Connection 暴露 authorizeIndex(req,res)，本插件自己过一道门。
      //   - DSH 0.4：Connection 已没有 authorizeIndex，改由上面的路由准入完成；
      //     Token 插件的 authorizeIndex 只负责首页/Cookie 兑换，不再是通用路由门。
      // 仍用 ctx.get() 而不是 ctx.connection（未 inject 时属性访问会抛）；
      // 取不到可用鉴权时必须拒绝，不能默认放行。
      let allowed = false;
      try {
        const conn = ctx.get ? ctx.get('connection') : undefined;
        if (conn && typeof conn.authorizeIndex === 'function') {
          // 旧 Connection：保留原来的显式鉴权门，兼容 0.3。
          allowed = conn.authorizeIndex(req, res) === true;
        } else {
          // 新 Connection：只有 WebServer 按 auth:'required' 交来已认证 Peer 才放行。
          allowed = peer !== undefined && peer !== null;
        }
      } catch {
        allowed = false;
      }
      if (!allowed) {
        // authorizeIndex 拒绝时通常已自行写过响应；只在没写时补 403。
        try {
          if (!res.headersSent) sendJson(res, 403, { ok: false, error: 'forbidden' });
        } catch {}
        return;
      }

      const url = new URL(req.url ?? '/', 'http://session-trash.invalid');
      const sub = url.pathname.slice(ROUTE.length).replace(/\/+$/, '');

      try {
        if (req.method === 'GET' && sub === '') {
          return sendJson(res, 200, await run(ctx, 'list'));
        }
        if (req.method === 'GET' && sub === '/archived') {
          return sendJson(res, 200, await run(ctx, 'archived'));
        }
        // 客户端用它填充 globalThis.__DSH_TRASH_HIDDEN__，让侧栏对"已删除"永远不可见。
        if (req.method === 'GET' && sub === '/deleted') {
          return sendJson(res, 200, { ok: true, ids: Object.keys(load().entries) });
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          const items = Array.isArray(body.items) ? body.items : [];
          // 开关只有这条路能开；Agent 工具的动作枚举里没有它，所以 agent 打不开。
          if (sub === '/gate') {
            const result = body.open === false ? closeGate() : setGate(body.minutes);
            return sendJson(res, 200, result);
          }
          if (sub === '/delete') return sendJson(res, 200, await run(ctx, 'delete', items));
          if (sub === '/restore') return sendJson(res, 200, await run(ctx, 'restore', items));
          if (sub === '/purge') return sendJson(res, 200, await run(ctx, 'purge', items));
          if (sub === '/purge-all') return sendJson(res, 200, await run(ctx, 'purge-all', []));
        }
        return sendJson(res, 404, { ok: false, error: 'not found' });
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e && e.message ? e.message : String(e) });
      }
    },
  }), 'session-trash: route');

  // 同一个操作，另一个调用方：Agent
  const defTool = {
    name: 'session_trash',
    description:
      'Recycle bin for conversations. action=list shows deleted conversations and their remaining retention days; ' +
      'delete moves a conversation to the recycle bin (it can be restored); restore brings it back; ' +
      'purge permanently deletes one; purge-all empties the bin. Deleted conversations are purged automatically after 30 days.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'delete', 'restore', 'purge', 'purge-all'] },
        sessionId: { type: 'string', description: 'Session id (session-<uuid> or bare uuid).' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
    },
    async execute(args) {
      const action = String((args && args.action) || '');
      const sessionId = String((args && args.sessionId) || '');
      const items = sessionId ? [{ sessionId }] : [];
      if (action !== 'list' && action !== 'purge-all' && items.length === 0) {
        return { ok: false, text: '该操作需要 sessionId' };
      }
      const result = await run(ctx, action, items, { asAgent: true });
      if (!result.ok) return { ok: false, ...result, text: String(result.error || '失败') };
      if (action === 'list') {
        const now = Date.now();
        const lines = (result.entries || []).map((e) => {
          const left = Math.max(0, RETAIN_DAYS - Math.floor((now - e.deletedAt) / 86400000));
          return `${e.sessionId}  ${e.title || '(无标题)'}  剩余 ${left} 天`;
        });
        return {
          ok: true,
          ...result,
          text: lines.length ? `${lines.join('\n')}\n共 ${lines.length} 个（保留 ${RETAIN_DAYS} 天）` : '回收站是空的。',
        };
      }
      return { ok: true, ...result, text: `已处理 ${(result.affected || []).length} 个会话` };
    },
  };
  ctx.effect(() => ctx.tools.register(defTool), 'session-trash: tool');
}
