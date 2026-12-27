import { ClawsGoClient } from './clawsgo.js';
import { TerminalDriver } from './terminal.js';
import { normalizeConfig } from './config.js';
import {
  readStoredCredential, rotateCredential, importCredential, clearCredential,
  credentialStatus, readTokenFromFile, readTokenFromClawsgo,
} from './credentials.js';
import {
  probeGate, waitForGateReady, getDoorCode, buildEntryUrl, extractDshTokenUrl,
  abortableSleep,
} from './gate.js';
import { CloudHostError, errorResult, isAbort } from './errors.js';
import { safeTail, redactText } from './redact.js';

function iso(ms) { return new Date(ms).toISOString(); }
function numOrNull(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function strOrNull(v) { return typeof v === 'string' && v ? v : null; }

export class CloudHostManager {
  constructor({
    ctx = null, config = {}, fetchImpl = globalThis.fetch, gateFetchImpl = null,
    WebSocketImpl = globalThis.WebSocket, credentials = null, approval = null,
    now = () => Date.now(), sleep = abortableSleep,
    clawsgoTokenReader = readTokenFromClawsgo,
  }) {
    this.ctx = ctx;
    this.config = normalizeConfig(config);
    this.fetchImpl = fetchImpl;
    this.gateFetchImpl = gateFetchImpl || fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.credentials = credentials;
    this.approval = approval;
    this.now = now;
    this.sleep = sleep;
    this.readLocalClawsgoToken = clawsgoTokenReader;
    this.busy = new Set();
    this.ops = new Map();
    this.seq = 0;
  }

  _getCredentials() {
    return this.credentials || this.ctx?.get?.('credentials');
  }

  _getApproval() {
    return this.approval || this.ctx?.get?.('approval');
  }

  async _client(exec) {
    const credentials = this._getCredentials();
    if (!credentials) {
      throw new CloudHostError('credentials_unavailable', 'DSH credentials 服务不可用，无法读取 ClawsGO 凭据', { stage: 'credentials' });
    }
    const cred = await readStoredCredential(credentials);
    if (!cred) {
      throw new CloudHostError('not_configured', '尚未导入 ClawsGO 凭据；请先调用 cloud_host_auth 做一次性本机导入', { stage: 'credentials' });
    }
    return new ClawsGoClient({
      apiBase: this.config.apiBase,
      token: cred.token,
      teamId: this.config.teamId || '',
      fetchImpl: this.fetchImpl,
      timeoutMs: this.config.requestTimeoutMs,
      onTokenRotated: async (token) => { await rotateCredential(credentials, token); },
      onUnauthorized: async ({ usedToken }) => {
        let local;
        try { local = await this.readLocalClawsgoToken(this.config.clawsgoTokenHelper); }
        catch { return null; }
        if (typeof local !== 'string' || !local || local === usedToken) return null;
        try { await rotateCredential(credentials, local); }
        catch { /* still retry in memory; next call can re-read local storage */ }
        return local;
      },
    });
  }

  async _validateImportedToken(token, exec) {
    let current = token;
    const client = new ClawsGoClient({
      apiBase: this.config.apiBase,
      token,
      teamId: this.config.teamId || '',
      fetchImpl: this.fetchImpl,
      timeoutMs: this.config.requestTimeoutMs,
      onTokenRotated: async (rotated) => { current = rotated; },
    });
    try {
      await client.getTeams({
        timeoutMs: this.config.requestTimeoutMs,
        signal: exec?.signal,
        stage: 'token_import_validate',
      });
    } catch (error) {
      if (error instanceof CloudHostError && error.code === 'auth_expired') {
        throw new CloudHostError(
          'token_expired',
          '读到的 ClawsGO token 已被服务端拒绝（UNAUTHORIZED，可能已过期）；请在 ClawsGO 桌面端重新登录后再导入，或等待自动同步',
          { stage: 'token_import_validate', retryable: true, upstreamCode: error.upstreamCode, httpStatus: error.httpStatus },
        );
      }
      throw error;
    }
    return current;
  }

  /**
   * Lightweight read-only getTeams call. It both verifies the token and lets
   * ClawsGO's `set-auth-token` response header slide/rotate it. On 401 the
   * normal client path also auto-syncs a newer token from ClawsGO desktop's
   * local storage exactly once.
   */
  async heartbeat(exec = {}) {
    const checkedAt = iso(this.now());
    try {
      const credentials = this._getCredentials();
      if (!credentials) {
        const r = { ok: false, configured: false, skipped: true, code: 'credentials_unavailable', stage: 'heartbeat', checkedAt };
        this.lastHeartbeat = r;
        return r;
      }
      const before = await readStoredCredential(credentials);
      if (!before) {
        const r = { ok: false, configured: false, skipped: true, code: 'not_configured', stage: 'heartbeat', checkedAt };
        this.lastHeartbeat = r;
        return r;
      }
      const client = await this._client(exec);
      await client.getTeams({
        timeoutMs: Math.min(this.config.requestTimeoutMs, this.config.heartbeatTimeoutMs),
        signal: exec?.signal,
        stage: 'token_heartbeat',
      });
      const after = await readStoredCredential(credentials);
      const r = {
        ok: true, configured: true, refreshed: before.token !== after?.token,
        checkedAt,
      };
      this.lastHeartbeat = r;
      return r;
    } catch (error) {
      const r = { ...errorResult(error, 'heartbeat'), checkedAt };
      this.lastHeartbeat = r;
      return r;
    }
  }

  _terminal(client) {
    return new TerminalDriver({
      client,
      apiBase: this.config.apiBase,
      WebSocketImpl: this.WebSocketImpl,
      openDelayMs: this.config.terminalOpenDelayMs,
      echoDelayMs: this.config.terminalEchoDelayMs,
      maxOutputBytes: this.config.maxOutputBytes,
    });
  }

  async _selectTeam(client, signal) {
    if (this.config.teamId) {
      client.teamId = this.config.teamId;
      return this.config.teamId;
    }
    const teams = await client.getTeams({ signal, stage: 'get_teams' });
    if (!Array.isArray(teams) || teams.length === 0) {
      throw new CloudHostError('no_team', 'ClawsGO 未返回任何团队；请先用已登录的 ClawsGO 确认账号或配置 teamId', { stage: 'select_team' });
    }
    if (teams.length > 1) {
      throw new CloudHostError('team_ambiguous', '有多个团队；请在插件配置里指定 teamId，插件不会替你猜', {
        stage: 'select_team', retryable: false,
        details: { candidates: teams.map((t) => ({ id: strOrNull(t?.id), name: strOrNull(t?.name || t?.title) })) },
      });
    }
    const id = teams[0]?.id;
    if (typeof id !== 'string' || !id) throw new CloudHostError('protocol_error', 'getTeams 返回的团队缺少 id', { stage: 'select_team' });
    client.teamId = id;
    return id;
  }

  _hostCandidates(hosts) {
    return hosts.filter((h) => h && typeof h === 'object').map((h) => ({
      id: strOrNull(h.id), title: strOrNull(h.title), kind: strOrNull(h.kind), online: h.online === true,
    }));
  }

  async _selectHost(args, client, teamId, signal) {
    const hosts = await client.getHosts(teamId, { signal, stage: 'get_hosts' });
    if (!Array.isArray(hosts)) throw new CloudHostError('protocol_error', 'getHosts 返回的不是列表', { stage: 'select_host' });
    const wantedRaw = typeof args?.host === 'string' ? args.host.trim() : '';
    let wanted = wantedRaw;
    if (wanted && this.config.hostAlias && wanted === this.config.hostAlias && this.config.hostId) wanted = this.config.hostId;
    let chosen = null;
    if (wanted) {
      const matches = hosts.filter((h) => h && (h.id === wanted || h.title === wanted));
      if (matches.length === 0) {
        throw new CloudHostError('host_not_found', `找不到云主机：${redactText(wantedRaw)}`, {
          stage: 'select_host', details: { candidates: this._hostCandidates(hosts) },
        });
      }
      if (matches.length > 1) {
        throw new CloudHostError('host_ambiguous', `主机标识 ${redactText(wantedRaw)} 匹配到多台主机，请用 hostId 指定`, {
          stage: 'select_host', details: { candidates: this._hostCandidates(matches) },
        });
      }
      chosen = matches[0];
    } else if (this.config.hostId) {
      chosen = hosts.find((h) => h && h.id === this.config.hostId) || null;
      if (!chosen) {
        throw new CloudHostError('host_not_found', `配置的云主机 ${this.config.hostId} 不在 getHosts 返回列表中（不会退回 local host）`, {
          stage: 'select_host', details: { candidates: this._hostCandidates(hosts) },
        });
      }
    } else {
      const clouds = hosts.filter((h) => h && h.kind === 'cloud');
      if (clouds.length === 0) {
        throw new CloudHostError('no_cloud_host', '没有找到 kind=cloud 的云主机（不会用 local host 代替）', {
          stage: 'select_host', details: { candidates: this._hostCandidates(hosts) },
        });
      }
      if (clouds.length > 1) {
        throw new CloudHostError('host_ambiguous', '发现多台云主机；请配置 hostId 或在调用中指定 host，插件不会替你猜', {
          stage: 'select_host', details: { candidates: this._hostCandidates(clouds) },
        });
      }
      chosen = clouds[0];
    }
    if (chosen.kind !== 'cloud') {
      throw new CloudHostError('host_not_cloud', '目标不是云主机（kind 不是 cloud）；拒绝对本地主机执行云主机操作', { stage: 'select_host' });
    }
    if (typeof chosen.id !== 'string' || !chosen.id) {
      throw new CloudHostError('protocol_error', 'getHosts 的云主机记录缺少 id', { stage: 'select_host' });
    }
    return chosen;
  }

  async _resolve(args, client, exec) {
    const teamId = await this._selectTeam(client, exec?.signal);
    const host = await this._selectHost(args, client, teamId, exec?.signal);
    return { teamId, host };
  }

  _summary(host) {
    const title = strOrNull(host.title);
    const configuredAlias = this.config.hostAlias && host.id === this.config.hostId ? this.config.hostAlias : '';
    return {
      alias: configuredAlias || title || host.id,
      hostId: host.id,
      instanceId: strOrNull(host.instanceId),
      kind: 'cloud',
      online: host.online === true,
      ...(title ? { title } : {}),
    };
  }

  _instanceId(host) {
    const id = strOrNull(host.instanceId);
    if (!id) throw new CloudHostError('protocol_error', '云主机记录缺少 instanceId，无法拼公网入口', { stage: 'instance_id' });
    return id;
  }

  _opView(op) {
    if (!op) return null;
    return {
      id: op.id, type: op.type, state: op.state,
      startedAt: op.startedAt, updatedAt: op.updatedAt, lastStage: op.lastStage,
      ...(op.errorCode ? { errorCode: op.errorCode } : {}),
    };
  }

  _beginOp(hostId, type) {
    if (this.busy.has(hostId)) {
      const cur = this.ops.get(hostId);
      throw new CloudHostError('operation_in_progress', `该云主机已有操作在运行：${cur?.type || 'unknown'}（${cur?.id || '?'}）`, {
        stage: 'lock', retryable: true, details: { op: this._opView(cur) },
      });
    }
    const now = this.now();
    this.seq += 1;
    const op = {
      id: `chm-${now.toString(36)}-${this.seq}`,
      type,
      state: 'running',
      startedAt: iso(now),
      updatedAt: iso(now),
      lastStage: 'starting',
    };
    this.busy.add(hostId);
    this.ops.set(hostId, op);
    return op;
  }

  _stage(op, stage) {
    op.lastStage = stage;
    op.updatedAt = iso(this.now());
  }

  async _exclusive(hostId, type, fn) {
    const op = this._beginOp(hostId, type);
    try {
      const out = await fn(op);
      op.state = 'succeeded';
      op.updatedAt = iso(this.now());
      return out;
    } catch (error) {
      op.state = error?.effect === 'maybe' ? 'uncertain' : 'failed';
      op.errorCode = error?.code || 'internal_error';
      op.updatedAt = iso(this.now());
      throw error;
    } finally {
      this.busy.delete(hostId);
    }
  }

  async _requireApproval(exec, toolName, reason) {
    const service = this._getApproval();
    const agent = exec?.agent;
    if (!service || typeof service.request !== 'function' || !agent) {
      throw new CloudHostError('approval_unavailable', 'DSH 审批服务或发起 Agent 不可用，已拒绝这次高风险操作', { stage: 'approval' });
    }
    let outcome;
    try {
      outcome = await service.request({
        agent,
        toolName,
        ...(exec?.callId !== undefined ? { callId: exec.callId } : {}),
        reason,
        ...(exec?.signal ? { signal: exec.signal } : {}),
      });
    } catch (error) {
      throw new CloudHostError('approval_unavailable', `审批服务不可用，已拒绝：${error?.message || error}`, { stage: 'approval' });
    }
    if (outcome !== 'allowed-once') {
      const code = outcome === 'rejected' ? 'approval_denied' : outcome === 'cancelled' ? 'approval_cancelled' : 'approval_unavailable';
      const msg = code === 'approval_denied' ? '用户拒绝了这次操作' : code === 'approval_cancelled' ? '审批被取消' : '审批不可用，已拒绝';
      throw new CloudHostError(code, msg, { stage: 'approval' });
    }
  }

  async _readCloudAuth(terminal, hostId, instanceId, exec, stagePrefix = 'read') {
    const common = { timeoutMs: this.config.requestTimeoutMs, signal: exec?.signal };
    const sec = await terminal.run(hostId, 'cat /tmp/token_agent.secret', {
      ...common, stage: `${stagePrefix}_token_agent_secret`, redactOutput: false,
    });
    if (sec.exitCode !== 0 || sec.truncated) {
      throw new CloudHostError('door_secret_unavailable', `读取 /tmp/token_agent.secret 失败（exit=${sec.exitCode}）`, {
        stage: 'read_token_agent_secret', retryable: true,
      });
    }
    const secret = sec.output.trim();
    if (!/^[0-9a-fA-F]{48}$/.test(secret)) {
      throw new CloudHostError('door_secret_invalid', '/tmp/token_agent.secret 格式不对（应为 48 位 hex）', {
        stage: 'read_token_agent_secret',
      });
    }
    const tok = await terminal.run(hostId, 'cat /tmp/dsh_token.txt', {
      ...common, stage: `${stagePrefix}_dsh_token`, redactOutput: false,
    });
    if (tok.exitCode !== 0 || tok.truncated) {
      throw new CloudHostError('dsh_token_unavailable', `读取 /tmp/dsh_token.txt 失败（exit=${tok.exitCode}）`, {
        stage: 'read_dsh_token', retryable: true,
      });
    }
    const parsed = extractDshTokenUrl(tok.output, this.config, instanceId);
    if (!parsed) {
      throw new CloudHostError('dsh_token_invalid', '/tmp/dsh_token.txt 里没有当前实例的完整 dsh token URL', {
        stage: 'read_dsh_token',
      });
    }
    return { secret, dshTokenUrl: parsed.url };
  }

  async _openHostView(client, host, exec, op) {
    this._stage(op, 'waking');
    try {
      await client.openHostView(host.id, {
        timeoutMs: this.config.requestTimeoutMs, signal: exec?.signal, stage: 'open_host_view',
      });
    } catch (error) {
      if (error instanceof CloudHostError && error.code === 'host_unreachable') {
        throw new CloudHostError('host_unreachable', '云主机当前不可达；如确认需要重建，请单独调用 cloud_host_rebuild', {
          stage: 'wake', retryable: true, upstreamCode: error.upstreamCode, httpStatus: error.httpStatus,
        });
      }
      throw error;
    }
  }

  async _doorCore(client, host, exec, op, stagePrefix = 'connect') {
    const instanceId = this._instanceId(host);
    this._stage(op, 'gate_probe');
    const gate = await probeGate(this.config, instanceId, {
      fetchImpl: this.gateFetchImpl, signal: exec?.signal, timeoutMs: this.config.probeTimeoutMs,
    });
    if (gate.state !== 'ready') {
      throw new CloudHostError('dsh_not_ready', '公网 3300 门禁尚未就绪；请先 cloud_host_up，不要使用旧入口', {
        stage: 'gate_probe', retryable: true, effect: 'none', details: { gate: gate.state, httpStatus: gate.httpStatus },
      });
    }
    const terminal = this._terminal(client);
    this._stage(op, 'reading_cloud_credentials');
    if (stagePrefix === 'connect') {
      const ping = await terminal.run(host.id, "printf '__CHM_PING__\\n'", {
        timeoutMs: this.config.requestTimeoutMs, signal: exec?.signal, stage: 'terminal_handshake',
      });
      if (ping.exitCode !== 0 || !ping.output.includes('__CHM_PING__')) {
        throw new CloudHostError('terminal_error', '终端通道握手未通过', { stage: 'terminal_handshake', retryable: true });
      }
    }
    const { secret, dshTokenUrl } = await this._readCloudAuth(terminal, host.id, instanceId, exec, stagePrefix);
    this._stage(op, 'door_code');
    const door = await getDoorCode({
      config: this.config, instanceId, secret, fetchImpl: this.gateFetchImpl,
      signal: exec?.signal, timeoutMs: this.config.doorTimeoutMs,
    });
    const entryUrl = buildEntryUrl({ config: this.config, instanceId, dshTokenUrl, code: door.code });
    return { door, entryUrl };
  }

  async status(args = {}, exec = {}) {
    try {
      const client = await this._client(exec);
      const { host } = await this._resolve(args, client, exec);
      const st = await client.getHostStatus(host.id, {
        timeoutMs: this.config.requestTimeoutMs, signal: exec?.signal, stage: 'get_host_status',
      });
      const summary = {
        ok: true,
        host: this._summary(host),
        engine: {
          state: strOrNull(st.engine?.state),
          lastActiveAt: st.engine?.lastActiveAt ?? null,
          freezeAfterSeconds: numOrNull(st.engine?.freezeAfterSeconds),
        },
        resources: {
          cpus: st.status?.cpus ?? null,
          memTotal: st.status?.memTotal ?? null,
          diskTotal: st.status?.diskTotal ?? null,
          startedAt: st.status?.startedAt ?? null,
        },
        running: Array.isArray(st.running) ? st.running.length : numOrNull(st.running),
        projectCount: numOrNull(st.projectCount),
        observedAt: iso(this.now()),
      };
      if (args.probe === true) {
        let gate;
        try {
          gate = await probeGate(this.config, this._instanceId(host), {
            fetchImpl: this.gateFetchImpl, signal: exec?.signal, timeoutMs: this.config.probeTimeoutMs,
          });
        } catch (error) {
          if (error?.code === 'cancelled') throw error;
          gate = { state: 'unknown', httpStatus: 0, reason: 'probe_error' };
        }
        summary.dshGate = gate;
      } else {
        summary.dshGate = { state: 'not_checked' };
      }
      const last = this.ops.get(host.id);
      if (last) summary.lastOp = this._opView(last);
      return summary;
    } catch (error) {
      return errorResult(error, 'status');
    }
  }

  async connect(args = {}, exec = {}) {
    try {
      const client = await this._client(exec);
      const { host } = await this._resolve(args, client, exec);
      this._instanceId(host);
      return await this._exclusive(host.id, 'connect', async (op) => {
        await this._openHostView(client, host, exec, op);
        const stagePrefix = 'connect';
        const { entryUrl } = await this._doorCore(client, host, exec, op, stagePrefix);
        return {
          ok: true, connected: true, opId: op.id, host: this._summary(host),
          control: 'ok', entryUrl, issuedAt: iso(this.now()),
        };
      });
    } catch (error) {
      return errorResult(error, 'connect');
    }
  }

  async rebuild(args = {}, exec = {}) {
    try {
      const client = await this._client(exec);
      const { host } = await this._resolve(args, client, exec);
      const summary = this._summary(host);
      await this._requireApproval(exec, 'cloud_host_rebuild',
        `请求重建云主机「${summary.alias}」（hostId=${summary.hostId}, instanceId=${summary.instanceId || '?'}）。`
        + '这会中断云主机上的进程和会话；/home/user 过去实测通常保留，但 API 没有保证数据无损。只执行一次 rebuildHost，请确认。');
      return await this._exclusive(host.id, 'rebuild', async (op) => {
        this._stage(op, 'rebuilding');
        const t0 = Date.now();
        try {
          await client.rebuildHost(host.id, {
            timeoutMs: this.config.rebuildRequestTimeoutMs,
            signal: exec?.signal,
            stage: 'rebuild_host',
            timeoutEffect: 'maybe',
            networkEffect: 'maybe',
          });
        } catch (error) {
          if (error instanceof CloudHostError && (error.effect === 'maybe' || (!error.httpStatus && isAbort(error)))) {
            throw new CloudHostError('rebuild_result_uncertain', `${error.message}；重建结果未知，请先 cloud_host_status 查看，不要自动重试`, {
              stage: 'rebuild_request', retryable: false, effect: 'maybe', cause: error,
            });
          }
          if (error instanceof CloudHostError) throw error;
          throw new CloudHostError('rebuild_result_uncertain', `rebuildHost 请求异常：${error?.message || error}；结果未知，不要自动重试`, {
            stage: 'rebuild_request', retryable: false, effect: 'maybe', cause: error,
          });
        }
        this._stage(op, 'waiting_active');
        const deadline = this.now() + this.config.rebuildActiveTimeoutMs;
        let lastState = null;
        for (;;) {
          if (exec?.signal?.aborted) {
            throw new CloudHostError('cancelled', '等待 engine active 被取消；重建请求已发出', {
              stage: 'wait_active', effect: 'confirmed',
            });
          }
          try {
            const st = await client.getHostStatus(host.id, {
              timeoutMs: this.config.requestTimeoutMs, signal: exec?.signal, stage: 'wait_active',
            });
            lastState = strOrNull(st.engine?.state);
          } catch (error) {
            if (error instanceof CloudHostError
              && ['cancelled', 'auth_expired', 'team_mismatch', 'protocol_error'].includes(error.code)) throw error;
            // A transient read failure during polling: try again until deadline.
          }
          if (lastState === 'active') {
            return {
              ok: true, opId: op.id, rebuilt: true, engineState: 'active',
              waitedMs: Date.now() - t0, next: 'cloud_host_up',
            };
          }
          if (this.now() >= deadline) break;
          await this.sleep(this.config.pollIntervalMs, exec?.signal);
        }
        throw new CloudHostError('rebuild_not_active',
          `rebuildHost 已返回，但等待 ${this.config.rebuildActiveTimeoutMs}ms 后 engine.state 仍为 ${JSON.stringify(lastState)}`,
          { stage: 'wait_active', retryable: true, effect: 'confirmed', details: { lastState } });
      });
    } catch (error) {
      return errorResult(error, 'rebuild');
    }
  }

  async up(args = {}, exec = {}) {
    try {
      const client = await this._client(exec);
      const { host } = await this._resolve(args, client, exec);
      const summary = this._summary(host);
      await this._requireApproval(exec, 'cloud_host_up',
        `请求在云主机「${summary.alias}」（hostId=${summary.hostId}）运行 bash ~/up.sh。`
        + '这会重启 token_agent / gate / supervisor 等，云上 DSH 会短暂断开。只执行一次，请确认。');
      return await this._exclusive(host.id, 'up', async (op) => {
        const instanceId = this._instanceId(host);
        const t0 = Date.now();
        await this._openHostView(client, host, exec, op);
        const terminal = this._terminal(client);
        this._stage(op, 'running_up_sh');
        let result;
        try {
          result = await terminal.run(host.id, 'bash ~/up.sh', {
            timeoutMs: this.config.upScriptTimeoutMs, signal: exec?.signal,
            stage: 'up_script', mutating: true, redactOutput: true,
          });
        } catch (error) {
          if (error instanceof CloudHostError && error.code === 'terminal_timeout') {
            throw new CloudHostError('up_timeout', `${error.message}；up.sh 可能已部分执行，不要自动重发`, {
              stage: 'up_script', retryable: true, effect: 'maybe', cause: error,
            });
          }
          throw error;
        }
        const hasReady = result.output.includes('__UP_READY__');
        const hasNotReady = result.output.includes('__UP_NOT_READY__');
        if (!hasReady || hasNotReady || result.exitCode !== 0) {
          throw new CloudHostError('up_not_ready',
            `up.sh 未就绪（exit=${result.exitCode}, ready=${hasReady}, not_ready=${hasNotReady}）`,
            {
              stage: 'up_script', retryable: true, effect: 'maybe',
              details: {
                exitCode: result.exitCode, ready: hasReady, notReady: hasNotReady,
                tail: safeTail(result.output, 2048).text,
              },
            });
        }
        this._stage(op, 'waiting_gate');
        const gate = await waitForGateReady(this.config, instanceId, {
          fetchImpl: this.gateFetchImpl, signal: exec?.signal, sleep: this.sleep,
          timeoutMs: this.config.probeTimeoutMs,
        });
        if (!gate.ready) {
          throw new CloudHostError('gate_not_ready',
            `up.sh 已输出 __UP_READY__，但公网 3300 门禁在 ${this.config.gateReadyTimeoutMs}ms 内未就绪`,
            {
              stage: 'gate_probe', retryable: true, effect: 'maybe',
              details: { waitedMs: gate.waitedMs, state: gate.state, httpStatus: gate.httpStatus },
            });
        }
        this._stage(op, 'checking_dsh_token');
        const tok = await terminal.run(host.id, 'cat /tmp/dsh_token.txt', {
          timeoutMs: this.config.requestTimeoutMs, signal: exec?.signal,
          stage: 'up_read_dsh_token', redactOutput: false,
        });
        if (tok.exitCode !== 0 || tok.truncated || !extractDshTokenUrl(tok.output, this.config, instanceId)) {
          throw new CloudHostError('dsh_token_unavailable', 'up.sh 已就绪，但 /tmp/dsh_token.txt 里没有完整的新 URL', {
            stage: 'read_dsh_token', retryable: true, effect: 'confirmed',
          });
        }
        return {
          ok: true, opId: op.id, upReady: true, gateReady: true,
          dshTokenPresent: true, waitedMs: Date.now() - t0,
        };
      });
    } catch (error) {
      return errorResult(error, 'up');
    }
  }

  async door(args = {}, exec = {}) {
    try {
      const client = await this._client(exec);
      const { host } = await this._resolve(args, client, exec);
      this._instanceId(host);
      return await this._exclusive(host.id, 'door', async (op) => {
        const { door, entryUrl } = await this._doorCore(client, host, exec, op, 'door');
        return {
          ok: true, opId: op.id, host: this._summary(host),
          code: door.code, counter: door.counter, entryUrl, issuedAt: iso(this.now()),
        };
      });
    } catch (error) {
      return errorResult(error, 'door');
    }
  }

  async auth(args = {}, exec = {}) {
    try {
      const credentials = this._getCredentials();
      if (!credentials) throw new CloudHostError('credentials_unavailable', 'DSH credentials 服务不可用', { stage: 'credentials' });
      const action = typeof args.action === 'string' ? args.action : 'status';
      if (action === 'heartbeat' || action === 'refresh') return await this.heartbeat(exec);
      if (action === 'status') {
        const st = await credentialStatus(credentials);
        if (st.configured && this.lastHeartbeat) st.lastHeartbeat = this.lastHeartbeat;
        return st;
      }
      if (action === 'import') {
        const source = typeof args.source === 'string'
          ? args.source
          : (typeof args.path === 'string' && args.path ? 'file' : 'clawsgo');
        let token;
        if (source === 'file') token = await readTokenFromFile(args.path);
        else if (source === 'clawsgo') token = await this.readLocalClawsgoToken(this.config.clawsgoTokenHelper);
        else throw new CloudHostError('invalid_arguments', 'source 只能是 clawsgo 或 file', { stage: 'token_import' });
        const validToken = await this._validateImportedToken(token, exec);
        return await importCredential(credentials, validToken, source);
      }
      if (action === 'clear') return await clearCredential(credentials);
      throw new CloudHostError('invalid_arguments', 'action 只能是 status / import / clear', { stage: 'auth' });
    } catch (error) {
      return errorResult(error, 'auth');
    }
  }
}
