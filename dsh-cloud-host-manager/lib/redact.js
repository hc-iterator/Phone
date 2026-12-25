/**
 * Credential sanitising for anything that may leave the plugin (logs, error
 * text, truncated command output). Nothing here is a security boundary.
 */
export function redactText(input, secrets = []) {
  let s = String(input ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      s = s.split(secret).join('[REDACTED]');
    }
  }
  s = s.replace(/(Authorization\s*:\s*Bearer\s+)[^\s"']+/gi, '$1[REDACTED]');
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  s = s.replace(/([?&](?:token|code|password|secret)=)[^&#\s"'<>]+/gi, '$1[REDACTED]');
  s = s.replace(/(["']?(?:token|password|secret)["']?\s*:\s*["'])[^"']+(["'])/gi, '$1[REDACTED]$2');
  // 48-hex token_agent secrets (and anything longer).
  s = s.replace(/\b[a-fA-F0-9]{48,}\b/g, '[REDACTED_HEX]');
  return s;
}

export function redactValue(value, secrets = [], depth = 0) {
  if (depth > 8) return '[DEPTH]';
  if (typeof value === 'string') return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, secrets, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(token|authorization|secret|password|cookie)$/i.test(k)) out[k] = '[REDACTED]';
      else out[k] = redactValue(v, secrets, depth + 1);
    }
    return out;
  }
  return value;
}

/** UTF-8-safe tail; returns redacted text and an explicit truncation flag. */
export function safeTail(input, maxBytes = 32768, secrets = []) {
  const clean = redactText(input, secrets);
  const buf = Buffer.from(clean, 'utf8');
  if (buf.length <= maxBytes) return { text: clean, truncated: false };
  return { text: buf.subarray(buf.length - maxBytes).toString('utf8'), truncated: true };
}

export function stripAnsi(input) {
  return String(input ?? '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '');
}
