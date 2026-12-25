import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { CloudHostError } from './errors.js';

// CredentialKey grammar: two lowercase hyphenated segments.
export const CREDENTIAL_KEY = 'dsh-cloud-host-manager/clawsgo';

function requireCredentials(credentials) {
  if (!credentials || typeof credentials.readRecord !== 'function' || typeof credentials.modifyRecord !== 'function') {
    throw new CloudHostError('credentials_unavailable', 'DSH credentials 服务不可用，无法读取或保存 ClawsGO 凭据', {
      stage: 'credentials',
    });
  }
  return credentials;
}

function payloadOf(record) {
  if (!record || record.kind !== 'grant') return null;
  const p = record.payload;
  if (!p || typeof p !== 'object' || typeof p.token !== 'string' || !p.token.trim()) return null;
  return p;
}

/** Read the current ClawsGO token record. Never cached between calls. */
export async function readStoredCredential(credentials) {
  const c = requireCredentials(credentials);
  let record;
  try {
    record = await c.readRecord(CREDENTIAL_KEY);
  } catch (error) {
    throw new CloudHostError('credentials_read_failed', `读取 DSH 凭据失败：${error?.message || error}`, {
      stage: 'credentials',
    });
  }
  const p = payloadOf(record);
  if (!p) return null;
  return {
    token: p.token,
    source: typeof p.source === 'string' ? p.source : 'unknown',
    importedAt: typeof p.importedAt === 'string' ? p.importedAt : null,
    updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : null,
  };
}

export async function credentialStatus(credentials) {
  try {
    const cur = await readStoredCredential(credentials);
    if (!cur) return { ok: true, configured: false };
    return {
      ok: true,
      configured: true,
      source: cur.source,
      importedAt: cur.importedAt,
      updatedAt: cur.updatedAt,
    };
  } catch (error) {
    return { ok: false, configured: false, code: error.code || 'credentials_unavailable', message: error.message };
  }
}

export function normalizeToken(raw) {
  let s = String(raw ?? '').trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try { s = JSON.parse(s); } catch { /* not JSON */ }
    s = String(s).trim();
  }
  if (s.length < 10 || s.length > 4096 || !/^[A-Za-z0-9._~+/=-]+$/.test(s)) {
    throw new CloudHostError('invalid_token', 'ClawsGO token 格式不对（为空、含空白或不是 token 字符）', {
      stage: 'token_import',
    });
  }
  return s;
}

function nowIso() {
  return new Date().toISOString();
}

/** One-time import. The token is never returned to the caller. */
export async function importCredential(credentials, token, source = 'unknown') {
  const c = requireCredentials(credentials);
  const clean = normalizeToken(token);
  const t = nowIso();
  try {
    await c.modifyRecord(CREDENTIAL_KEY, async (current) => {
      const old = payloadOf(current);
      return {
        kind: 'grant',
        payload: {
          token: clean,
          source,
          importedAt: old?.importedAt || t,
          updatedAt: t,
        },
      };
    });
  } catch (error) {
    throw new CloudHostError('credentials_write_failed', `保存 DSH 凭据失败：${error?.message || error}`, {
      stage: 'token_import',
    });
  }
  return { ok: true, configured: true, source, importedAt: t, updatedAt: t };
}

/** Persist a token rotated by a ClawsGO `set-auth-token` response header. */
export async function rotateCredential(credentials, token) {
  const c = requireCredentials(credentials);
  const clean = normalizeToken(token);
  const t = nowIso();
  await c.modifyRecord(CREDENTIAL_KEY, async (current) => {
    const old = payloadOf(current) || {};
    return {
      kind: 'grant',
      payload: {
        ...old,
        token: clean,
        importedAt: old.importedAt || t,
        updatedAt: t,
      },
    };
  });
}

export async function clearCredential(credentials) {
  const c = requireCredentials(credentials);
  if (typeof c.deleteRecord !== 'function') {
    throw new CloudHostError('credentials_unavailable', 'DSH credentials 服务不支持删除记录', { stage: 'credentials' });
  }
  await c.deleteRecord(CREDENTIAL_KEY);
  return { ok: true, configured: false };
}

export async function readTokenFromFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new CloudHostError('invalid_arguments', 'source=file 时必须提供 path', { stage: 'token_import' });
  }
  let text;
  try {
    const st = await fs.stat(filePath);
    if (st.size > 16384) throw new Error('token file too large');
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    throw new CloudHostError('token_file_unreadable', `读取 token 文件失败：${error?.message || error}`, {
      stage: 'token_import',
    });
  }
  return normalizeToken(text);
}

/**
 * Read the local ClawsGO desktop login token using the existing workspace
 * helper (read-only copy of its localStorage). This is setup-time only; plugin
 * operations always use the DSH credential record, not this helper.
 */
export function clawsgoTokenHelperCandidates(configured = '') {
  const out = [];
  if (configured) out.push(configured);
  const envPath = process.env.DSH_CLOUD_HOST_TOKEN_HELPER;
  if (envPath) out.push(envPath);
  // Workspace copy: <workspace>/_agents/cloud-host-manager/lib -> _agents/token-agent.
  out.push(new URL('../../token-agent/read_clawsgo_token.mjs', import.meta.url).href);
  // Trust-installed copy has no sibling token-agent; use the known local helper
  // on this machine, or an explicitly configured path.
  out.push('C:/Users/Chen/Desktop/Pico/PicoPhone/_agents/token-agent/read_clawsgo_token.mjs');
  return [...new Set(out)];
}

export async function readTokenFromClawsgo(helperPath = '') {
  let lastError = null;
  for (const candidate of clawsgoTokenHelperCandidates(helperPath)) {
    try {
      const href = /^file:/i.test(candidate) || /^https?:/i.test(candidate)
        ? candidate
        : pathToFileURL(candidate).href;
      const mod = await import(href);
      const token = await mod.readClawsgoToken();
      if (!token) {
        lastError = new Error('ClawsGO 本地存储里没有 clawsgo_token');
        continue;
      }
      return normalizeToken(token);
    } catch (error) {
      lastError = error;
    }
  }
  throw new CloudHostError(
    'token_import_failed',
    `无法从本机 ClawsGO 桌面端读取 token：${lastError?.message || lastError || '没有可用的读取 helper'}。可改用 source=file 指定只含 token 的本机文件。`,
    { stage: 'token_import' },
  );
}
