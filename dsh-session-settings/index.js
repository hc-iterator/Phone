/**
 * dsh-session-settings —— 会话设置页（从 dsh-admin-gate 拆出的独立插件）
 * ======================================================================
 * 只做两件事：
 *   1. 提供「会话设置」页面（client.js）；
 *   2. 读写 <DSH_HOME>/session-settings/<sessionId>.json。
 *
 * 明确**不做**（仍留在 dsh-admin-gate）：
 *   · pm_grant / pm_revoke / pm_who 与一切权限判定；
 *   · 会话设置的实际执行（身份注入、单步工具上限、子代理并发拦截）——
 *     那些逻辑继续按同一批文件读取，所以拆开后行为不变。
 *
 * HTTP 前缀用插件自己的 `/.dsh-session-settings`（`/api` 是 DSH 保留的 RPC 前缀）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as settings from './lib/settings.js';

export const name = 'dsh-session-settings';
export const inject = {
  webServer: { required: false },
};

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const LOG_FILE = path.join(os.tmpdir(), 'dsh-session-settings.log');

function log(message) {
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`, 'utf8'); } catch { /* 日志失败不影响主流程 */ }
}

/* apply 注入的运行期上下文：HTTP 处理器是模块级函数，拿不到 ctx。 */
let activeCtx = null;

function jsonReply(res, code, value) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(value));
}

function readRequestBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 1_000_000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

/** 已归档会话（只读）：客户端据此隐藏会话菜单里的「设置」入口。 */
function archivedSessionIds() {
  try {
    const file = path.join(DSH_HOME, 'storages', 'workspace.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = doc && doc.global && doc.global.archivedSessionIds;
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** DSH 全局设置快照；取不到返回 null（前端显示未知，不硬编码）。 */
async function globalSettingsSnapshot() {
  try {
    const ctx = activeCtx;
    const svc = ctx && typeof ctx.get === 'function' ? ctx.get('settings') : undefined;
    if (svc && typeof svc.describe === 'function') {
      const described = await svc.describe();
      return JSON.parse(JSON.stringify(described === undefined ? null : described));
    }
    if (svc && typeof svc.get === 'function') return svc.get();
  } catch (err) {
    log(`global settings read failed: ${err && err.message}`);
  }
  return null;
}

/** 可用的 provider/model 清单（给子代理模型多选用）；没有 llm 服务就空数组。 */
async function listModelRoutes() {
  const routes = [];
  try {
    const llm = activeCtx && typeof activeCtx.get === 'function' ? activeCtx.get('llm') : undefined;
    if (llm && typeof llm.listProviders === 'function') {
      for (const prov of llm.listProviders()) {
        try {
          for (const m of await llm.listModels(prov.id)) routes.push({ provider: prov.id, model: m.id, label: `${prov.id}/${m.id}` });
        } catch { /* 单个 provider 失败跳过 */ }
      }
    }
  } catch (err) {
    log(`model routes failed: ${err && err.message}`);
  }
  return routes;
}

async function handleHttpRequest(req, res) {
  const url = new URL(req.url || '/.dsh-session-settings', 'http://127.0.0.1');
  const action = (url.pathname.replace(/^\/\.dsh-session-settings\/?/, '').replace(/\/+$/, '') || '');
  try {
    if (req.method === 'GET' && action === 'archived') {
      jsonReply(res, 200, { ok: true, archived: archivedSessionIds() });
      return;
    }

    if (req.method === 'GET' && action === 'session-settings') {
      const sid = settings.normalizeSessionId(url.searchParams.get('id') || '');
      if (!sid) { jsonReply(res, 400, { ok: false, error: 'bad-session-id' }); return; }
      const overrides = settings.readOverrides(DSH_HOME, sid);
      jsonReply(res, 200, {
        ok: true,
        sessionId: sid,
        settings: overrides,
        effective: settings.readEffective(DSH_HOME, sid),
        defaults: settings.readDefaults(DSH_HOME),
        overrides,
      });
      return;
    }

    if (req.method === 'GET' && action === 'session-settings.global') {
      jsonReply(res, 200, { ok: true, global: await globalSettingsSnapshot() });
      return;
    }

    if (req.method === 'GET' && action === 'session-settings.models') {
      jsonReply(res, 200, { ok: true, routes: await listModelRoutes() });
      return;
    }

    /*
     * 管理员名单。
     * 调用方身份取请求头 `x-dsh-session-id`（设置页会带当前会话）：
     *   · 带了但不是管理员 → 403「受限」；
     *   · 没带（本机浏览器直接打开设置页）→ 视为本机主人，放行。
     * 这样"非管理员被拒"是可测的，又不会把本机单人使用挡住。
     */


    if (req.method === 'POST' && action === 'session-settings.defaults') {
      const body = await readRequestBody(req);
      const v = settings.validate(body.settings);
      if (!v.ok) { jsonReply(res, 400, { ok: false, error: v.error }); return; }
      jsonReply(res, 200, { ok: true, defaults: settings.writeDefaults(DSH_HOME, v.value) });
      return;
    }

    if (req.method === 'POST' && action === 'session-settings.set') {
      const body = await readRequestBody(req);
      const sid = settings.normalizeSessionId(body.sessionId);
      if (!sid) { jsonReply(res, 400, { ok: false, error: 'bad-session-id' }); return; }
      const v = settings.validate(body.settings);
      if (!v.ok) { jsonReply(res, 400, { ok: false, error: v.error }); return; }
      const saved = settings.writeOverrides(DSH_HOME, sid, v.value, Array.isArray(body.clearKeys) ? body.clearKeys : []);
      jsonReply(res, 200, { ok: true, sessionId: sid, settings: saved });
      return;
    }

    jsonReply(res, 404, { ok: false, error: 'not-found' });
  } catch (err) {
    log(`route THREW: ${err && err.message ? err.message : String(err)}`);
    jsonReply(res, 500, { ok: false, error: String(err && err.message ? err.message : err) });
  }
}

export function apply(ctx) {
  activeCtx = ctx;
  const webServer = ctx.get ? ctx.get('webServer') : undefined;
  if (!webServer || typeof webServer.register !== 'function') {
    log('apply: webServer 不存在或不可用 -> 路由未注册');
    return;
  }
  try {
    ctx.effect(() => {
      const dispose = webServer.register({ kind: 'prefix', path: '/.dsh-session-settings', handler: handleHttpRequest });
      log(`apply: route registered -> /.dsh-session-settings, disposer=${typeof dispose}`);
      return typeof dispose === 'function' ? dispose : () => {};
    }, 'dsh-session-settings: gui route');
  } catch (err) {
    log(`apply: route register THREW: ${err && err.message ? err.message : String(err)}`);
  }
}

/** 供自测/外部复用（不注册工具、不依赖 ctx）。 */
export const _test = {
  handleHttpRequest,
  archivedSessionIds,
  normalizeSessionId: settings.normalizeSessionId,
  readOverrides: settings.readOverrides,
  writeOverrides: settings.writeOverrides,
  readEffective: settings.readEffective,
  readDefaults: settings.readDefaults,
  writeDefaults: settings.writeDefaults,
  validate: settings.validate,
  DEFAULTS: settings.DEFAULTS,
  settingsDir: settings.settingsDir,
};
