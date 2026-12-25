import { CloudHostError, isAbort } from './errors.js';
import { cloudUrls } from './config.js';
import { stripAnsi } from './redact.js';

function timeoutSignal(ms, signal) {
  const t = AbortSignal.timeout(Math.max(1, ms));
  return signal ? AbortSignal.any([signal, t]) : t;
}

function urlsFor(config, instanceId) {
  try { return cloudUrls(config, instanceId); }
  catch (error) {
    throw new CloudHostError('protocol_error', `云主机 instanceId 不可用：${error?.message || error}`, { stage: 'instance_id' });
  }
}

export function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CloudHostError('cancelled', '操作已取消', { stage: 'wait' }));
      return;
    }
    const t = setTimeout(() => {
      try { signal?.removeEventListener('abort', onAbort); } catch { /* ignore */ }
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(t);
      reject(new CloudHostError('cancelled', '操作已取消', { stage: 'wait' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Unauthenticated, cookie-less probe of the public 3300 root. Only a
 * `403 + DOOR_DENIED` body means the public gate is up.
 */
export async function probeGate(config, instanceId, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? config.probeTimeoutMs;
  const urls = urlsFor(config, instanceId);
  let res;
  try {
    res = await fetchImpl(`${urls.webBase}/`, {
      method: 'GET',
      redirect: 'manual',
      signal: timeoutSignal(timeoutMs, opts.signal),
      headers: { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' },
    });
  } catch (error) {
    if (opts.signal?.aborted || isAbort(error) && error?.name === 'AbortError') {
      throw new CloudHostError('cancelled', '门禁探针已取消', { stage: 'gate_probe' });
    }
    return { state: 'not_ready', httpStatus: 0, reason: 'network_error' };
  }
  let observed = '';
  try { observed = (await res.text()).slice(0, 4096); } catch { /* status alone may still help */ }
  if (res.status === 403 && observed.includes('DOOR_DENIED')) {
    return { state: 'ready', httpStatus: 403, reason: 'door_denied' };
  }
  if ([404, 502, 503, 504].includes(res.status) || res.status === 0) {
    return { state: 'not_ready', httpStatus: res.status, reason: `http_${res.status}` };
  }
  return { state: 'unknown', httpStatus: res.status, reason: `http_${res.status}` };
}

export async function waitForGateReady(config, instanceId, opts = {}) {
  const sleep = opts.sleep || abortableSleep;
  const started = Date.now();
  const deadline = started + config.gateReadyTimeoutMs;
  let last = null;
  for (;;) {
    last = await probeGate(config, instanceId, {
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    if (last.state === 'ready') return { ready: true, waitedMs: Date.now() - started, ...last };
    if (Date.now() >= deadline) return { ready: false, waitedMs: Date.now() - started, ...last };
    await sleep(config.probeIntervalMs, opts.signal);
  }
}

/** Strip terminal noise, take the last complete https dsh URL with ?token=. */
export function extractDshTokenUrl(raw, config, instanceId) {
  const urls = urlsFor(config, instanceId);
  const text = stripAnsi(raw).trim();
  const matches = [...text.matchAll(/https:\/\/[^\s"'<>]+/g)].map((m) => m[0].replace(/[).,;]+$/, ''));
  let last = null;
  for (const candidate of matches) {
    let u;
    try { u = new URL(candidate); } catch { continue; }
    if (u.protocol !== 'https:') continue;
    if (u.hostname.toLowerCase() !== urls.webHost.toLowerCase()) continue;
    const token = u.searchParams.get('token');
    if (!token || token.length < 10 || !/^[A-Za-z0-9_-]+$/.test(token)) continue;
    last = { url: u, token };
  }
  if (!last) return null;
  const canonical = `https://${urls.webHost}/?token=${encodeURIComponent(last.token)}`;
  return { url: canonical, token: last.token };
}

export async function getDoorCode({ config, instanceId, secret, fetchImpl = globalThis.fetch, signal, timeoutMs = config.doorTimeoutMs }) {
  const urls = urlsFor(config, instanceId);
  const u = new URL('/__token/door/code', `${urls.gateBase}/`);
  u.searchParams.set('client', 'phone');
  let res;
  try {
    res = await fetchImpl(u.toString(), {
      method: 'GET',
      headers: { 'X-Token-Agent-Secret': secret, Accept: 'application/json' },
      signal: timeoutSignal(timeoutMs, signal),
      redirect: 'manual',
    });
  } catch (error) {
    if (optsAbort(signal, error)) throw new CloudHostError('cancelled', '取门禁码已取消', { stage: 'door_code', effect: 'none' });
    throw new CloudHostError('door_unreachable', `取门禁码请求失败：${error?.message || error}`, {
      stage: 'door_code', retryable: true, effect: 'none',
    });
  }
  let text = '';
  try { text = await res.text(); } catch { /* handled below */ }
  let body = null;
  try { body = JSON.parse(text); } catch { /* non-JSON */ }
  if (!res.ok || !body) {
    throw new CloudHostError('door_failed', `取门禁码失败（HTTP ${res.status}${body?.error ? `，${body.error}` : ''}）`, {
      stage: 'door_code', httpStatus: res.status, retryable: res.status >= 500 || res.status === 429,
      effect: res.status < 500 ? 'none' : 'maybe',
    });
  }
  const data = body && typeof body === 'object' && body.data && typeof body.data === 'object' ? body.data : body;
  if (body.ok === false || data?.ok === false || data?.code === undefined || data?.code === null) {
    throw new CloudHostError('door_failed', `门禁取码未返回有效 code${data?.error ? `（${data.error}）` : ''}`, {
      stage: 'door_code', httpStatus: res.status, retryable: true,
    });
  }
  return {
    code: String(data.code),
    counter: data.counter ?? null,
    ...(data.window !== undefined ? { window: data.window } : {}),
  };
}

function optsAbort(signal, error) {
  return signal?.aborted === true || error?.name === 'AbortError';
}

export function buildEntryUrl({ config, instanceId, dshTokenUrl, code }) {
  const urls = urlsFor(config, instanceId);
  let u;
  try { u = new URL(dshTokenUrl); }
  catch {
    throw new CloudHostError('protocol_error', 'dsh_token.txt 里的 URL 无效', { stage: 'entry_url' });
  }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== urls.webHost.toLowerCase()) {
    throw new CloudHostError('protocol_error', 'dsh_token.txt 的 host 不属于当前云主机实例', { stage: 'entry_url' });
  }
  const token = u.searchParams.get('token');
  if (!token || token.length < 10 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new CloudHostError('protocol_error', 'dsh_token.txt 缺少完整 token', { stage: 'entry_url' });
  }
  const canonical = `https://${urls.webHost}/?token=${encodeURIComponent(token)}`;
  const next = new URL(canonical);
  const entry = new URL('/__door/enter', `${urls.webBase}/`);
  entry.searchParams.set('client', 'phone');
  entry.searchParams.set('code', String(code));
  entry.searchParams.set('next', `${next.pathname}${next.search}`);
  return entry.toString();
}
