import { CloudHostError, isAbort } from './errors.js';

function mapUpstreamCode(upstream, httpStatus) {
  if (upstream === 'UNAUTHORIZED') return 'auth_expired';
  if (upstream === 'TEAM_MISMATCH') return 'team_mismatch';
  if (upstream === 'SANDBOX_UNREACHABLE') return 'host_unreachable';
  if (upstream === 'FORBIDDEN') return 'forbidden';
  if (httpStatus === 401) return 'auth_expired';
  if (httpStatus === 403) return 'forbidden';
  return 'api_error';
}

function asList(data, keys) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const key of keys) if (Array.isArray(data[key])) return data[key];
  }
  return [];
}

export class ClawsGoClient {
  constructor({
    apiBase, token, teamId = '', fetchImpl = globalThis.fetch, timeoutMs = 30000,
    onTokenRotated = null, onUnauthorized = null,
  }) {
    if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl missing');
    this.apiBase = String(apiBase).replace(/\/+$/, '');
    this.token = token;
    this.teamId = teamId || '';
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.onTokenRotated = onTokenRotated;
    this.onUnauthorized = onUnauthorized;
  }

  async rpc(name, data = {}, opts = {}) {
    const stage = opts.stage || name;
    const sentToken = this.token;
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    let url;
    try {
      url = new URL(`/api/${name}`, this.apiBase).toString();
    } catch (error) {
      throw new CloudHostError('invalid_config', `apiBase 无效：${error?.message || error}`, { stage });
    }
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.token}`,
    };
    if (this.teamId) headers['x-team-id'] = this.teamId;
    const timeoutSignal = AbortSignal.timeout(Math.max(1, timeoutMs));
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
    let res;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ data }),
        signal,
        redirect: 'manual',
      });
    } catch (error) {
      if (isAbort(error)) {
        const callerAborted = opts.signal?.aborted === true;
        throw new CloudHostError(callerAborted ? 'cancelled' : 'api_timeout', `ClawsGO ${name} 请求${callerAborted ? '被取消' : '超时'}`, {
          stage,
          retryable: true,
          effect: opts.timeoutEffect || 'none',
          cause: error,
        });
      }
      throw new CloudHostError('api_unreachable', `ClawsGO ${name} 请求失败：${error?.message || error}`, {
        stage,
        retryable: true,
        effect: opts.networkEffect || 'none',
        cause: error,
      });
    }

    // Sliding token rotation: persist before returning to the caller.
    let rotated = null;
    try { rotated = res.headers?.get?.('set-auth-token') || null; } catch { /* ignore */ }
    if (rotated && rotated !== this.token) {
      this.token = rotated;
      if (typeof this.onTokenRotated === 'function') {
        try { await this.onTokenRotated(rotated); }
        catch (error) {
          // The current RPC already succeeded. Keep the new in-memory token,
          // but remember that persistence failed so the caller can warn.
          this.rotationPersistError = error;
        }
      }
    }

    let text;
    try { text = await res.text(); }
    catch (error) {
      if (isAbort(error)) {
        throw new CloudHostError('api_timeout', `读取 ClawsGO ${name} 响应超时`, {
          stage, retryable: true, effect: opts.timeoutEffect || 'none', cause: error,
        });
      }
      throw new CloudHostError('api_unreachable', `读取 ClawsGO ${name} 响应失败：${error?.message || error}`, {
        stage, retryable: true, effect: opts.networkEffect || 'none', cause: error,
      });
    }
    let body;
    try { body = JSON.parse(text); }
    catch {
      throw new CloudHostError('protocol_error', `ClawsGO ${name} 返回的不是 JSON`, {
        stage, httpStatus: res.status, retryable: false,
      });
    }
    if (!res.ok || body?.error) {
      const upstream = body?.error?.code || `HTTP_${res.status}`;
      const code = mapUpstreamCode(upstream, res.status);
      if (code === 'auth_expired' && opts.authRetried !== true) {
        let retryToken = this.token !== sentToken ? this.token : null;
        if (!retryToken && typeof this.onUnauthorized === 'function') {
          try {
            retryToken = await this.onUnauthorized({ usedToken: sentToken, upstreamCode: upstream, stage });
          } catch { retryToken = null; }
        }
        if (typeof retryToken === 'string' && retryToken && retryToken !== sentToken) {
          this.token = retryToken;
          return await this.rpc(name, data, { ...opts, authRetried: true });
        }
      }
      const msg = body?.error?.message || `HTTP ${res.status}`;
      const text = code === 'auth_expired'
        ? `ClawsGO 登录失效，请重新登录并导入凭据（${upstream}）`
        : `ClawsGO ${name} 失败：${upstream}${msg ? `（${msg}）` : ''}`;
      const error = new CloudHostError(code, text, {
        stage,
        retryable: code === 'host_unreachable' || code === 'auth_expired' || res.status >= 500,
        upstreamCode: upstream,
        httpStatus: res.status,
      });
      if (body?.error?.teamId !== undefined) error.teamId = body.error.teamId;
      throw error;
    }
    if (!body || !Object.prototype.hasOwnProperty.call(body, 'data')) {
      throw new CloudHostError('protocol_error', `ClawsGO ${name} 响应缺少 data`, { stage, httpStatus: res.status });
    }
    return body.data;
  }

  async getTeams(opts = {}) {
    const data = await this.rpc('getTeams', {}, opts);
    return asList(data, ['teams', 'items']);
  }

  async getHosts(teamId, opts = {}) {
    if (!teamId) throw new CloudHostError('invalid_arguments', 'getHosts 缺少 teamId', { stage: 'get_hosts' });
    const data = await this.rpc('getHosts', { teamId }, opts);
    return asList(data, ['hosts', 'items']);
  }

  async getHostStatus(hostId, opts = {}) {
    const data = await this.rpc('getHostStatus', { hostId }, opts);
    if (!data || typeof data !== 'object') {
      throw new CloudHostError('protocol_error', 'getHostStatus 返回形状不对', { stage: 'get_host_status' });
    }
    return data;
  }

  async rebuildHost(hostId, opts = {}) {
    return this.rpc('rebuildHost', { hostId }, opts);
  }

  async openHostView(hostId, opts = {}) {
    return this.rpc('openHostView', { hostId }, opts);
  }

  async createTerminalTicket(hostId, opts = {}) {
    return this.rpc('createTerminalTicket', { hostId, direct: false }, opts);
  }
}
