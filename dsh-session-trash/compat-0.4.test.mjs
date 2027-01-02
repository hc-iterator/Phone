// Isolated compatibility test for dsh-session-trash on DSH 0.4.0-rc.2.
// Uses a temporary DSH_HOME and an in-memory workspace registry; never touches
// the live profile, live runtime copy, or the real trash ledger.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trash-compat-'));
process.env.DSH_HOME = root;
const sessionsRoot = path.join(root, 'sessions');
fs.mkdirSync(sessionsRoot, { recursive: true });

function mkSession(id, bucket = 'ws-a') {
  const dir = path.join(sessionsRoot, bucket, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), 'dummy-session');
  return dir;
}
const dirA = mkSession('session-a');
const dirB = mkSession('session-b');

let pass = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { console.log('FAIL ' + name + ' ' + detail); process.exitCode = 1; }
}

const archived = new Set();
const calls = [];
const workspaces = [{
  id: 'ws-1',
  title: 'Workspace 1',
  sessionIds: ['session-a', 'session-b'],
  async attachSession(id) {
    if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
    calls.push(['attach', id]);
  },
  async detachSession(id) {
    this.sessionIds = this.sessionIds.filter((x) => x !== id);
    calls.push(['detach', id]);
  },
}];
const registry = {
  get archivedSessionIds() { return [...archived]; },
  list() { return workspaces; },
  get(id) { return workspaces.find((w) => w.id === id); },
  async archiveSession(id, options) {
    archived.add(id);
    calls.push(['archive', id, options]);
  },
  async unarchiveSession(id) {
    archived.delete(id);
    calls.push(['unarchive', id]);
  },
};

// 0.4.0-rc.2 Connection host service: no authorizeIndex.
const connection = Object.create(null);
const webRoutes = new Map();
const tools = new Map();
const cleanups = [];
const ctx = {
  get(name) {
    if (name === 'connection') return connection;
    if (name === 'workspaceRegistry') return registry;
    return undefined;
  },
  effect(cb) {
    const r = cb();
    if (typeof r === 'function') cleanups.push(r);
    return () => {};
  },
  webServer: {
    register(route) {
      webRoutes.set(route.path, route);
      return () => {};
    },
  },
  tools: {
    register(def) {
      tools.set(def.name, def);
      return () => {};
    },
  },
};

const target = process.argv[2]
  ? path.resolve(process.argv[2])
  : fileURLToPath(new URL('./index.js', import.meta.url));
const mod = await import(pathToFileURL(target).href + '?t=' + Date.now());
mod.apply(ctx, {});

const peer = { principal: { kind: 'owner' } };
async function call(method, sub, body, withPeer = true) {
  const route = webRoutes.get('/plugin/session-trash');
  assert.ok(route, 'route must be registered');
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = '/plugin/session-trash' + sub;
  req.headers = {};
  let status = null;
  let out = '';
  const res = {
    headersSent: false,
    writeHead(s) { status = s; this.headersSent = true; return this; },
    end(chunk) { if (chunk !== undefined) out += String(chunk); this.headersSent = true; },
  };
  await route.handler(req, res, withPeer ? peer : undefined);
  let json = null;
  try { json = JSON.parse(out); } catch {}
  return { status, out, json };
}

function state() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'dsh-session-trash', 'trash.json'), 'utf8'));
  } catch {
    return { entries: {} };
  }
}

// --- auth + list entry -----------------------------------------------------
const route = webRoutes.get('/plugin/session-trash');
check('route declares required auth for 0.4 webServer', route.auth === 'required', String(route.auth));
let r = await call('GET', '');
check('authenticated list entry works', r.status === 200 && r.json && r.json.ok === true, `status=${r.status} body=${r.out}`);
r = await call('GET', '', undefined, false);
check('no-Peer call is refused', r.status === 401 || r.status === 403, `status=${r.status} body=${r.out}`);

// --- delete entry ----------------------------------------------------------
r = await call('POST', '/delete', { items: [{ sessionId: 'session-a', title: 'A' }] });
check('HTTP delete succeeds', r.status === 200 && r.json && r.json.ok === true, `status=${r.status} body=${r.out}`);
check('delete archives with stopActivity', archived.has('session-a') && calls.some((c) => c[0] === 'archive' && c[1] === 'session-a' && c[2] && c[2].stopActivity === true));
check('delete detaches from workspace', !workspaces[0].sessionIds.includes('session-a'));
check('delete keeps session directory', fs.existsSync(dirA));
check('delete writes ledger entry', state().entries['session-a'] && state().entries['session-a'].workspaceId === 'ws-1');
r = await call('GET', '/archived');
check('archived entry lists the archived id', r.status === 200 && r.json.ok === true && r.json.ids.includes('session-a'), `status=${r.status} body=${r.out}`);
r = await call('GET', '/deleted');
check('deleted entry lists the hidden id', r.status === 200 && r.json.ok === true && r.json.ids.includes('session-a'), `status=${r.status} body=${r.out}`);
r = await call('GET', '');
check('list entry returns the deleted record', r.status === 200 && r.json.entries.some((e) => e.sessionId === 'session-a'), `status=${r.status} body=${r.out}`);

// --- restore entry ---------------------------------------------------------
r = await call('POST', '/restore', { items: [{ sessionId: 'session-a', title: 'A' }] });
check('HTTP restore succeeds', r.status === 200 && r.json && r.json.ok === true, `status=${r.status} body=${r.out}`);
check('restore unarchives', !archived.has('session-a'));
check('restore reattaches to original workspace', workspaces[0].sessionIds.includes('session-a'));
check('restore removes ledger entry', !state().entries['session-a']);
check('restore keeps session directory', fs.existsSync(dirA));

// --- purge entry -----------------------------------------------------------
r = await call('POST', '/delete', { items: [{ sessionId: 'session-a', title: 'A' }] });
assert.equal(r.status, 200, r.out);
r = await call('POST', '/purge', { items: [{ sessionId: 'session-a', title: 'A' }] });
check('HTTP purge succeeds', r.status === 200 && r.json && r.json.ok === true && r.json.affected.includes('session-a'), `status=${r.status} body=${r.out}`);
check('purge removes session directory', !fs.existsSync(dirA));
check('purge removes ledger entry', !state().entries['session-a']);

// --- purge-all entry -------------------------------------------------------
r = await call('POST', '/delete', { items: [{ sessionId: 'session-b', title: 'B' }] });
assert.equal(r.status, 200, r.out);
r = await call('POST', '/purge-all', {});
check('HTTP purge-all succeeds', r.status === 200 && r.json && r.json.ok === true && r.json.affected.includes('session-b'), `status=${r.status} body=${r.out}`);
check('purge-all removes session directory', !fs.existsSync(dirB));
check('purge-all empties ledger', Object.keys(state().entries).length === 0);

// --- agent tool entry + gate ----------------------------------------------
const tool = tools.get('session_trash');
check('agent tool registered', !!tool && typeof tool.execute === 'function');
const dirD = mkSession('session-d');
workspaces[0].sessionIds.push('session-d');
// Delete via the tool while the gate is closed must be refused.
let t = await tool.execute({ action: 'delete', sessionId: 'session-d' });
check('agent delete refused while gate closed', t.ok === false && /Agent 的删除通道已封死/.test(t.text || ''), JSON.stringify(t));
check('refused agent delete changes nothing', !archived.has('session-d') && workspaces[0].sessionIds.includes('session-d'));
r = await call('POST', '/gate', { open: true, minutes: 10 });
check('UI gate-open entry works', r.status === 200 && r.json && r.json.ok === true && r.json.open === true, `status=${r.status} body=${r.out}`);
t = await tool.execute({ action: 'delete', sessionId: 'session-d' });
check('agent delete allowed while gate open', t.ok === true, JSON.stringify(t));
check('agent delete archives and detaches session-d', archived.has('session-d') && !workspaces[0].sessionIds.includes('session-d'));
r = await call('POST', '/gate', { open: false });
check('UI gate-close entry works', r.status === 200 && r.json && r.json.ok === true && r.json.open === false, `status=${r.status} body=${r.out}`);
t = await tool.execute({ action: 'list' });
check('agent list works without the gate', t.ok === true && /session-d/.test(t.text || ''), JSON.stringify(t));

// Clean up timers/fibers from apply().
for (const c of cleanups) { try { c(); } catch {} }
fs.rmSync(root, { recursive: true, force: true });
console.log(`\nRESULT: ${pass} checks passed${process.exitCode ? ' (with failures)' : ''}`);
process.exit(process.exitCode || 0);
