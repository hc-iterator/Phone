import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-clawsgo.mjs';
import { CloudHostManager, buildTools, apply } from '../index.js';
import {
  CREDENTIAL_KEY, importCredential, readStoredCredential, clawsgoTokenHelperCandidates, readTokenFromClawsgo,
} from '../lib/credentials.js';
import { redactText, safeTail } from '../lib/redact.js';

const TOKEN = 'test-clawsgo-token-abcdefghijklmnop';
const FAST = {
  requestTimeoutMs: 400,
  doorTimeoutMs: 400,
  probeTimeoutMs: 200,
  rebuildRequestTimeoutMs: 400,
  rebuildActiveTimeoutMs: 120,
  upScriptTimeoutMs: 500,
  gateReadyTimeoutMs: 400,
  pollIntervalMs: 8,
  probeIntervalMs: 4,
  terminalOpenDelayMs: 0,
  terminalEchoDelayMs: 0,
};

class FakeCredentials {
  constructor() { this.records = new Map(); }
  async readRecord(key) { return this.records.get(key); }
  async modifyRecord(key, mutate) {
    const cur = this.records.get(key);
    const next = await mutate(cur);
    if (next !== undefined) this.records.set(key, next);
    return next === undefined ? cur : next;
  }
  async deleteRecord(key) { this.records.delete(key); }
}

function approvalMock(outcome = 'allowed-once') {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      return typeof outcome === 'function' ? outcome(req) : outcome;
    },
  };
}

function makeGate(state) {
  return async function gateFetch(url, init = {}) {
    const u = new URL(url);
    if (u.pathname === '/') {
      state.gateProbeCalls += 1;
      if (state.gateAlwaysHttp) return new Response('failed', { status: state.gateAlwaysHttp });
      if (state.gateProbeCalls > state.gateReadyAfterProbes) {
        return new Response('<html>DOOR_DENIED</html>', { status: 403, headers: { 'content-type': 'text/html' } });
      }
      return new Response('not ready', { status: 404 });
    }
    if (u.pathname === '/__token/door/code') {
      state.doorCalls += 1;
      if (state.doorForceError) {
        return new Response(JSON.stringify({ ok: false, error: 'forced' }), { status: state.doorForceError });
      }
      const secret = init.headers?.['X-Token-Agent-Secret'];
      if (secret !== state.secret) {
        return new Response(JSON.stringify({ ok: false, error: 'bad secret' }), { status: 403 });
      }
      state.doorCounter += 1;
      return new Response(JSON.stringify({
        ok: true, code: String(state.doorCounter).padStart(8, '0'), counter: state.doorCounter, window: 5,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };
}

async function makeRig(opts = {}) {
  const mock = await startMock(opts.mock || {});
  if (typeof opts.setup === 'function') await opts.setup(mock.state);
  const credentials = opts.credentials === null
    ? null
    : new FakeCredentials();
  if (credentials && opts.importCredential !== false) await importCredential(credentials, TOKEN, 'test');
  const approval = Object.prototype.hasOwnProperty.call(opts, 'approval') ? opts.approval : approvalMock('allowed-once');
  const gateFetch = opts.gateFetch || makeGate(mock.state);
  const clawsgoTokenReader = Object.prototype.hasOwnProperty.call(opts, 'clawsgoTokenReader')
    ? opts.clawsgoTokenReader
    : async () => TOKEN;
  const manager = new CloudHostManager({
    config: { apiBase: mock.baseUrl, ...FAST, ...(opts.config || {}) },
    credentials,
    approval,
    fetchImpl: globalThis.fetch,
    gateFetchImpl: gateFetch,
    WebSocketImpl: globalThis.WebSocket,
    clawsgoTokenReader,
  });
  return { mock, credentials, approval, manager, gateFetch, clawsgoTokenReader };
}

async function withRig(opts, fn) {
  const rig = await makeRig(opts);
  try { return await fn(rig); }
  finally { await rig.mock.close(); }
}

const exec = () => ({ agent: { id: 'test-agent' }, callId: 'call-test-1', signal: new AbortController().signal });
const names = (state) => state.calls.map((c) => c.name);
const count = (state, name) => names(state).filter((x) => x === name).length;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(fn, ms = 1500) {
  const until = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > until) throw new Error('waitUntil timed out');
    await sleep(5);
  }
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('manifest, metadata and tool registration', async () => {
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.name, '@local/dsh-cloud-host-manager');
  assert.equal(pkg.version, '0.1.1');
  // 2027-01-02 DSH 0.4.0-rc.2：兼容范围放宽到 <0.5（0.4 的 tool 契约 output:{schema,render} 本来就用对了）
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.2 <0.5');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  for (const f of ['../locale/zh.json', '../locale/en.json', '../icon.svg', '../docs/DETAIL.md']) {
    assert.ok((await fs.readFile(new URL(f, import.meta.url), 'utf8')).length > 10);
  }
  const tools = buildTools({});
  assert.deepEqual(tools.map((t) => t.name), [
    'cloud_host_status', 'cloud_host_connect', 'cloud_host_rebuild',
    'cloud_host_up', 'cloud_host_door', 'cloud_host_auth',
  ]);
  for (const t of tools) {
    assert.equal(typeof t.execute, 'function');
    assert.equal(t.output.schema.type, 'object');
    assert.equal(t.parameters.type, 'object');
  }
  const registered = [];
  const fakeCtx = {
    tools: { register(def) { registered.push(def); return () => {}; } },
    effect(fn) { return fn(); },
    get() { return undefined; },
  };
  await apply(fakeCtx, { apiBase: 'http://127.0.0.1:9' });
  assert.equal(registered.length, 6);
  assert.ok(registered.every((t) => t.name.startsWith('cloud_host_')));
});

test('redaction and byte-safe tail', async () => {
  const s = 'Bearer abcdefghijklmnop https://x/?token=secretvalue123&code=12345678 abcdef0123456789abcdef0123456789abcdef0123456789';
  const out = redactText(s, ['secretvalue123']);
  assert.ok(!out.includes('abcdef0123456789abcdef0123456789abcdef0123456789'));
  assert.ok(!out.includes('token=secretvalue123'));
  assert.ok(!out.includes('code=12345678'));
  assert.match(out, /Bearer \[REDACTED\]/);
  const tailed = safeTail('0123456789', 4);
  assert.equal(tailed.truncated, true);
  assert.equal(tailed.text, '6789');
});

test('auth: file import, status and clear never expose token', async () => {
  const rig = await makeRig({});
  try {
    const tmp = new URL(`./.tmp-token-${process.pid}.txt`, import.meta.url);
    await fs.writeFile(tmp, `"${TOKEN}"\n`, 'utf8');
    try {
      const imported = await rig.manager.auth({ action: 'import', source: 'file', path: tmp.pathname.replace(/^\/([A-Za-z]:)/, '$1') });
      assert.equal(imported.ok, true);
      assert.equal(imported.configured, true);
      assert.ok(!JSON.stringify(imported).includes(TOKEN));
      const stored = await readStoredCredential(rig.credentials);
      assert.equal(stored.token, TOKEN);
      const status = await rig.manager.auth({ action: 'status' });
      assert.equal(status.configured, true);
      assert.ok(!JSON.stringify(status).includes(TOKEN));
      const cleared = await rig.manager.auth({ action: 'clear' });
      assert.equal(cleared.configured, false);
      assert.equal(await rig.credentials.readRecord(CREDENTIAL_KEY), undefined);
    } finally { await fs.rm(tmp, { force: true }); }
  } finally { await rig.mock.close(); }
});

test('auth: configurable ClawsGO local-storage helper path (installed-copy fallback)', async () => {
  const helper = new URL(`./.tmp-helper-${process.pid}.mjs`, import.meta.url);
  const helperToken = 'helper-imported-token-abcdefghij';
  await fs.writeFile(helper, `export async function readClawsgoToken() { return ${JSON.stringify(helperToken)}; }\n`, 'utf8');
  try {
    assert.ok(clawsgoTokenHelperCandidates(fileURLToPath(helper)).includes(fileURLToPath(helper)));
    assert.equal(await readTokenFromClawsgo(fileURLToPath(helper)), helperToken);
  } finally {
    await fs.rm(helper, { force: true });
  }
});

test('status: missing credentials is a clear not_configured error', async () => {
  await withRig({ credentials: null }, async ({ manager }) => {
    const r = await manager.status({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'credentials_unavailable');
  });
});

test('status: read-only API path, summary trimming and no wake/ticket/door', async () => {
  await withRig({}, async ({ manager, mock }) => {
    const r = await manager.status({}, exec());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.host.hostId, 'host-cloud-test');
    assert.equal(r.host.kind, 'cloud');
    assert.equal(r.host.online, true);
    assert.equal(r.engine.state, 'active');
    assert.equal(r.resources.cpus, 8);
    assert.equal(r.running, 1);
    assert.equal(r.projectCount, 2);
    assert.equal('samples' in r.resources, false);
    assert.equal(r.dshGate.state, 'not_checked');
    assert.deepEqual(names(mock.state), ['getTeams', 'getHosts', 'getHostStatus']);
    assert.equal(mock.state.tickets, 0);
    assert.equal(mock.state.doorCalls, 0);
    assert.equal(mock.state.gateProbeCalls, 0);
    assert.equal(r.lastOp, undefined);

    const p = await manager.status({ probe: true }, exec());
    assert.equal(p.ok, true);
    assert.equal(p.dshGate.state, 'ready');
    assert.equal(p.dshGate.httpStatus, 403);
    assert.equal(mock.state.doorCalls, 0);
    assert.equal(mock.state.tickets, 0);
  });
});

test('host selection: cloud offline never falls back to local; ambiguity never guesses', async () => {
  await withRig({}, async ({ manager, mock }) => {
    mock.state.hosts = [
      { id: 'host-cloud-test', teamId: 'team-test', instanceId: 'instance-test', kind: 'cloud', online: false },
      { id: 'host-local-test', teamId: 'team-test', kind: 'local', online: true },
    ];
    const r = await manager.status({}, exec());
    assert.equal(r.ok, true);
    assert.equal(r.host.hostId, 'host-cloud-test');
    assert.equal(r.host.online, false);

    mock.state.hosts.push({ id: 'host-cloud-two', teamId: 'team-test', instanceId: 'instance-two', kind: 'cloud', online: true });
    const amb = await manager.status({}, exec());
    assert.equal(amb.ok, false);
    assert.equal(amb.code, 'host_ambiguous');
    const before = count(mock.state, 'getHostStatus');
    const pick = await manager.status({ host: 'host-cloud-test' }, exec());
    assert.equal(pick.ok, true);
    assert.equal(count(mock.state, 'getHostStatus'), before + 1);

    mock.state.teams = [{ id: 'team-test' }, { id: 'team-two' }];
    const teamAmb = await manager.status({}, exec());
    assert.equal(teamAmb.ok, false);
    assert.equal(teamAmb.code, 'team_ambiguous');
  });
});

test('host selection: local host is rejected before approval/rebuild', async () => {
  await withRig({ config: { hostId: 'host-local-test' } }, async ({ manager, mock, approval }) => {
    const r = await manager.rebuild({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'host_not_cloud');
    assert.equal(count(mock.state, 'rebuildHost'), 0);
    assert.equal(approval.calls.length, 0);
  });
});

test('connect: wakes, validates terminal, fetches fresh door entry; no up/rebuild', async () => {
  await withRig({}, async ({ manager, mock }) => {
    const r = await manager.connect({}, exec());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.connected, true);
    assert.equal(r.control, 'ok');
    const u = new URL(r.entryUrl);
    assert.equal(u.hostname, '3300-instance-test.sandbox.dormice.clawsgo.cn');
    assert.equal(u.pathname, '/__door/enter');
    assert.equal(u.searchParams.get('client'), 'phone');
    assert.equal(u.searchParams.get('code'), '00000001');
    assert.equal(u.searchParams.get('next'), `/?token=${mock.state.dshToken}`);
    assert.equal(JSON.stringify(r).includes(mock.state.secret), false);
    assert.equal(count(mock.state, 'openHostView'), 1);
    assert.equal(mock.state.tickets, 3); // ping + secret + dsh token
    assert.equal(mock.state.doorCalls, 1);
    assert.equal(mock.state.terminalCommands.includes('bash ~/up.sh'), false);
    assert.equal(count(mock.state, 'rebuildHost'), 0);
  });
});

test('connect: dsh_not_ready does not take a ticket or door code', async () => {
  await withRig({ setup: (s) => { s.gateAlwaysHttp = 404; } }, async ({ manager, mock }) => {
    const r = await manager.connect({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'dsh_not_ready');
    assert.equal(r.stage, 'gate_probe');
    assert.equal(r.details.gate, 'not_ready');
    assert.equal(mock.state.doorCalls, 0);
    assert.equal(mock.state.tickets, 0);
    assert.equal(count(mock.state, 'openHostView'), 1);
    assert.equal(count(mock.state, 'rebuildHost'), 0);
  });
});

test('rebuild: rejected approval sends no rebuildHost', async () => {
  await withRig({ approval: approvalMock('rejected') }, async ({ manager, mock, approval }) => {
    const r = await manager.rebuild({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'approval_denied');
    assert.equal(r.stage, 'approval');
    assert.equal(count(mock.state, 'rebuildHost'), 0);
    assert.equal(approval.calls.length, 1);
    assert.equal(approval.calls[0].toolName, 'cloud_host_rebuild');
    assert.match(approval.calls[0].reason, /rebuildHost/);
  });
});

test('rebuild: missing approval service fails closed', async () => {
  await withRig({ approval: null }, async ({ manager, mock }) => {
    const r = await manager.rebuild({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'approval_unavailable');
    assert.equal(count(mock.state, 'rebuildHost'), 0);
  });
});

test('rebuild: one approved call, poll until active, no automatic up.sh', async () => {
  await withRig({
    setup: (s) => {
      s.statusOverrides = [
        { engine: { state: 'starting' }, status: {}, running: [], projectCount: 0 },
        { engine: { state: 'active' }, status: {}, running: [], projectCount: 0 },
      ];
    },
  }, async ({ manager, mock, approval }) => {
    const r = await manager.rebuild({}, exec());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.rebuilt, true);
    assert.equal(r.engineState, 'active');
    assert.equal(r.next, 'cloud_host_up');
    assert.equal(count(mock.state, 'rebuildHost'), 1);
    assert.equal(approval.calls.length, 1);
    assert.equal(count(mock.state, 'createTerminalTicket'), 0);
    assert.equal(mock.state.terminalCommands.includes('bash ~/up.sh'), false);
    assert.match(r.opId, /^chm-/);
  });
});

test('rebuild: request timeout is uncertain, not retried', async () => {
  await withRig({
    config: { rebuildRequestTimeoutMs: 35, rebuildActiveTimeoutMs: 20 },
    setup: (s) => { s.rebuildDelayMs = 180; },
  }, async ({ manager, mock }) => {
    const r = await manager.rebuild({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'rebuild_result_uncertain');
    assert.equal(r.effect, 'maybe');
    assert.equal(r.retryable, false);
    assert.equal(count(mock.state, 'rebuildHost'), 1);
    await sleep(220);
  });
});

test('rebuild: engine never active times out without another rebuild', async () => {
  await withRig({
    config: { rebuildActiveTimeoutMs: 40, pollIntervalMs: 5 },
    setup: (s) => { s.statusOverrides = [{ engine: { state: 'starting' }, status: {}, running: [], projectCount: 0 }]; },
  }, async ({ manager, mock }) => {
    const r = await manager.rebuild({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'rebuild_not_active');
    assert.equal(r.effect, 'confirmed');
    assert.equal(count(mock.state, 'rebuildHost'), 1);
    assert.ok(count(mock.state, 'getHostStatus') >= 2);
  });
});

test('up: approval, READY + exit 0 + delayed public gate probe, no rebuild', async () => {
  await withRig({ setup: (s) => { s.gateReadyAfterProbes = 2; } }, async ({ manager, mock, approval }) => {
    const r = await manager.up({}, exec());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.upReady, true);
    assert.equal(r.gateReady, true);
    assert.equal(r.dshTokenPresent, true);
    assert.equal(approval.calls.length, 1);
    assert.equal(approval.calls[0].toolName, 'cloud_host_up');
    assert.equal(mock.state.terminalCommands.filter((c) => c === 'bash ~/up.sh').length, 1);
    assert.equal(mock.state.gateProbeCalls, 3);
    assert.equal(count(mock.state, 'rebuildHost'), 0);
    assert.equal(JSON.stringify(r).includes(mock.state.dshToken), false);
  });
});

test('up: __UP_NOT_READY__ or nonzero exit is not success and skips gate', async () => {
  await withRig({ setup: (s) => { s.upScenario = 'not_ready'; } }, async ({ manager, mock }) => {
    const r = await manager.up({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'up_not_ready');
    assert.equal(r.effect, 'maybe');
    assert.equal(r.details.ready, false);
    assert.equal(r.details.notReady, true);
    assert.equal(mock.state.gateProbeCalls, 0);
  });
});

test('up: READY marker alone is not enough when public gate never becomes ready', async () => {
  await withRig({
    config: { gateReadyTimeoutMs: 30, probeIntervalMs: 4 },
    setup: (s) => { s.gateAlwaysHttp = 502; },
  }, async ({ manager, mock }) => {
    const r = await manager.up({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'gate_not_ready');
    assert.equal(r.effect, 'maybe');
    assert.equal(r.details.state, 'not_ready');
    assert.ok(mock.state.gateProbeCalls > 0);
    assert.equal(mock.state.doorCalls, 0);
  });
});

test('up: timeout is reported as up_timeout and does not resend up.sh', async () => {
  await withRig({
    config: { upScriptTimeoutMs: 90, gateReadyTimeoutMs: 50 },
    setup: (s) => { s.upScenario = 'hang'; },
  }, async ({ manager, mock }) => {
    const r = await manager.up({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'up_timeout');
    assert.equal(r.effect, 'maybe');
    assert.equal(mock.state.terminalCommands.filter((c) => c === 'bash ~/up.sh').length, 1);
  });
});

test('door: on-demand code/entry, no secret leak; not-ready sends no code request', async () => {
  await withRig({}, async ({ manager, mock }) => {
    const r = await manager.door({}, exec());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.code, '00000001');
    assert.equal(r.counter, 1);
    assert.equal(new URL(r.entryUrl).searchParams.get('code'), '00000001');
    assert.equal(JSON.stringify(r).includes(mock.state.secret), false);
    assert.equal(count(mock.state, 'openHostView'), 0); // door assumes gate already up
    assert.equal(mock.state.doorCalls, 1);
    const before = mock.state.doorCalls;
    mock.state.gateAlwaysHttp = 404;
    const nr = await manager.door({}, exec());
    assert.equal(nr.ok, false);
    assert.equal(nr.code, 'dsh_not_ready');
    assert.equal(mock.state.doorCalls, before);
  });
});

test('single-flight: a second stateful operation while up is in flight is rejected', async () => {
  await withRig({
    config: { upScriptTimeoutMs: 1000, gateReadyTimeoutMs: 500 },
    setup: (s) => { s.upDelayMs = 160; },
  }, async ({ manager, mock }) => {
    const p = manager.up({}, exec());
    await waitUntil(() => mock.state.terminalCommands.includes('bash ~/up.sh'));
    const r = await manager.door({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'operation_in_progress');
    assert.equal(r.stage, 'lock');
    assert.equal(mock.state.doorCalls, 0);
    const up = await p;
    assert.equal(up.ok, true, JSON.stringify(up));
    assert.equal(count(mock.state, 'rebuildHost'), 0);
  });
});

test('auth: set-auth-token rotates the DSH credential record and is used next call', async () => {
  await withRig({ config: { teamId: 'team-test' } }, async ({ manager, mock, credentials }) => {
    mock.state.rotateOnCalls = ['getHostStatus'];
    const r = await manager.status({}, exec());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(mock.state.rotatedTo);
    const rec = await readStoredCredential(credentials);
    assert.equal(rec.token, mock.state.rotatedTo);
    const again = await manager.status({}, exec());
    assert.equal(again.ok, true);
    const last = [...mock.state.calls].reverse().find((c) => c.name === 'getHostStatus');
    assert.equal(last.authorization, `Bearer ${mock.state.rotatedTo}`);
  });
});

test('auth: UNAUTHORIZED is auth_expired with clear message', async () => {
  await withRig({ setup: (s) => { s.unauthorized = true; } }, async ({ manager }) => {
    const r = await manager.status({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'auth_expired');
    assert.match(r.message, /重新|登录|凭据/);
  });
});

test('auth: 401 auto-syncs a newer ClawsGO desktop token once and retries the original call', async () => {
  const NEW = 'external-new-clawsgo-token-abcdefghijk';
  await withRig({
    setup: (s) => { s.validToken = NEW; },
    clawsgoTokenReader: async () => NEW,
  }, async ({ manager, mock, credentials }) => {
    const r = await manager.status({}, exec());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((await readStoredCredential(credentials)).token, NEW);
    const teamsCalls = mock.state.calls.filter((c) => c.name === 'getTeams');
    assert.equal(teamsCalls.length, 2);
    assert.equal(teamsCalls[0].authorization, `Bearer ${TOKEN}`);
    assert.equal(teamsCalls[1].authorization, `Bearer ${NEW}`);
    const lastStatus = [...mock.state.calls].reverse().find((c) => c.name === 'getHostStatus');
    assert.equal(lastStatus.authorization, `Bearer ${NEW}`);
  });
});

test('auth: 401 with the same local token does not loop or auto-import forever', async () => {
  let reads = 0;
  await withRig({
    setup: (s) => { s.validToken = 'some-other-valid-token-abcdefghijk'; },
    clawsgoTokenReader: async () => { reads += 1; return TOKEN; },
  }, async ({ manager, mock }) => {
    const r = await manager.status({}, exec());
    assert.equal(r.ok, false);
    assert.equal(r.code, 'auth_expired');
    assert.equal(reads, 1);
    assert.equal(count(mock.state, 'getTeams'), 1);
  });
});

test('auth: import rejects an expired token, does not overwrite a valid record, and never reports success', async () => {
  const stale = 'stale-local-clawsgo-token-abcdefghijk';
  await withRig({
    setup: (s) => { s.validToken = TOKEN; }, // existing DSH record TOKEN is valid
    clawsgoTokenReader: async () => stale,
  }, async ({ manager, credentials, mock }) => {
    const r = await manager.auth({ action: 'import', source: 'clawsgo' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'token_expired');
    assert.match(r.message, /重新登录|过期/);
    assert.equal((await readStoredCredential(credentials)).token, TOKEN);
    assert.equal(JSON.stringify(r).includes(stale), false);
    assert.equal(count(mock.state, 'getTeams'), 1);
  });
});

test('auth: import validates the token and stores the rotated set-auth-token value', async () => {
  const fresh = 'fresh-local-clawsgo-token-abcdefghijk';
  await withRig({
    importCredential: false,
    clawsgoTokenReader: async () => fresh,
    setup: (s) => { s.validToken = fresh; s.rotateOnCalls = ['getTeams']; },
  }, async ({ manager, credentials, mock }) => {
    const r = await manager.auth({ action: 'import', source: 'clawsgo' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(mock.state.rotatedTo);
    assert.equal((await readStoredCredential(credentials)).token, mock.state.rotatedTo);
    assert.equal(JSON.stringify(r).includes(fresh), false);
  });
});

test('auth: heartbeat rotates a successful token via set-auth-token response header', async () => {
  await withRig({}, async ({ manager, mock, credentials }) => {
    mock.state.rotateOnCalls = ['getTeams'];
    const r = await manager.heartbeat();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.configured, true);
    assert.equal(r.refreshed, true);
    assert.ok(mock.state.rotatedTo);
    assert.equal((await readStoredCredential(credentials)).token, mock.state.rotatedTo);
    assert.equal(count(mock.state, 'getTeams'), 1);
  });
});

test('auth: heartbeat without a stored credential is skipped and makes no API call', async () => {
  await withRig({ importCredential: false }, async ({ manager, mock }) => {
    const r = await manager.heartbeat();
    assert.equal(r.ok, false);
    assert.equal(r.skipped, true);
    assert.equal(r.code, 'not_configured');
    assert.equal(mock.state.calls.length, 0);
  });
});

let passed = 0, failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(error?.stack || error);
  }
}
console.log(`\n${passed} passed, ${failed} failed, ${tests.length} total`);
if (failed > 0) process.exitCode = 1;
