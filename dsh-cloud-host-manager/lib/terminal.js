import crypto from 'node:crypto';
import { CloudHostError, isAbort } from './errors.js';
import { safeTail, stripAnsi } from './redact.js';

function terminalWsUrl(apiBase, ticket) {
  const u = new URL(apiBase);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/terminal/ws';
  u.search = '';
  u.hash = '';
  u.searchParams.set('ticket', ticket);
  u.searchParams.set('cols', '220');
  u.searchParams.set('rows', '50');
  return u.toString();
}

/**
 * Runs one non-interactive command over a fresh ClawsGO terminal ticket.
 * The command is wrapped with a per-run nonce; we only accept output between
 * the last BEGIN and the matching DONE + numeric exit code.
 */
export class TerminalDriver {
  constructor({
    client,
    apiBase,
    WebSocketImpl = globalThis.WebSocket,
    openDelayMs = 250,
    echoDelayMs = 250,
    maxOutputBytes = 32768,
  }) {
    if (!client) throw new TypeError('terminal driver needs a ClawsGoClient');
    if (typeof WebSocketImpl !== 'function') throw new TypeError('WebSocket implementation missing');
    this.client = client;
    this.apiBase = apiBase;
    this.WebSocketImpl = WebSocketImpl;
    this.openDelayMs = openDelayMs;
    this.echoDelayMs = echoDelayMs;
    this.maxOutputBytes = maxOutputBytes;
  }

  async run(hostId, command, opts = {}) {
    const stage = opts.stage || 'terminal';
    const mutating = opts.mutating === true;
    const timeoutMs = Math.max(1, opts.timeoutMs ?? 30000);
    const signal = opts.signal;
    const maxOutputBytes = opts.maxOutputBytes ?? this.maxOutputBytes;
    if (signal?.aborted) {
      throw new CloudHostError('cancelled', '终端操作已取消', { stage });
    }

    let ticketResp;
    try {
      ticketResp = await this.client.createTerminalTicket(hostId, {
        timeoutMs: Math.min(timeoutMs, 30000),
        signal,
        stage: 'terminal_ticket',
      });
    } catch (error) {
      if (error instanceof CloudHostError) throw error;
      throw new CloudHostError(isAbort(error) ? 'cancelled' : 'ticket_failed', `取终端票失败：${error?.message || error}`, {
        stage: 'terminal_ticket', retryable: true,
      });
    }
    const ticket = ticketResp?.ticket;
    if (typeof ticket !== 'string' || ticket.length < 1) {
      throw new CloudHostError('protocol_error', 'createTerminalTicket 未返回 ticket', {
        stage: 'terminal_ticket',
      });
    }
    // The cloud host uses the server-mediated branch. A direct object is for a
    // local daemon and is never followed from this plugin.
    if (ticketResp && ticketResp.direct && typeof ticketResp.direct === 'object') {
      throw new CloudHostError('protocol_error', 'createTerminalTicket 返回了本地 direct 分支，云主机不应走这条分支', {
        stage: 'terminal_ticket',
      });
    }

    let wsUrl;
    try { wsUrl = terminalWsUrl(this.apiBase, ticket); }
    catch (error) {
      throw new CloudHostError('invalid_config', `无法构造终端 WS 地址：${error?.message || error}`, { stage: 'terminal_ws' });
    }

    const nonce = crypto.randomBytes(8).toString('hex');
    const begin = `__CHM_${nonce}_BEGIN__`;
    const done = `__CHM_${nonce}_DONE__`;
    const wrapped = `printf '\\n${begin}\\n'\n${command}\n__chm_rc=$?\nprintf '\\n${done}%s__\\n' "$__chm_rc"\n`;
    const doneRe = new RegExp(`${done}([0-9]+)__`);

    return await new Promise((resolve, reject) => {
      let settled = false;
      let raw = '';
      let ws;
      let mainTimer;
      const timers = new Set();

      const sanitizedTail = (text) => safeTail(text, maxOutputBytes).text;
      const cleanup = () => {
        if (mainTimer) clearTimeout(mainTimer);
        for (const t of timers) clearTimeout(t);
        timers.clear();
        try { signal?.removeEventListener('abort', onAbort); } catch { /* ignore */ }
        try { ws?.close(); } catch { /* ignore */ }
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const succeed = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const onAbort = () => {
        fail(new CloudHostError('cancelled', '终端操作已取消', {
          stage, retryable: false, effect: mutating ? 'maybe' : 'none',
        }));
      };
      const schedule = (ms, fn) => {
        const t = setTimeout(() => { timers.delete(t); if (!settled) fn(); }, Math.max(0, ms));
        timers.add(t);
      };
      const send = (obj) => {
        if (settled || !ws) return;
        try { ws.send(JSON.stringify(obj)); }
        catch (error) {
          fail(new CloudHostError('terminal_error', `终端 WS 发送失败：${error?.message || error}`, {
            stage, retryable: true, effect: mutating ? 'maybe' : 'none',
          }));
        }
      };
      const sendInput = (text) => send({ t: 'input', d: Buffer.from(text, 'utf8').toString('base64') });

      try {
        ws = new this.WebSocketImpl(wsUrl);
      } catch (error) {
        reject(new CloudHostError('terminal_error', `无法打开终端 WS：${error?.message || error}`, {
          stage: 'terminal_ws', retryable: true,
        }));
        return;
      }

      mainTimer = setTimeout(() => {
        fail(new CloudHostError('terminal_timeout', `终端命令超时（${timeoutMs}ms）`, {
          stage,
          retryable: true,
          effect: mutating ? 'maybe' : 'none',
          details: { tail: sanitizedTail(raw), truncated: true },
        }));
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });

      const addListener = (name, fn) => {
        if (typeof ws.addEventListener === 'function') ws.addEventListener(name, fn);
        else ws[`on${name}`] = fn;
      };

      addListener('open', () => {
        send({ t: 'resize', cols: 220, rows: 50 });
        schedule(this.openDelayMs, () => sendInput('stty -echo 2>/dev/null\n'));
        schedule(this.openDelayMs + this.echoDelayMs, () => sendInput(wrapped));
      });
      addListener('message', (ev) => {
        if (settled) return;
        let chunk = typeof ev?.data === 'string' ? ev.data : '';
        if (!chunk) return;
        if (chunk.startsWith('{')) {
          let frame;
          try { frame = JSON.parse(chunk); } catch { return; }
          if (frame?.t !== 'data' || typeof frame?.d !== 'string') return;
          chunk = Buffer.from(frame.d, 'base64').toString('utf8');
        }
        raw += chunk;
        const m = doneRe.exec(raw);
        if (!m) return;
        const doneIndex = m.index;
        const beginIndex = raw.lastIndexOf(begin, doneIndex);
        if (beginIndex < 0) return;
        let body = raw.slice(beginIndex + begin.length, doneIndex);
        body = stripAnsi(body).replace(/^\n/, '').replace(/\n$/, '');
        const truncated = Buffer.byteLength(body, 'utf8') > maxOutputBytes;
        if (truncated) body = Buffer.from(body, 'utf8').subarray(-maxOutputBytes).toString('utf8');
        if (opts.redactOutput !== false) body = safeTail(body, maxOutputBytes).text;
        succeed({ output: body, exitCode: Number(m[1]), truncated });
      });
      addListener('error', () => {
        fail(new CloudHostError('terminal_error', '终端 WS 出错', {
          stage, retryable: true, effect: mutating ? 'maybe' : 'none',
          details: { tail: sanitizedTail(raw) },
        }));
      });
      addListener('close', () => {
        if (settled) return;
        fail(new CloudHostError('terminal_closed', '终端 WS 在命令完成前关闭', {
          stage, retryable: true, effect: mutating ? 'maybe' : 'none',
          details: { tail: sanitizedTail(raw) },
        }));
      });
    });
  }
}
