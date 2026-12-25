import { redactText, redactValue } from './redact.js';

export class CloudHostError extends Error {
  constructor(code, message, opts = {}) {
    super(message);
    this.name = 'CloudHostError';
    this.code = code;
    this.stage = opts.stage ?? 'unknown';
    this.retryable = opts.retryable === true;
    this.effect = opts.effect ?? 'none'; // none | maybe | confirmed
    if (opts.upstreamCode !== undefined) this.upstreamCode = opts.upstreamCode;
    if (opts.httpStatus !== undefined) this.httpStatus = opts.httpStatus;
    if (opts.details !== undefined) this.details = opts.details;
    if (opts.cause !== undefined) this.cause = opts.cause;
  }
}

export function isAbort(error) {
  return error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || error?.code === 'request_aborted';
}

export function errorResult(error, fallbackStage = 'unknown') {
  if (error instanceof CloudHostError) {
    const out = {
      ok: false,
      code: error.code,
      stage: error.stage || fallbackStage,
      retryable: !!error.retryable,
      effect: error.effect || 'none',
      message: redactText(error.message),
    };
    if (error.upstreamCode !== undefined) out.upstreamCode = error.upstreamCode;
    if (error.httpStatus !== undefined) out.httpStatus = error.httpStatus;
    if (error.details !== undefined) out.details = redactValue(error.details);
    return out;
  }
  if (isAbort(error)) {
    return {
      ok: false,
      code: 'cancelled',
      stage: fallbackStage,
      retryable: false,
      effect: 'none',
      message: '操作已取消',
    };
  }
  return {
    ok: false,
    code: 'internal_error',
    stage: fallbackStage,
    retryable: false,
    effect: 'none',
    message: redactText(error?.message || String(error)),
  };
}

export function asCloudHostError(error, fallback = {}) {
  if (error instanceof CloudHostError) return error;
  if (isAbort(error)) {
    return new CloudHostError('cancelled', '操作已取消', { stage: fallback.stage, effect: fallback.effect });
  }
  return new CloudHostError(fallback.code || 'internal_error', error?.message || String(error), {
    stage: fallback.stage || 'unknown',
    retryable: fallback.retryable,
    effect: fallback.effect,
    cause: error,
  });
}
