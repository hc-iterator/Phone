export const DEFAULT_CONFIG = Object.freeze({
  apiBase: 'https://api.clawsgo.cn',
  publicDomainSuffix: 'sandbox.dormice.clawsgo.cn',
  webPort: 3300,
  gatePort: 3400,
  teamId: '',
  hostId: '',
  hostAlias: '',
  clawsgoTokenHelper: '',
  requestTimeoutMs: 30000,
  doorTimeoutMs: 15000,
  probeTimeoutMs: 6000,
  rebuildRequestTimeoutMs: 300000,
  rebuildActiveTimeoutMs: 240000,
  upScriptTimeoutMs: 150000,
  gateReadyTimeoutMs: 90000,
  pollIntervalMs: 2000,
  probeIntervalMs: 1500,
  terminalOpenDelayMs: 250,
  terminalEchoDelayMs: 250,
  maxOutputBytes: 32768,
  autoRefresh: true,
  tokenHeartbeatMs: 600000,
  tokenHeartbeatInitialDelayMs: 3000,
  heartbeatTimeoutMs: 10000,
  enableExec: false,
  enableScreen: false,
});

const NUMERIC_KEYS = [
  'webPort', 'gatePort', 'requestTimeoutMs', 'doorTimeoutMs', 'probeTimeoutMs',
  'rebuildRequestTimeoutMs', 'rebuildActiveTimeoutMs', 'upScriptTimeoutMs',
  'gateReadyTimeoutMs', 'pollIntervalMs', 'probeIntervalMs', 'terminalOpenDelayMs',
  'terminalEchoDelayMs', 'maxOutputBytes', 'tokenHeartbeatMs',
  'tokenHeartbeatInitialDelayMs', 'heartbeatTimeoutMs',
];

function str(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

export function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const out = { ...DEFAULT_CONFIG };
  out.apiBase = str(input.apiBase, DEFAULT_CONFIG.apiBase).replace(/\/+$/, '');
  out.publicDomainSuffix = str(input.publicDomainSuffix, DEFAULT_CONFIG.publicDomainSuffix).replace(/^\.+|\.+$/g, '');
  out.teamId = str(input.teamId, DEFAULT_CONFIG.teamId);
  out.hostId = str(input.hostId, DEFAULT_CONFIG.hostId);
  out.hostAlias = str(input.hostAlias, DEFAULT_CONFIG.hostAlias);
  out.clawsgoTokenHelper = str(input.clawsgoTokenHelper, DEFAULT_CONFIG.clawsgoTokenHelper);
  for (const k of NUMERIC_KEYS) {
    const n = Number(input[k]);
    if (Number.isFinite(n) && n >= 0) out[k] = n;
  }
  for (const k of ['enableExec', 'enableScreen']) out[k] = input[k] === true;
  out.autoRefresh = input.autoRefresh !== false;
  if (!/^https?:\/\//i.test(out.apiBase)) throw new TypeError('apiBase must be http(s) URL');
  if (!out.publicDomainSuffix) throw new TypeError('publicDomainSuffix must not be empty');
  if (!Number.isInteger(out.webPort) || out.webPort <= 0 || out.webPort > 65535) throw new TypeError('webPort must be 1..65535');
  if (!Number.isInteger(out.gatePort) || out.gatePort <= 0 || out.gatePort > 65535) throw new TypeError('gatePort must be 1..65535');
  return out;
}

function safeInstanceId(instanceId) {
  const s = String(instanceId ?? '');
  if (!/^[a-z0-9](?:[a-z0-9-]{0,100})$/i.test(s)) {
    throw new Error(`invalid instanceId: ${JSON.stringify(s)}`);
  }
  return s;
}

export function cloudUrls(config, instanceId) {
  const id = safeInstanceId(instanceId);
  const suffix = config.publicDomainSuffix;
  return {
    hostname: `${id}.${suffix}`,
    webHost: `${config.webPort}-${id}.${suffix}`,
    gateHost: `${config.gatePort}-${id}.${suffix}`,
    webBase: `https://${config.webPort}-${id}.${suffix}`,
    gateBase: `https://${config.gatePort}-${id}.${suffix}`,
  };
}
