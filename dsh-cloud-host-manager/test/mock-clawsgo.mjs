import http from 'node:http';
import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function encodeFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer) ? payloadBuffer : Buffer.from(String(payloadBuffer), 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x80 | opcode, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

/**
 * Local-only fake of the small ClawsGO surface this plugin uses. No outbound
 * network calls; listen(0, '127.0.0.1') chooses an ephemeral port.
 */
export async function startMock(overrides = {}) {
  const defaultHostId = overrides.hostId || 'host-cloud-test';
  const defaultInstanceId = overrides.instanceId || 'instance-test';
  const defaultSecret = overrides.secret || '0123456789abcdef'.repeat(3); // 48 hex
  const defaultTeamId = overrides.teamId || 'team-test';
  const defaultHosts = [
    {
      id: defaultHostId, teamId: defaultTeamId, instanceId: defaultInstanceId,
      kind: 'cloud', title: '测试云主机', online: true,
    },
    { id: 'host-local-test', teamId: defaultTeamId, kind: 'local', title: '本机', online: true },
  ];
  const state = {
    teams: [{ id: defaultTeamId, name: '测试团队' }],
    hosts: defaultHosts,
    engineState: 'active',
    statusOverrides: null, // optional array; last item repeats
    calls: [],
    tickets: 0,
    terminalCommands: [],
    terminalDelayMs: 0,
    secret: defaultSecret,
    dshToken: 'dsh-token-abcdefghijklmnopqrstuvwxyz0123456789',
    dshTokenUrl: `https://3300-${defaultInstanceId}.sandbox.dormice.clawsgo.cn/?token=dsh-token-abcdefghijklmnopqrstuvwxyz0123456789`,
    upScenario: 'ready', // ready | not_ready | hang | drop
    upDelayMs: 0,
    gateReadyAfterProbes: 0,
    gateProbeCalls: 0,
    gateAlwaysHttp: null, // e.g. 404 / 502; null means ready after threshold
    doorCalls: 0,
    doorCounter: 0,
    doorForceError: null,
    unauthorized: false,
    validToken: null,
    unreachable: false,
    rotateOnNext: null,
    rotateOnCalls: [], // names
    rotatedTo: null,
    rebuildDelayMs: 0,
    onRpc: null,
    sockets: new Set(),
  };
  Object.assign(state, overrides.state || {});

  function json(res, status, body, extraHeaders = {}) {
    if (res.writableEnded) return;
    res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders });
    res.end(JSON.stringify(body));
  }

  async function handleTerminalCommand(command, socket, nonceBegin, nonceDone) {
    state.terminalCommands.push(command);
    if (state.terminalDelayMs > 0) await sleep(state.terminalDelayMs);
    if (state.unreachable) {
      socket.destroy();
      return;
    }
    let output = 'ok\n';
    let exitCode = 0;
    let drop = false;
    let hang = false;
    if (command === "printf '__CHM_PING__\\n'") {
      output = '__CHM_PING__\n';
    } else if (command === 'cat /tmp/token_agent.secret') {
      output = `${state.secret}\n`;
    } else if (command === 'cat /tmp/dsh_token.txt') {
      output = `${state.dshTokenUrl}\n`;
    } else if (command === 'bash ~/up.sh') {
      if (state.upDelayMs > 0) await sleep(state.upDelayMs);
      if (state.upScenario === 'not_ready') {
        output = 'booting...\n__UP_NOT_READY__\n';
        exitCode = 1;
      } else if (state.upScenario === 'hang') {
        hang = true;
      } else if (state.upScenario === 'drop') {
        drop = true;
      } else {
        output = '\x1b[32mbooting...\x1b[0m\n\x1b[1m__UP_READY__ 2026-12-23T00:00:00Z dsh_token_http=303 door_enter_http=403\x1b[0m\n';
      }
    }
    const sendData = (text) => {
      if (!socket.destroyed) socket.write(encodeFrame(1, JSON.stringify({ t: 'data', d: Buffer.from(text, 'utf8').toString('base64') })));
    };
    if (drop) { socket.destroy(); return; }
    sendData(`\r\n${nonceBegin}\r\n`);
    if (hang) return;
    // Split into two frames so the client's accumulation path is exercised.
    const mid = Math.max(0, Math.floor(output.length / 2));
    sendData(output.slice(0, mid));
    sendData(output.slice(mid));
    sendData(`\r\n${nonceDone}${exitCode}__\r\n`);
  }

  function handleSocketData(socket, chunk) {
    socket._buf = socket._buf && socket._buf.length ? Buffer.concat([socket._buf, chunk]) : Buffer.from(chunk);
    for (;;) {
      const b = socket._buf;
      if (b.length < 2) return;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (!masked) { socket.destroy(); return; }
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      off += 4;
      const payload = Buffer.from(b.subarray(off, off + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      socket._buf = b.subarray(off + len);
      if (opcode === 8) {
        try { socket.write(encodeFrame(8, Buffer.alloc(0))); } catch { /* ignore */ }
        socket.end();
        return;
      }
      if (opcode === 9) { socket.write(encodeFrame(10, payload)); continue; }
      if (opcode !== 1) continue;
      let frame;
      try { frame = JSON.parse(payload.toString('utf8')); } catch { continue; }
      if (frame.t !== 'input' || typeof frame.d !== 'string') continue;
      const text = Buffer.from(frame.d, 'base64').toString('utf8');
      if (text.startsWith('stty ')) continue;
      const m = /^printf '\\n(__CHM_[0-9a-f]+_BEGIN__)\\n'\n/.exec(text);
      if (!m) continue;
      const begin = m[1];
      const after = text.slice(m[0].length);
      const splitAt = after.indexOf("\n__chm_rc=$?\nprintf '\\n");
      if (splitAt < 0) continue;
      const command = after.slice(0, splitAt);
      const tail = after.slice(splitAt);
      const dm = /(__CHM_[0-9a-f]+_DONE__)%s__/.exec(tail);
      if (!dm) continue;
      const done = dm[1];
      void handleTerminalCommand(command, socket, begin, done).catch(() => { if (!socket.destroyed) socket.destroy(); });
    }
  }

  async function onRequest(req, res) {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method !== 'POST' || !u.pathname.startsWith('/api/')) {
        json(res, 404, { error: { code: 'NOT_FOUND', message: 'not found' } });
        return;
      }
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let parsed;
      try { parsed = JSON.parse(raw); } catch { json(res, 400, { error: { code: 'BAD_JSON', message: 'bad json' } }); return; }
      const name = u.pathname.slice('/api/'.length);
      const data = parsed?.data ?? {};
      const call = { name, data, teamId: req.headers['x-team-id'] || null, authorization: req.headers.authorization || null };
      state.calls.push(call);
      if (typeof state.onRpc === 'function') {
        const custom = await state.onRpc(name, data, call, res);
        if (custom !== undefined) { json(res, custom.status || 200, custom.body, custom.headers || {}); return; }
      }
      if (state.unauthorized) {
        json(res, 401, { error: { code: 'UNAUTHORIZED', message: 'simulated unauthorized' } });
        return;
      }
      if (state.validToken && call.authorization !== `Bearer ${state.validToken}`) {
        json(res, 200, { data: null, error: { code: 'UNAUTHORIZED', message: 'Not logged in' } });
        return;
      }
      let body;
      let status = 200;
      switch (name) {
        case 'getTeams':
          body = { data: { teams: state.teams } };
          break;
        case 'getHosts':
          body = { data: { hosts: state.hosts } };
          break;
        case 'getHostStatus': {
          let st;
          if (Array.isArray(state.statusOverrides) && state.statusOverrides.length) {
            st = state.statusOverrides.length > 1 ? state.statusOverrides.shift() : state.statusOverrides[0];
          }
          if (!st) {
            st = {
              status: {
                cpus: 8, memTotal: 16 * 1024 ** 3, diskTotal: 50 * 1024 ** 3,
                startedAt: '2026-12-23T00:00:00.000Z', samples: [{ time: 1 }, { time: 2 }, { time: 3 }],
              },
              engine: { state: state.engineState, lastActiveAt: '2026-12-23T00:00:01.000Z', freezeAfterSeconds: 600 },
              running: [{ id: 'r1' }],
              activity: { current: 'idle' },
              projectCount: 2,
            };
          }
          body = { data: st };
          break;
        }
        case 'rebuildHost':
          if (state.rebuildDelayMs > 0) await sleep(state.rebuildDelayMs);
          if (!state.unreachable) state.engineState = 'active';
          body = { data: { ok: true } };
          break;
        case 'openHostView':
        case 'createTerminalTicket':
          if (state.unreachable) {
            body = { error: { code: 'SANDBOX_UNREACHABLE', message: 'simulated unreachable' } };
          } else if (name === 'openHostView') {
            body = { data: { url: `wss://6080-${state.hosts.find((h) => h.kind === 'cloud')?.instanceId || 'x'}.sandbox.dormice.clawsgo.cn/`, password: 'vnc-password-test' } };
          } else {
            state.tickets += 1;
            body = { data: { ticket: `ticket-${state.tickets}`, direct: false } };
          }
          break;
        default:
          status = 404;
          body = { error: { code: 'NOT_FOUND', message: `unknown rpc ${name}` } };
      }
      const headers = {};
      if (state.rotateOnNext) {
        state.rotatedTo = state.rotateOnNext;
        headers['set-auth-token'] = state.rotateOnNext;
        state.rotateOnNext = null;
      } else if (state.rotateOnCalls.includes(name)) {
        state.rotateOnCalls = state.rotateOnCalls.filter((x) => x !== name);
        state.rotatedTo = `rotated-token-${Date.now()}-abcdefghijklmnop`;
        headers['set-auth-token'] = state.rotatedTo;
      }
      json(res, status, body, headers);
    } catch (error) {
      json(res, 500, { error: { code: 'MOCK_ERROR', message: String(error?.message || error) } });
    }
  }

  const server = http.createServer((req, res) => { void onRequest(req, res); });
  server.on('upgrade', (req, socket) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname !== '/terminal/ws' || !u.searchParams.get('ticket')) { socket.destroy(); return; }
      const key = req.headers['sec-websocket-key'];
      const accept = crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
      state.sockets.add(socket);
      socket.on('data', (chunk) => handleSocketData(socket, chunk));
      socket.on('close', () => state.sockets.delete(socket));
      socket.on('error', () => state.sockets.delete(socket));
    } catch { socket.destroy(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    state,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      for (const s of state.sockets) { try { s.destroy(); } catch { /* ignore */ } }
      state.sockets.clear();
      try { server.closeAllConnections?.(); } catch { /* ignore */ }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
