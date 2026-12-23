/**
 * dsh-approval-router v0.2 —— 接管官方 approval/request 瀑布
 * Worker 越界必须带 quote:<两位hex>，否则直接拒；approver/manager 可自批。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = '@local/dsh-approval-router';
export const inject = {
  tools: { required: true },
  settings: { required: false },
  subagents: { required: false },
};

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const AUDIT_DIR = path.join(DSH_HOME, 'approval-router');
const AUDIT = path.join(AUDIT_DIR, 'audit.jsonl');
const SETTINGS_DIR = path.join(DSH_HOME, 'session-settings');
const TOKENS = path.join(DSH_HOME, 'user-quote', 'tokens.json');

const DEFAULT_APPROVER = 'session-a58366b8-c5f6-4d39-8cdb-bfda148d5cc2';
const DEFAULT_MANAGER = 'session-b1774d91-62e0-47e0-aa6a-b98c406ad7f1';
const DEFAULT_TIMEOUT = 60_000;

const log = (m) => { try { console.error(`[approval-router] ${m}`); } catch { /* ignore */ } };
function audit(rec) {
  try {
    fs.mkdirSync(AUDIT_DIR, { recursive: true });
    fs.appendFileSync(AUDIT, `${JSON.stringify({ at: new Date().toISOString(), ...rec })}\n`, 'utf8');
  } catch (err) { log(`audit 写失败: ${err && err.message}`); }
}
function identityOf(sessionId) {
  try {
    const raw = fs.readFileSync(path.join(SETTINGS_DIR, `${sessionId}.json`), 'utf8');
    const parsed = JSON.parse(raw);
    return String((parsed && parsed.identity) || 'worker');
  } catch { return 'worker'; }
}
/** 从请求文本里取 quote:<两位hex> */
export function extractQuote(text) {
  const m = String(text || '').match(/quote:\s*([0-9a-fA-F]{2})\b/);
  return m ? m[1].toLowerCase() : '';
}
/** 本地校验编号：tokens.json 里有这条即通过 */
export function verifyQuote(token) {
  try {
    const raw = fs.readFileSync(TOKENS, 'utf8');
    const parsed = JSON.parse(raw);
    const hit = parsed && parsed.tokens ? parsed.tokens[String(token).toLowerCase()] : undefined;
    return hit ? { ok: true, sessionId: hit.sessionId, seq: hit.seq, preview: hit.preview || '' } : { ok: false };
  } catch { return { ok: false }; }
}

/**
 * 2026-12-04 用户实测修正：quote 只用于一类请求 —— 「引用用户原话」性质。
 * 判据（任一成立）：
 *   · 工具名里含 quote（如 user_quote / quote_ask / quote_verify）
 *   · 请求文本里带 quote:<hex> 或"引用/原话"字样
 * 沙箱 / 文件 / 网络 / 进程类越界**不再要求 quote**，直接转 approver。
 */
export function needsQuote(tool = '', text = '') {
  const t = String(tool || '').toLowerCase();
  if (t.includes('quote')) return true;
  const s = String(text || '');
  if (/\bquote:\s*[0-9a-fA-F]{2}\b/.test(s)) return true;
  if (/引用用户原话|用户原话|引用一句/.test(s)) return true;
  return false;
}

/** 待批 / 被拒台账文件（供人查） */
export function pendingFile() {
  return path.join(DSH_HOME, 'approval-router', 'pending.jsonl');
}
export function apply(ctx, config = {}) {
  const approver = String(config.approverSession || DEFAULT_APPROVER);
  const manager = String(config.managerSession || DEFAULT_MANAGER);
  const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : DEFAULT_TIMEOUT;

  if (!(ctx.get && ctx.get('settings'))) log('inject 缺失: settings，已降级（身份只读文件，缺文件按 worker）');

  /** 推一条极短通知给某个会话（同步、尽力而为） */
  function notifySession(sid, text, requester = '') {
    try {
      const agents = ctx.get ? ctx.get('agents') : undefined;
      const agent = agents && typeof agents.get === 'function' ? agents.get(sid) : undefined;
      if (!agent || typeof agent.followup !== 'function') return false;
      agent.followup({
        id: `m_${Date.now().toString(36)}_${sid}`,
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'agent-message', form: 'relay', senderSessionId: requester },
      });
      return true;
    } catch { return false; }
  }

  /**
   * 拒绝必须有人知道（2026-12-04 用户要求）：
   *   ① 写一行到 %DSH_HOME%\approval-router\pending.jsonl（供人查、只追加）；
   *   ② 给 approver 发极短通知；发不出去（不在线）→ 回落给 manager。
   */
  function rejectWithNotice(rec) {
    const entry = { at: new Date().toISOString(), outcome: 'rejected', ...rec };
    try {
      fs.mkdirSync(path.dirname(pendingFile()), { recursive: true });
      fs.appendFileSync(pendingFile(), `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (e) { log('写 pending.jsonl 失败: ' + (e && e.message)); }
    const line = `${rec.requester} 申请 ${rec.tool || rec.target || '(未知工具)'} 被拒：${rec.reason}`.slice(0, 120);
    const okApprover = notifySession(approver, line, rec.requester);
    if (!okApprover) notifySession(manager, line, rec.requester);
    audit({ ...rec, notified: okApprover ? 'approver' : 'manager', ms: 0 });
  }
  const pending = new Map();

  function waitDecision(id, rec, startedAt) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        audit({ ...rec, decidedBy: '', outcome: 'timeout', ms: Date.now() - startedAt });
        resolve('rejected');
      }, timeoutMs);
      if (timer.unref) timer.unref();
      pending.set(id, { resolve, timer, rec, startedAt });
    });
  }

  ctx.effect(() => ctx.on('approval/request', async (request, next) => {
    const started = Date.now();
    const requester = String((request && (request.sessionId || (request.agent && request.agent.id))) || '');
    const tool = String((request && (request.tool || request.toolName)) || '');
    const target = String((request && (request.target || request.path)) || '');
    const identity = identityOf(requester);
    const text = `${(request && request.reason) || ''} ${target} ${JSON.stringify((request && request.args) || {})}`.slice(0, 2000);

    if (identity === 'approver' || identity === 'manager') {
      audit({ id: '', requester, identity, tool, target, quote: '', verifier: '', approver, decidedBy: requester, vetoedBy: '', outcome: 'allowed-once', selfApproval: true, ms: Date.now() - started });
      return 'allowed-once';
    }

    // 只有「引用用户原话」这类才要 quote；沙箱/文件/网络类越界直接转 approver
    const quote = extractQuote(text);
    if (needsQuote(tool, text)) {
      if (!quote) {
        const rec0 = { id: '', requester, identity, tool, target, quote: '', verifier: 'missing', approver, decidedBy: '', vetoedBy: '', outcome: 'rejected', reason: 'no-quote' };
        rejectWithNotice(rec0);
        return 'rejected';
      }
      const v = verifyQuote(quote);
      if (!v.ok) {
        const rec1 = { id: '', requester, identity, tool, target, quote, verifier: 'missing', approver, decidedBy: '', vetoedBy: '', outcome: 'rejected', reason: 'quote-invalid' };
        rejectWithNotice(rec1);
        return 'rejected';
      }
    }

    const id = `ar_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const rec = { id, requester, identity, tool, target, quote, verifier: 'ok', approver, decidedBy: '', vetoedBy: '', outcome: '' };
    audit({ ...rec, outcome: 'forwarded', ms: Date.now() - started });
    try {
      const msg = `【审批 ${id}】\n会话：${requester}（${identity}）\n工具：${tool}\n目标：${target}\n参数摘要：${text.slice(0, 200)}\n编号：quote:${quote}\n限时 ${timeoutMs / 1000}s：审批员 approval_decide({id:"${id}",decision:"allow"|"deny"})；项目管理员可 approval_veto({id:"${id}",reason})`;
      const agents = ctx.get ? ctx.get('agents') : undefined;
      const push = (sid) => {
        const agent = agents && typeof agents.get === 'function' ? agents.get(sid) : undefined;
        if (agent && typeof agent.followup === 'function') {
          agent.followup({ id: `m_${id}_${sid}`, role: 'user', content: [{ type: 'text', text: msg }], source: { kind: 'agent-message', form: 'relay', senderSessionId: requester } });
        }
      };
      // 2026-12-23 用户令：审批通知不逐条转给 PM——只推给审批员；PM 改按需查 approval_list。
      push(approver);
    } catch (err) { log(`转发失败 ${id}: ${err && err.message}`); }

    const decision = await waitDecision(id, rec, started);
    return decision === 'allow' ? 'allowed-once' : 'rejected';
  }, { global: true, prepend: true }), 'dsh-approval-router: waterfall');
  log('已接管 approval/request 瀑布');

  const defPendingList = {
    name: 'approval_pending',
    description: 'List approval requests still waiting for a decision (approver/manager only). Read-only.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }] },
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      const who = identityOf(actor);
      // 配置里的 approver 本身就视为审批员（settings 文件缺失时 identityOf 可能只读到 worker）
      const isConfiguredApprover = actor && actor === approver;
      if (who !== 'approver' && who !== 'manager' && !isConfiguredApprover) return { ok: false, text: '无权限：只有审批员/管理员能看待批列表' };
      const rows = [...pending.entries()].map(([id, p]) => ({
        id, requester: p.rec.requester, tool: p.rec.tool, target: p.rec.target,
        waitedMs: Date.now() - p.startedAt,
      }));
      return {
        ok: true, count: rows.length, pending: rows,
        text: rows.length === 0 ? '（当前没有待批请求）'
          : rows.map((r) => `${r.id}  ${r.requester}  ${r.tool || '(无工具)'}  已等 ${Math.round(r.waitedMs / 1000)}s`).join('\n'),
      };
    },
  };
  const decide = {
    name: 'approval_decide',
    description: 'Approve or deny one pending approval request (approver only).',
    parameters: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, decision: { type: 'string', enum: ['allow', 'deny'] }, reason: { type: 'string' } }, required: ['id', 'decision'] },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: (v && v.text) || JSON.stringify(v) }] },
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      // 配置里的 approver 视为审批员（settings 文件缺失时 identityOf 会退化成 worker）
      if (identityOf(actor) !== 'approver' && actor !== approver) return { ok: false, text: '无权限：只有审批员（identity=approver）能裁决' };
      const p = pending.get(String(args.id || ''));
      if (!p) return { ok: false, text: `没有这个待批请求：${args.id}` };
      pending.delete(String(args.id));
      clearTimeout(p.timer);
      const allow = args.decision === 'allow';
      p.resolve(allow ? 'allow' : 'deny');
      audit({ ...p.rec, decidedBy: actor, outcome: allow ? 'allowed-once' : 'rejected', ms: Date.now() - p.startedAt });
      return { ok: true, text: `已裁决：${allow ? 'allow' : 'deny'}` };
    },
  };

  const veto = {
    name: 'approval_veto',
    description: 'Veto a pending approval request (project manager only); takes effect immediately.',
    parameters: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id'] },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: (v && v.text) || JSON.stringify(v) }] },
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      if (identityOf(actor) !== 'manager') return { ok: false, text: '无权限：只有项目管理员（identity=manager）能否决' };
      const p = pending.get(String(args.id || ''));
      if (!p) return { ok: false, text: `没有这个待批请求：${args.id}` };
      pending.delete(String(args.id));
      clearTimeout(p.timer);
      p.resolve('rejected');
      audit({ ...p.rec, decidedBy: '', vetoedBy: actor, outcome: 'vetoed', reason: args.reason || '', ms: Date.now() - p.startedAt });
      return { ok: true, text: `已否决 ${args.id}` };
    },
  };

  ctx.effect(() => ctx.tools.register(decide), 'dsh-approval-router: approval_decide');
  ctx.effect(() => ctx.tools.register(veto), 'dsh-approval-router: approval_veto');
  ctx.effect(() => ctx.tools.register(defPendingList), 'dsh-approval-router: approval_pending');

  // 2026-12-23 用户令：给 PM/审批员一个按需查询接口（不再逐条推送），懒加载归于 approval_ 组。
  const defList = {
    name: 'approval_list',
    description: '按需查询审批记录：当前待批 + 最近落定的历史（status 可过滤、limit 限制条数）。项目管理员/审批员可用；只读，不逐条推送。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        status: { type: 'string', description: '可选：forwarded / allowed-once / rejected / vetoed / timeout' },
        limit: { type: 'number', description: '最多返回条数（默认 30，最大 200）' },
      },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }] },
    async execute(args, exec) {
      const actor = String((exec && exec.agent && exec.agent.id) || '');
      const who = identityOf(actor);
      const isApprover = actor && (actor === approver || who === 'approver');
      if (who !== 'manager' && !isApprover) return { ok: false, text: '无权限：只有项目管理员/审批员能查审批记录' };
      const limit = Math.max(1, Math.min(200, Math.floor(Number(args?.limit) || 30)));
      const want = String(args?.status || '').toLowerCase().trim();
      const pend = [...pending.entries()].map(([pid, p]) => ({
        id: pid, requester: p.rec.requester, identity: p.rec.identity,
        tool: p.rec.tool, target: p.rec.target, outcome: 'pending', waitedMs: Date.now() - p.startedAt,
      }));
      let recent = [];
      try {
        const rows = fs.readFileSync(AUDIT, 'utf8').split('\n').filter(Boolean)
          .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
        recent = rows.filter((r) => !want || String(r.outcome || '') === want).slice(0, limit);
      } catch { /* 没有历史文件就是空 */ }
      return {
        ok: true, pending: pend, recent,
        text: `待批 ${pend.length} 条；最近落定 ${recent.length} 条（按 ${want || '全部'} 过滤，limit=${limit}）`,
      };
    },
  };
  ctx.effect(() => ctx.tools.register(defList), 'dsh-approval-router: approval_list');
}

export const _test = { extractQuote, verifyQuote, identityOf };





