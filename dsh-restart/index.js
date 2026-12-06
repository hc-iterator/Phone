/**
 * dsh-restart v2 —— 两段式重启（重写版，旧实现作废）
 * ===========================================================================
 * 协议（2026-10-31 与用户确定）：
 *
 *   ① dsh_restart({note})        发起表决，可捎一句话
 *        候选 = 除发起者外「正在干活」的会话（本轮在跑 / 有子 Agent 在跑）
 *        给它们投递【Agent 消息】（source.kind='agent-message'，不是用户消息）
 *        阻塞等待，最长 3 分钟：
 *          全员同意 → 返回 { phase:'approved', targets }   （2026-11-21 起**不再生成 token**）
 *          任一拒绝 → 返回 { phase:'denied', reasons }
 *          没齐     → 返回 { phase:'collecting' }，转后台
 *        后台：5 分钟催未决者，10 分钟作废（phase:'expired'）
 *
 *   ② dsh_restart_commit()        （无参数）
 *        只有 phase='approved' 才生效；执行后状态置 committed/tokenUsed，
 *        同一状态不能执行第二次——**一次性由插件自己记住的状态保证，不靠 token**。
 *        旧状态文件里残留的 token 字段一律忽略（不迁移）。
 *        这一步才真正排定重启——① 绝不重启。
 *
 *   表决：allowdshrestarting（同意）/ stopdshfromrestarting（拒绝，必须写理由）
 *   重启完成后：通知所有被通知者 + 发起者（启动时回放 pendingNotify）。
 *
 * 关于「5 分钟 bug」：旧代码把任务排到 now+5min 又立刻 /run，5 分钟后任务自己
 * 再跑一次，把刚起来的 DSH 又杀一遍。本实现按构造消除：任务只排在 2099 年
 * （永不自触发），只 /run 一次，doer 跑完自删。
 */

import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as audit from './lib/audit.js';
// 会话日志是多帧 zstd（追加写入）：同步解码器只认第一帧，所以按 magic 逐帧解。
import { zstdDecompressSync } from 'node:zlib';

export const name = '@local/dsh-restart';
export const inject = ['tools'];

const DIR = path.join(os.tmpdir(), 'dsh_restart');
const STATE = path.join(DIR, 'state.json');
const LOG = path.join(DIR, 'restart.log');
const RESULT = path.join(DIR, 'result.json');
const DOER = path.join(DIR, 'doer.ps1');
const VBS = path.join(DIR, 'silent.vbs');
// 2026-10-31：拉起 DSH 的 stdout/stderr 落盘，便于事后判断"为什么起来了又没了"
const LAUNCH_OUT = path.join(DIR, 'launch.out');
const LAUNCH_ERR = path.join(DIR, 'launch.err');
const TASK = 'dsh_restart_once';

const WAIT_BLOCK_MS = 3 * 60_000;
const NUDGE_MS = 5 * 60_000;
const EXPIRE_MS = 10 * 60_000;

/**
 * 常驻审批岗：任何重启都必须通知这个对话并取得它的同意（用户 2026-10-31 要求）。
 * 本机适配（2026-10-25）：可绑定 —— 优先读 %LOCALAPPDATA%\dsh-restart\approval-session.txt，
 * 其次 DSH_APPROVAL_SESSION，最后才回落到写死的 id。换对话不用改源码。
 */
const APPROVAL_SESSION = (() => {
  try {
    const p = path.join(process.env.LOCALAPPDATA || '', 'dsh-restart', 'approval-session.txt');
    const id = String(fs.readFileSync(p, 'utf8')).trim();
    if (id.startsWith('session-')) return id;
  } catch { /* 没有绑定文件就用下面的 */ }
  return process.env.DSH_APPROVAL_SESSION || 'session-a58366b8-c5f6-4d39-8cdb-bfda148d5cc2';
})();

/*
 * 2026-11-14 改进（采纳「Rain 那台」的交接建议）：
 *   ① 审批岗**可绑定**：优先 %LOCALAPPDATA%\dsh-restart\approval-session.txt，
 *      其次环境变量 DSH_APPROVAL_SESSION，最后才回落到上面写死的 id。
 *   ② 审批岗**必须真实存在**才纳入表决目标——否则那台机器上没有这个会话时，
 *      请求会永远卡在 collecting，只能干等过期（两边都实测卡过）。
 */
function approvalSession() {
  try {
    const p = path.join(process.env.LOCALAPPDATA || '', 'dsh-restart', 'approval-session.txt');
    if (p && fs.existsSync(p)) {
      const s = fs.readFileSync(p, 'utf8').trim();
      if (s) return s.startsWith('session-') ? s : 'session-' + s;
    }
  } catch { /* 读不到就回落 */ }
  const env = (process.env.DSH_APPROVAL_SESSION || '').trim();
  if (env) return env.startsWith('session-') ? env : 'session-' + env;
  return APPROVAL_SESSION;
}

/** 审批岗是否真实存在（内存里有 Agent，或磁盘上有会话文件）。 */
function approvalAlive(id) {
  try { if (typeof hasAgent === 'function' && hasAgent(id)) return true; } catch { /* 继续查磁盘 */ }
  try {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const bare = String(id).replace(/^session-/, '');
    if (fs.existsSync(path.join(home, 'storages', 'session_projcache', 'sessions', 'session-' + bare + '.json'))) return true;
    const root = path.join(home, 'sessions');
    for (const ws of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ws.isDirectory()) continue;
      if (fs.existsSync(path.join(root, ws.name, 'session-' + bare, 'session.v4.jsonl.zstd'))) return true;
    }
  } catch { /* 查不到当不存在 */ }
  return false;
}

const PWSH = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
// 本机适配（2026-10-25）：这两个值绝不能写死。写死作者的 APPDATA 时，doer 会在
// 杀掉宿主后去启动一个不存在的 bin.js —— 结果是"重启完再也回不来"。
const NODE = process.execPath || 'C:\\Program Files\\nodejs\\node.exe';
const BIN = (typeof process.argv[1] === 'string' && process.argv[1].endsWith('bin.js'))
  ? process.argv[1]
  : path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');

// ── 纯函数（可单测） ────────────────────────────────────────────────────

/** 新建一次请求的状态对象。 */
export function newState({ id, requester, note, targets, now = Date.now() }) {
  return {
    id,
    phase: 'collecting',
    at: new Date(now).toISOString(),
    requester: String(requester ?? ''),
    note: String(note ?? ''),
    targets: [...new Set(targets)].filter((t) => t && t !== requester),
    votes: {},
    token: null,
    tokenUsed: false,
    nudged: false,
    pendingNotify: [],
  };
}

/** 记一票；返回 { state, transition }，transition ∈ null|'approved'|'denied'。 */
export function recordVote(state, sid, decision, reason, now = Date.now()) {
  if (!state || state.phase !== 'collecting') return { state, transition: null, error: '当前没有待表决的请求' };
  if (!state.targets.includes(sid)) return { state, transition: null, error: '你不是本次被通知的对象' };
  if (state.votes[sid]) return { state, transition: null, error: '你已经表决过了' };
  if (decision === 'deny' && !String(reason ?? '').trim()) return { state, transition: null, error: '拒绝必须附上理由' };

  const next = {
    ...state,
    votes: { ...state.votes, [sid]: { decision, reason: String(reason ?? '').trim(), at: new Date(now).toISOString() } },
  };
  if (decision === 'deny') { next.phase = 'denied'; return { state: next, transition: 'denied' }; }
  if (next.targets.every((t) => next.votes[t])) {
    next.phase = 'approved';
    next.approvedAt = new Date(now).toISOString();
    return { state: next, transition: 'approved' };
  }
  return { state: next, transition: null };
}

/** 按时间推进后台阶段。返回 { state, nudge }。 */
/**
 * 2026-12-04 用户要求：表决不许被"投不了票的会话"永久卡死。
 * 只要目标里还有没投票的（已挂 / 没反应），超时后自动降级为「允许重启 + 记录未响应」。
 * 纯函数，可单测。
 */
/**
 * 2026-12-04 用户口径：投票范围只取「在跑的会话」。
 * 纯函数（可单测）：items 是 sessionController.list() 的条目。
 *   running === true                ⇒ 投
 *   running 且有 parentSessionId    ⇒ 父会话也投（子 agent 在跑）
 *   running === false / undefined   ⇒ 不投（空闲、已死都不阻塞重启）
 * 审批岗按原制度单独加入。
 */
export function pickVoteTargets(items = [], requester = '', approvalId = null, approvalAlive = true) {
  // 2026-12-05 用户定的口径：approver 收不到重启通知，因此也不能算未决投票人，否则表决永远卡住。
  const usable = (x) => Boolean(x) && x !== requester && !skipRestartNotice(String(x), home);
  const union = new Set();
  const req = String(requester || '');
  for (const s of Array.isArray(items) ? items : []) {
    if (!s || s.running !== true) continue;
    const id = String(s.sessionId || '');
    if (id && id !== req) union.add(id);
    if (s.parentSessionId) {
      const parent = String(s.parentSessionId);
      if (parent !== req) union.add(parent);
    }
  }
  const ap = approvalId ? String(approvalId) : null;
  if (ap && ap !== req && approvalAlive) union.add(ap);
  return [...union];
}
/**
 * 2026-12-05 用户定：**任何"重启/恢复"类通知都不发给权限管理员（approver）**。
 * 判据只读 %%DSH_HOME%%\session-settings\<id>.json 的 identity；
 * 读不到文件 → 按旧逻辑照发（无设置者不算 approver）。
 */
export function identityOfSession(sessionId, home = '') {
  try {
    const base = home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const file = path.join(base, 'session-settings', `${String(sessionId || '')}.json`);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return String(parsed && parsed.identity ? parsed.identity : '');
  } catch { return ''; }
}

/** 恢复/重启类通知是否该跳过这个接收者（只有 approver 会被跳过） */
export function skipRestartNotice(sessionId, home = '') {
  return identityOfSession(sessionId, home) === 'approver';
}
export function degradeIfStuck(state, now = Date.now(), isAlive = () => true) {
  if (!state || state.phase !== 'collecting') return { state, degraded: false, nonResponders: [] };
  const targets = Array.isArray(state.targets) ? state.targets : [];
  const votes = state.votes || {};
  // 只把「确实投不了票」的会话算未响应：还活着的只是慢，走原来的过期路径。
  const nonResponders = targets.filter((t) => {
    if (votes[t]) return false;
    try { return isAlive(t) !== true; } catch { return true; }
  });
  if (nonResponders.length === 0) return { state, degraded: false, nonResponders: [] };
  const at = new Date(now).toISOString();
  return {
    state: {
      ...state,
      phase: 'approved',
      approvedAt: at,
      approvals: [...(Array.isArray(state.approvals) ? state.approvals : []), { by: 'auto:unresponsive', at, nonResponders }],
      nonResponders,
    },
    degraded: true,
    nonResponders,
  };
}
export function tick(state, now = Date.now(), isAlive = () => true) {
  if (!state || state.phase !== 'collecting') return { state, nudge: false };
  const at = Date.parse(state.at);
  if (!Number.isFinite(at)) return { state, nudge: false };
  if (now - at >= EXPIRE_MS) {
    // 2026-12-04：过期不再直接作废——只要有人没投票，就降级为允许重启并记未响应者，
    // 免得"某个会话挂了"把整次重启永久卡死。
    const down = degradeIfStuck(state, now, isAlive);
    if (down.degraded) return { state: down.state, nudge: false, degraded: true };
    return { state: { ...state, phase: 'expired' }, nudge: false };
  }
  if (now - at >= NUDGE_MS && !state.nudged) return { state: { ...state, nudged: true }, nudge: true };
  return { state, nudge: false };
}

/**
 * ② 的准入判定。
 *
 * 2026-11-21 用户改口径：**不要 token**，一次性由插件自己记住的状态保证。
 * 所以这里只看状态：必须是 approved、未过期、没提交过。
 * 第二个参数 `token` 只为兼容旧调用保留（旧状态文件里的 token 字段忽略、不迁移）。
 */
export function canCommit(state, token, now = Date.now()) {
  void token;
  if (!state) return { ok: false, error: '没有重启请求' };
  if (state.approvedAt && now - Date.parse(state.approvedAt) > EXPIRE_MS) return { ok: false, error: '这次批准已过期（批准后超过 10 分钟）' };
  if (state.phase !== 'approved') return { ok: false, error: '当前状态是 ' + state.phase + '，不能执行重启' };
  // 去掉 token 之后，"票是否满员"必须在这里显式校验一次：
  // 万一状态被外部改成 approved（或老版本残留），也不能在有人没表决时就把机器重启掉。
  const pending = pendingTargets(state);
  if (pending.length > 0) {
    return { ok: false, error: '还有 ' + pending.length + ' 个会话未表决：' + pending.join(', ') };
  }
  if (state.tokenUsed === true) return { ok: false, error: '这次重启已经执行过，不能重复提交' };
  return { ok: true };
}

/** 未表决者。 */
export function pendingTargets(state) {
  if (!state) return [];
  return state.targets.filter((t) => !state.votes[t]);
}

// ── 落盘 ────────────────────────────────────────────────────────────────
function ensureDir() { try { fs.mkdirSync(DIR, { recursive: true }); } catch {} }

export function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return null; }
}
function writeState(s) {
  ensureDir();
  try { fs.writeFileSync(STATE, JSON.stringify(s, null, 2), 'utf8'); } catch (e) { log('writeState failed: ' + e.message); }
}
export function log(m) {
  try {
    ensureDir();
    fs.appendFileSync(LOG, new Date().toISOString() + ' ' + m + '\n', 'utf8');
  } catch {}
}

// ── 重启执行体（沿用已实测的 schtasks + 隐藏 VBS 路径） ────────────────────
const DOER_PS1 = [
  'param([switch]$DryRun)',
  "$LOG = '" + LOG + "'",
  "$NODE = '" + NODE + "'",
  "$BIN = '" + BIN + "'",
  "$RES = '" + RESULT + "'",
  'function W($m) { ((Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " " + $m) | Add-Content -LiteralPath $LOG -Encoding UTF8 }',
  'function ListenerPid { $l = (netstat -ano | Select-String ":3080 .*LISTENING" | Select-Object -First 1); if ($l) { return [int](($l -replace "\\s+", " ").Trim().Split(" ")[-1]) } return 0 }',
  'W "doer start"',
  '$old = ListenerPid; W ("old pid=" + $old)',
  'if ($DryRun) { W "dry-run: no kill, no launch"; exit 0 }',
  'if ($old -gt 0) { try { Stop-Process -Id $old -Force -ErrorAction Stop; W ("stopped " + $old) } catch { W ("stop failed: " + $_.Exception.Message) } }',
  'Start-Sleep -Seconds 8',
  // 2026-10-31：把子进程的输出落到文件。之前 13:06:34 doer 报告 up=true（pid 7164 在听 3080），
  // 但那个进程随后消失了，Windows 日志里既没有崩溃也没有 OOM ⇒ 无法判断原因。
  // 现在 node 的 stdout/stderr 直接写进 launch.out / launch.err，下次能看见它为什么退。
  "$OUT = '" + LAUNCH_OUT + "'", "$ERR = '" + LAUNCH_ERR + "'",
  '$lp = 0',
  '$i = 0; while ($i -lt 3) { try { $p = Start-Process -FilePath $NODE -ArgumentList @($BIN, "web", "--no-open") -WindowStyle Hidden -RedirectStandardOutput $OUT -RedirectStandardError $ERR -PassThru; $lp = $p.Id; W ("launched pid=" + $lp); break } catch { $i++; W ("launch failed: " + $_.Exception.Message); Start-Sleep -Seconds 3 } }',
  '$new = 0; for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Seconds 2; $new = ListenerPid; if ($new -gt 0) { break } }',
  'W ("new pid=" + $new)',
  // 复检：起来 15 秒后还活着吗？不活就再拉一次（这一条就是针对"报告成功但其实没活"）
  'if ($new -gt 0) { Start-Sleep -Seconds 15; $alive = $false; try { $null = Get-Process -Id $new -ErrorAction Stop; $alive = $true } catch { $alive = $false }; W ("liveness check pid=" + $new + " alive=" + $alive); if (-not $alive) { try { $p2 = Start-Process -FilePath $NODE -ArgumentList @($BIN, "web", "--no-open") -WindowStyle Hidden -RedirectStandardOutput $OUT -RedirectStandardError $ERR -PassThru; W ("relaunch pid=" + $p2.Id) } catch { W ("relaunch failed: " + $_.Exception.Message) }; for ($i = 0; $i -lt 25; $i++) { Start-Sleep -Seconds 2; $new = ListenerPid; if ($new -gt 0) { break } }; W ("new pid after relaunch=" + $new) } }',
  'try { schtasks /delete /tn "' + TASK + '" /f 2>$null | Out-Null; W "task deleted" } catch { }',
  '$r = [ordered]@{ at = (Get-Date -Format "yyyy-MM-dd HH:mm:ss"); oldPid = $old; newPid = $new; up = ($new -gt 0) }',
  '[IO.File]::WriteAllText($RES, ($r | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))',
  'W ("RESULT " + ($r | ConvertTo-Json -Compress))',
].join('\r\n');

const VBS_TEXT = [
  'Set sh = CreateObject("WScript.Shell")',
  'sh.Run """' + PWSH + '"" -NoProfile -ExecutionPolicy Bypass -File ""' + DOER + '""", 0, False',
].join('\r\n');

function scheduleRestart() {
  ensureDir();
  try {
    fs.writeFileSync(DOER, DOER_PS1, 'utf8');
    fs.writeFileSync(VBS, VBS_TEXT, 'utf8');
  } catch (e) {
    return { ok: false, error: '写入重启脚本失败：' + e.message };
  }
  try { execFileSync('schtasks', ['/delete', '/tn', TASK, '/f'], { encoding: 'utf8', timeout: 20000, windowsHide: true }); } catch {}
  try {
    // 只排到 2099（永不自触发），紧接着 /run 一次，doer 跑完自删 ⇒ 结构上不可能出现第二次。
    execFileSync('schtasks', ['/create', '/tn', TASK, '/tr', 'wscript.exe //B //Nologo ' + VBS,
      '/sc', 'once', '/sd', '2099/12/31', '/st', '23:59', '/f'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    // 2026-11-15 实测：schtasks 建出来的任务默认 DisallowStartIfOnBatteries=true，
    // 笔记本一旦在电池供电，任务就一直 Queued、永远不执行 —— 用户看到的是"点了重启，一次都没重启"。
    // 这里把两条电池限制关掉（尽力而为：失败不阻断，后面还有 /run）。
    try {
      execFileSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command',
        "$s=(Get-ScheduledTask -TaskName '" + TASK + "').Settings;" +
        '$s.DisallowStartIfOnBatteries=$false;$s.StopIfGoingOnBatteries=$false;' +
        "Set-ScheduledTask -TaskName '" + TASK + "' -Settings $s | Out-Null"], { encoding: 'utf8', timeout: 20000, windowsHide: true });
      log('battery restrictions cleared');
    } catch (e) { log('clear battery restrictions failed: ' + (e && e.message ? e.message : String(e))); }
    execFileSync('schtasks', ['/run', '/tn', TASK], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    log('scheduled: schtasks 2099 + run once');
    return { ok: true };
  } catch (e) {
    try {
      execFileSync('wscript.exe', ['//B', '//Nologo', VBS], { timeout: 20000, windowsHide: true, stdio: 'ignore' });
      log('scheduled: direct wscript fallback (' + (e && e.message) + ')');
      return { ok: true, fallback: true };
    } catch (e2) {
      return { ok: false, error: '排定重启失败：' + (e2 && e2.message ? e2.message : String(e2)) };
    }
  }
}

// ── 插件主体 ────────────────────────────────────────────────────────────
export function apply(ctx) {
  ensureDir();

  // ── 重启审计：启动快照 + 配置差异 + 文件监听 ──────────────────────
  try {
    const boot = audit.bootAudit();
    const line = audit.reasonLine(boot);
    log(`restart-audit: ${line}${boot.changes.length ? ' :: ' + boot.changes.map((c) => c.file).join(',') : ''}`);
    ctx.logger?.info?.(`[dsh-restart] ${line}`);
    ctx.effect(() => audit.watchFiles(), 'dsh-restart: audit watcher');
  } catch (e) {
    log(`restart-audit boot failed: ${e && e.message ? e.message : String(e)}`);
  }

  const senderOf = (exec) => {
    try { if (exec && exec.agent && exec.agent.id) return String(exec.agent.id); } catch {}
    try { if (exec && exec.sessionId) return String(exec.sessionId); } catch {}
    return '';
  };

  const sc = () => { try { return ctx.get ? ctx.get('sessionController') : undefined; } catch { return undefined; } };

  /**
   * 被我们唤醒过（resolveAgent 成功投递）的会话 id。
   *
   * 用来补 list() 的漏：2026-10-31 实测，经 resolveAgent 唤醒的会话不会出现在
   * `sessionController.list()` 的 running 名单里，于是重启广播根本不发 —— 目标数恒为 0。
   */
  const woken = new Map();

  /** 该会话当前是否仍持有 Agent（用于判断 woken 里的旧 id 是否还有效）。 */
  const hasAgent = (id) => {
    let agents = null;
    try { agents = ctx.get ? ctx.get('agents') : undefined; } catch { agents = null; }
    if (!agents) return false;
    let a = undefined;
    try { a = typeof agents.get === 'function' ? agents.get(id) : undefined; } catch { a = undefined; }
    if (a) return true;
    let all = [];
    try { all = typeof agents.list === 'function' ? (agents.list() || []) : []; } catch { all = []; }
    const bare = String(id).replace(/^session-/, '');
    return all.some((x) => x && (x.id === id || String(x.id).replace(/^session-/, '') === bare));
  };

  /**
   * 投递一条【Agent 消息】（不是用户消息）。
   *
   * mode = 入队边界，2026-11-08 新增（用户报「消息怎么还是排队，没搞好插队」的根因修复）：
   *
   *   'steer' ⇒ agent.steer()    ⇒ 底层 splice 到 **next-step**：
   *              接收方在**下一个 step 开始前**（上一次工具结果之后）就读到 ⇒ 真插队。
   *              只给「派活 / 纠偏 / 唤醒」用。
   *   'turn'  ⇒ agent.followup() ⇒ 底层 splice 到 **next-turn**：
   *              排在接收方的**下一个回合**，要等它整个回合跑完 ⇒ 不打断。
   *              表决 / 广播 / 完成通知都用它。**默认值**（漏传不会误打断别人）。
   *
   *   注意 'turn' 只是本插件起的模式名，**不是**合法的 InboxTarget
   *   （InboxTarget 只有 'next-turn' | 'next-step'），别把它直接传给 inbox.splice。
   *
   * 实测差距（同一回合内相隔 2 秒投两条，详见 docs/调查-消息插队复测.md）：
   *   steer 那条  1.13 秒后被模型看到（跨 1 个 step）；
   *   next-turn   那条 41.61 秒后才被看到（要等剩余 7 个 step + 一次回合切换）。
   *
   * 历史坑：这段代码原来只有 followup，而它上面那行
   *   `a.inbox.send(msg, 'turn', true)` 是**死代码** —— Inbox 根本没有 send 方法，
   *   'turn' 也不是合法边界，所以 234 次成功投递 100% 落在 followup 上，一次 steer 都没有。
   */
  const relay = (toId, kind, body, senderId, mode = 'turn') => {
    // 2026-12-05：恢复/重启类通知一律不投给 approver（用户明令）
    if (kind === 'notice' && skipRestartNotice(toId)) {   // 2026-12-05 用户纠正：只跳过'重启后的恢复通知'；投票请求(kind=request)必须照常送达 approver
      try { audit.noteNoticeSkipped(toId, kind); } catch {}
      log('skip approver notice: ' + toId);
      return { ok: true, skipped: 'approver' };
    }
    let agents = null;
    try { agents = ctx.get ? ctx.get('agents') : undefined; } catch { agents = null; }
    const lookup = (id) => {
      if (!agents) return undefined;
      let a = typeof agents.get === 'function' ? agents.get(id) : undefined;
      if (a) return a;
      // 2026-10-31：传进来的常常是 session-id（session-xxxx），而 agents.get 只认 agent id。
      // 之前查不到就静默返回，导致「重启完成」通知永远送不到（用户实测：消息没收到）。
      // ⇒ 先按 list() 模糊匹配一次，再按去掉 session- 前缀匹配一次。
      if (typeof agents.list !== 'function') return undefined;
      let all = [];
      try { all = agents.list() || []; } catch { all = []; }
      const bare = String(id).replace(/^session-/, '');
      return all.find((x) => x && (
        x.id === id ||
        (Array.isArray(x.altIds) && x.altIds.includes(id)) ||
        String(x.id).replace(/^session-/, '') === bare));
    };
    const text = '【Agent 消息·' + kind + '】from ' + senderId + '\n' + body;
    const msg = {
      id: randomUUID(),
      // 2026-10-31：会话校验器只接受 role === 'user'
      //   （实测：session event at seq 1773 message must have role "user" ⇒ 会话被判 corrupt）
      // ⇒ role 写 'user'；"这是 Agent 消息"由 source.kind 表达，不靠 role。
      //   完全不写 role 时，组给模型会 400：messages[N]: missing field `role`。
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'agent-message', form: 'relay', senderSessionId: senderId },
    };
    const deliver = (a, how, mode) => {
      try {
        // 插队：steer 优先。Agent 门面上 steer / followup 都是公开方法
        // （dsh-agent-preset-registry/lib/typert.host.js:277），插件层就能选边界，
        // 不需要改 DSH 发行包。没有 steer 的老年份门面退回 followup：消息不会丢，只是排队。
        if (mode === 'steer' && typeof a.steer === 'function') {
          a.steer(msg);
          log('relay ok(steer/' + how + ') → ' + toId);
          return true;
        }
        if (typeof a.followup === 'function') {
          a.followup(msg);
          log('relay ok(followup' + (mode === 'steer' ? '-fallback' : '') + '/' + how + ') → ' + toId);
          return true;
        }
      } catch (e) { log('relay send THREW (' + how + ') → ' + toId + ' :: ' + (e && e.message ? e.message : String(e))); }
      return false;
    };
    const agent = lookup(toId);
    if (agent && deliver(agent, 'live', mode)) return { ok: true, via: 'live' };
    // 2026-10-31：目标没加载时，用官方入口 SessionController.resolveAgent(sessionId) 唤起。
    // 它的注释原文就是 "Resolve or resume one ordinary Session" —— 这才是真唤醒。
    // （之前的 sessionController.prompt 只是"接受"，实测目标会话文件根本没被写过。）
    const c = sc();
    if (c && typeof c.resolveAgent === 'function') {
      Promise.resolve(c.resolveAgent(toId)).then((r) => {
        const a = r && (r.agent || r.value || null);
        if (!a) { log('wake FAILED: resolveAgent 未返回 Agent → ' + toId + ' :: ' + JSON.stringify(r || null).slice(0, 200)); return; }
        woken.set(String(toId), Date.now());
        if (deliver(a, 'wake', mode)) log('wake ok → ' + toId);
      }).catch((e) => log('wake THREW → ' + toId + ' :: ' + (e && e.message ? e.message : String(e))));
      return { ok: true, via: 'wake' };
    }
    log('relay FAILED: 既无存活 Agent 也无法唤起 for ' + toId);
    return { ok: false, error: '目标会话没有存活 Agent，且没有可用的唤起接口' };
  };

  /**
   * 会话里是否**真的发生过对话**（不只是头部）。
   *
   * 2026-11-06 事故：GUI 在某个时刻建了一个只有会话头、没有任何消息的草稿会话，
   * 文件 mtime 立刻是"刚刚" ⇒ 被当成"正在干活" ⇒ 重启请求把它拉进投票名单并**唤醒**它，
   * 用户在窗口里看到一个凭空冒出来、还在投票的对话，以为是插件在乱开窗。
   *
   * 所以"忙"不能只看 mtime：必须存在 user/message、assistant/message 或 turn/start 才算数。
   */
  const sessionHasWork = (file) => {
    let buf;
    try { buf = fs.readFileSync(file); } catch { return false; }
    const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
    let i = 0;
    let sawHeader = false;
    while ((i = buf.indexOf(MAGIC, i)) !== -1) {
      let text = '';
      try { text = zstdDecompressSync(buf.subarray(i)).toString('utf8'); } catch { i += MAGIC.length; continue; }
      for (const line of text.split('\n')) {
        if (!line) continue;
        if (!sawHeader) { sawHeader = true; continue; }  // 第一行是会话头
        // 只认"真的动过"的事件；title/设置类事件不算（草稿会话也可能写它们）
        if (line.includes('"user/message"') || line.includes('"assistant/message"') || line.includes('"turn/start"')) {
          return true;
        }
      }
      i += MAGIC.length;
    }
    return false;
  };

  /**
   * 最近 windowMs 内有写入、且**真的在对话**的会话。
   *
   * 为什么需要：这台机器上 `sessionController.list()` 恒为 0 项，于是"正在跑的对话"
   * 完全不会出现在重启目标里（实测：PicoMode (1) 在跑，但没被征求同意）。
   * 会话只要在干活就一定会写这个文件；但**空会话也会被写**，所以要再用 sessionHasWork 过滤。
   */
  const sessionsRecentlyWritten = (windowMs) => {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const root = path.join(home, 'sessions');
    const cutoff = Date.now() - windowMs;
    const found = [];
    let workspaces = [];
    try { workspaces = fs.readdirSync(root, { withFileTypes: true }); } catch { return found; }
    for (const ws of workspaces) {
      if (!ws.isDirectory()) continue;
      let sessions = [];
      try { sessions = fs.readdirSync(path.join(root, ws.name), { withFileTypes: true }); } catch { continue; }
      for (const s of sessions) {
        if (!s.isDirectory() || !s.name.startsWith('session-')) continue;
        const file = path.join(root, ws.name, s.name, 'session.v4.jsonl.zstd');
        try {
          if (fs.statSync(file).mtimeMs < cutoff) continue;
          // 刚写过的空会话（草稿）不算忙：它没有任何工作可被打断，也不该被唤醒去投票。
          if (!sessionHasWork(file)) { log('skip 空会话（无对话事件）: ' + s.name); continue; }
          found.push(s.name);
        } catch { /* 没有这个文件就不是活跃会话 */ }
      }
    }
    return found;
  };

  /** 除发起者外，正在干活的会话：本轮在跑 / 有子 Agent 在跑 / 我们唤醒过且仍加载。 */
  /**
   * 某个会话最后一次写盘时间（毫秒），取不到返回 undefined。
   *
   * 2026-11-11 新增：用来区分"加载在内存"和"真的有进展"。会话只要在跑就一定在写盘，
   * 光被唤醒过则不会。同时兼容两种落盘布局（分工作区目录 / 投影缓存）。
   */
  const lastSessionWriteMs = (sessionId) => {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const bare = String(sessionId).replace(/^session-/, '');
    const candidates = [
      path.join(home, 'storages', 'session_projcache', 'sessions', `session-${bare}.json`),
    ];
    const root = path.join(home, 'sessions');
    try {
      for (const ws of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ws.isDirectory()) continue;
        candidates.push(path.join(root, ws.name, `session-${bare}`, 'session.v4.jsonl.zstd'));
      }
    } catch { /* 没有 sessions 目录就只试投影缓存 */ }
    let best;
    for (const file of candidates) {
      try {
        const t = fs.statSync(file).mtimeMs;
        if (best === undefined || t > best) best = t;
      } catch { /* 这个布局没有该会话 */ }
    }
    return best;
  };

  // 本机适配（2026-10-25）：判断审批岗是否真实存在（有活动 Agent，或磁盘上有会话目录）。
  const approvalSessionExists = () => {
    try {
      if (hasAgent(APPROVAL_SESSION)) return true;
      const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
      const root = path.join(home, 'sessions');
      for (const ws of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ws.isDirectory()) continue;
        if (fs.existsSync(path.join(root, ws.name, APPROVAL_SESSION))) return true;
      }
    } catch { /* 查不到就当不存在 */ }
    return false;
  };
  const busySessions = (requester) => {    const union = new Set();
    let items = [];
    // 2026-10-31 实测：三轮重启请求都报"目标=0"，而目标会话当时明明在跑子 agent。
    // 原实现把 list() 整段包在 try/catch 里并静默返回空数组 ⇒ 任何异常都变成"没人忙"，
    // 于是直接批准、广播从未发生。现在：出错要记日志，并用第二个来源兜底。
    try {
      const c = sc();
      if (!c) log('busySessions: sessionController 不可用');
      else if (typeof c.list !== 'function') log('busySessions: list() 不存在，keys=' + Object.keys(c).slice(0, 20).join(','));
      else {
        const r = c.list({});
        items = (r && r.items) || [];
        const sample = items[0] ? Object.keys(items[0]).slice(0, 18).join(',') : '(空)';
        log('busySessions: list() 返回 ' + items.length + ' 项；首项字段=' + sample);
      }
    } catch (e) {
      log('busySessions: list() THREW :: ' + (e && e.message ? e.message : String(e)));
    }
    // 2026-12-04 用户口径（比"加载进内存"更窄）：
    //   投票范围 = 正在跑的会话（running=true）/ 有后台任务在跑 / 有子 agent 在跑。
    // 已死的、只是被加载过的、以及刚写完文件但已空闲的，都**不计入未决、不阻塞重启**。
    const picked = pickVoteTargets(items, requester, null, false);
    for (const id of picked) union.add(id);
    log('busySessions: running 会话 ' + picked.length + ' 个 → ' + picked.join(','));
    // 常驻审批岗：任何重启都必须经它投一票；但它**必须真实存在**，
    // 否则表决会一直卡在 collecting 直到过期（Rain 那台实测卡过两次，我们也卡过）。
    const ap = approvalSession();
    if (requester !== ap) {
      if (approvalAlive(ap)) union.add(ap);
      else log('busySessions: 审批岗不存在/不可达，跳过目标（' + ap + '）');
    }
    union.delete(requester);
    log('busySessions: 最终目标 ' + union.size + ' 个 → ' + [...union].join(','));
    return [...union];
  };

  const notifyTargets = (targets, kind, body, senderId, opts) => {
    const skip = (opts && opts.skip) || [];
    // 默认 'turn'（不打断）：广播类消息漏传 mode 时，宁可晚到也不要插别人的队。
    // 需要插队的场合由调用点显式传 opts.mode='steer'。
    const mode = (opts && opts.mode) || 'turn';
    const okIds = [];
    for (const t of targets) {
      // 审批员只在「需要它投票」时收消息；其余流程通知（进入待执行、重启完成等）
      // 对它都是纯噪声（用户 2026-11-06 要求）。
      if (skip.includes(t)) continue;
      const r = relay(t, kind, body, senderId, mode);
      if (r.ok) okIds.push(t); else log('relay failed to ' + t + ': ' + r.error);
    }
    return okIds;
  };

  const defRequest = {
    name: 'dsh_restart',
    description:
      'Request a DSH restart. Notifies every OTHER busy conversation with an Agent message, then waits up to 3 minutes until all agree. ' +
      'It never restarts by itself: on approval it only marks the state approved, and dsh_restart_commit (no arguments) performs the restart at most once per approval.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { note: { type: 'string', description: 'Optional one-line reason shown to the peers.' } },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: ((typeof (v && v.text) === 'string' ? v.text : JSON.stringify(v))) }],
    },
    timeoutMs: WAIT_BLOCK_MS + 20000,
    async execute(args, exec) {
      const requester = senderOf(exec);
      const cur = readState();
      if (cur && (cur.phase === 'collecting' || cur.phase === 'approved')) {
        const stale = cur.phase === 'approved' && cur.approvedAt && Date.now() - Date.parse(cur.approvedAt) > EXPIRE_MS;
        if (!stale) return { ok: false, text: '已有进行中的请求（' + cur.phase + '，id=' + cur.id + '）：用 dsh_restart_status 查看。' };
        writeState(Object.assign({}, cur, { phase: 'expired' }));
        log('previous approved request expired: ' + cur.id);
      }

      const targets = busySessions(requester);
      const st = newState({ id: randomUUID(), requester, note: args && args.note, targets });
      writeState(st);
      try { audit.noteRequest({ by: requester, note: args && args.note, targets: st.targets }); } catch { /* 审计失败不影响重启 */ }

      if (targets.length === 0) {
        /*
         * 2026-11-21（阶段0-P0-4）：这里原来只写 phase，**不写 approvedAt** ——
         * 而 canCommit 的 10 分钟过期就是看 approvedAt 的，于是"没有其它会话"这条路径
         * 批准出来的状态永不过期。现在补上时间戳、审批记录和台账。
         * 时间用 ISO 字符串：canCommit 走 Date.parse(state.approvedAt)，
         * 草案里写的 Date.now()（数字）会让 Date.parse 拿到 NaN ⇒ 过期判断失效。
         */
        st.phase = 'approved';
        st.approvedAt = new Date().toISOString();
        st.approvals = [{ by: 'auto:no-busy-targets', at: st.approvedAt }];
        writeState(st);
        try {
          audit.append({
            at: st.approvedAt,
            kind: 'decision',
            by: 'auto:no-busy-targets',
            outcome: 'approved',
            reason: 'no busy targets',
            targets: [],
          });
        } catch { /* 台账失败不影响重启 */ }
        return {
          ok: true,
          phase: 'approved',
          targets: [],
          approvedAt: st.approvedAt,
          text: '没有其它正在干活的会话，表决为空 ⇒ 已批准（已记 approvedAt 与台账，10 分钟后过期）。调用 dsh_restart_commit 执行（只能提交一次）。',
        };
      }

      const notified = notifyTargets(targets, 'request',
        '请求重启 DSH' + (st.note ? '：' + st.note : '') + '。\n同意请调用 allowdshrestarting；拒绝请调用 stopdshfromrestarting 并附理由。',
        requester,
        /*
         * 2026-11-11 用户实测反馈：表决请求用 'turn'（next-turn 排队）时，对方若空闲或正忙，
         * 消息就一直躺在队列里，界面上表现为"等待制度"、迟迟不表决——用户原话：
         * 「重启插件发出的通知还是等待制度而非插入的」。
         *
         * 所以表决改用 'steer'（next-step 插入）：对方在下一个步边界就会读到并表决。
         * 代价是可能插进它某个多步操作中途；用户明确选择"要立刻表决"，这个代价可以接受。
         * 其余广播类通知仍保持 'turn'（见下方 notice 调用），不打扰。
         */
        { mode: 'steer' });
      writeState(st);

      const deadline = Date.now() + WAIT_BLOCK_MS;
      while (Date.now() < deadline) {
        const s = readState();
        if (!s || s.id !== st.id) return { ok: false, text: '请求状态被外部清理，表决中止' };
        if (s.phase === 'approved') {
          return { ok: true, phase: 'approved', targets: s.targets, text: '全员同意（' + s.targets.length + '/' + s.targets.length + '）⇒ 已批准。调用 dsh_restart_commit 执行（只能提交一次）。' };
        }
        if (s.phase === 'denied') {
          const reasons = Object.entries(s.votes).filter((kv) => kv[1].decision === 'deny').map((kv) => kv[0] + '：' + kv[1].reason);
          return { ok: false, phase: 'denied', reasons, text: '被拒绝：\n' + reasons.join('\n') };
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      // 2026-12-04：不再"挂着等"——有会话投不了票就降级为允许重启，并记下未响应者。
      const s2 = readState();
      const voted = s2 ? Object.keys(s2.votes || {}).length : 0;
      const down = degradeIfStuck(s2, Date.now(), (sid) => {
        try {
          const agents = ctx.get ? ctx.get('agents') : undefined;
          return Boolean(agents && typeof agents.get === 'function' && agents.get(sid));
        } catch { return false; }
      });
      if (down.degraded) {
        writeState(down.state);
        try {
          audit.append({
            at: down.state.approvedAt, kind: 'decision', by: 'auto:unresponsive',
            outcome: 'approved', reason: 'vote timeout', targets: down.nonResponders,
          });
        } catch { /* 台账失败不影响重启 */ }
        return {
          ok: true, phase: 'approved', targets: st.targets, degraded: true, nonResponders: down.nonResponders,
          text: '3 分钟内未收齐（' + voted + '/' + st.targets.length + '）⇒ 已降级为「允许重启」，未响应：' + down.nonResponders.join(', ') + '。调用 dsh_restart_commit 执行。',
        };
      }
      return { ok: true, phase: 'collecting', targets: st.targets, notified, text: '3 分钟内未收齐（' + voted + '/' + st.targets.length + '）。已转后台：5 分钟催未决者，10 分钟作废；用 dsh_restart_status 查看。' };
    },
  };

  const defCommit = {
    name: 'dsh_restart_commit',
    description: 'Execute an approved DSH restart. No token: the plugin remembers the approved state and consumes it, so this can run at most once per approval.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {},
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: ((typeof (v && v.text) === 'string' ? v.text : JSON.stringify(v))) }],
    },
    async execute(args, exec) {
      void args;
      const st = readState();
      const gate = canCommit(st);
      if (!gate.ok) return { ok: false, text: gate.error };
      // 只认发起者：A 申请、B 提交 这条路必须堵死（2026-10-31 事故：另一个会话
      // 为加载自己的工具而重启，把正在对话的用户一起断开）。
      const caller0 = senderOf(exec);
      if (st.requester && caller0 && caller0 !== st.requester) {
        log('commit 被拒：调用者 ' + caller0 + ' ≠ 发起者 ' + st.requester);
        return { ok: false, text: '只有发起本次重启请求的会话才能执行它（当前调用者不是发起者）。' };
      }
      const next = Object.assign({}, st, {
      phase: 'committed',
      tokenUsed: true,
      // 2026-11-28：记下"这一次"提交的时刻。回放时用它挡住【上一次重启留下的旧结果文件】
      // —— 否则新宿主会拿上一轮的 oldPid/newPid 发一条"重启完成"，用户看到过期 pid。
      committedAt: new Date().toISOString(),
      // 「重启完成」不必再告诉重启审批员：它已经投过票、也知道自己批的是什么。
      // 每重启一次就给它推一条"重启完成"是纯噪声（用户 2026-10-31 明确要求去掉）。
      pendingNotify: st.targets.concat(st.requester).filter((id) => id && id !== approvalSession()),
    });
      writeState(next);
      const r = scheduleRestart();
      if (!r.ok) {
        writeState(Object.assign({}, st, { tokenUsed: false, phase: 'approved' }));
        try { audit.noteCommit({ by: caller0, ok: false, detail: r.error }); } catch { /* ignore */ }
        return { ok: false, text: r.error };
      }
      try { audit.noteCommit({ by: caller0, ok: true, detail: 'scheduled' }); } catch { /* ignore */ }
      return { ok: true, text: '已排定重启（只排一次：2099 任务 + 单次触发 + 自删）。约 20 秒后回来。' };
    },
  };

  // 2026-10-31：补上 harness 自带 agent_send 缺的能力 —— 「把消息送到关着的会话」。
  // agent_send 只认活动会话；本工具走 relay 的三级投递（含 sessionController.prompt 唤起）。
  // 只读工具：查最近的重启审计（boot 差异 / 请求 / 执行 / 配置写入）
  const defAudit = {
    name: 'restart_audit',
    description: 'Read recent restart audit records: boot snapshots with config diffs, restart requests, commits, and config-file watch events.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { days: { type: 'number', description: 'How many days back (default 3, max 30).' } },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: (typeof (v && v.text) === 'string' ? v.text : JSON.stringify(v)) }],
    },
    async execute(args) {
      const days = Number(args && args.days) > 0 ? Math.min(30, Number(args.days)) : 3;
      const recs = audit.read(days);
      const boots = recs.filter((r) => r.kind === 'boot');
      const reqs = recs.filter((r) => r.kind === 'request');
      const commits = recs.filter((r) => r.kind === 'commit');
      const watches = recs.filter((r) => r.kind === 'watch');
      const base = (f) => String(f || '').split(/[\\/]/).pop();
      const lines = [`最近 ${days} 天：boot ${boots.length} 次 / 重启请求 ${reqs.length} / 执行 ${commits.length} / 配置写入事件 ${watches.length}`];
      for (const b of boots.slice(-10)) {
        const ch = Array.isArray(b.changed) && b.changed.length ? ` [${b.changed.map(base).join(',')}]` : '';
        lines.push(`  ${b.at} boot pid=${b.pid} prev=${b.prevPid || '-'} 原因=${b.reason}${ch}`);
      }
      for (const q of reqs.slice(-10)) lines.push(`  ${q.at} 请求 by=${q.by} note=${q.note || '-'} 目标=${(q.targets || []).length}`);
      for (const c of commits.slice(-10)) lines.push(`  ${c.at} 执行 by=${c.by} ok=${c.ok} ${c.detail || ''}`);
      for (const w of watches.slice(-10)) lines.push(`  ${w.at} 写入 ${base(w.file)} (${w.event})`);
      return { ok: true, days, boots, requests: reqs, commits, watches, text: lines.join('\n') };
    },
  };

  const defWake = {
    name: 'dsh_wake_session',
    description: 'Deliver an Agent message to a session by id, waking it if it is not loaded (agent_send cannot do this). Omit `to` to send to yourself.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        to: { type: 'string', description: 'session-<uuid> or bare uuid' },
        text: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: ((typeof (v && v.text) === 'string' ? v.text : JSON.stringify(v))) }],
    },
    async execute(args, exec) {
      const self = senderOf(exec);
      const to = (args && args.to) || self;
      if (!to) return { ok: false, text: '拿不到目标会话 id' };
      const r = relay(to, 'notice', (args && args.text) || 'wake 测试', self || to, 'steer'); // 派活：插队到下一个 step
      return { ok: !!r.ok, to, via: r.via || 'live', text: (r.ok ? '已投递 → ' + to : '投递失败 → ' + to + '：' + (r.error || '')) };
    },
  };

  const defStatus = {    name: 'dsh_restart_status',
    description: 'Show the current restart request: phase (collecting/approved/denied/expired/committed), votes, pending peers and denial reasons.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: ((typeof (v && v.text) === 'string' ? v.text : JSON.stringify(v))) }],
    },
    async execute() {
      const st = readState();
      if (!st) return { ok: true, phase: 'none', text: '没有重启请求。' };
      const pending = pendingTargets(st);
      const denies = Object.entries(st.votes).filter((kv) => kv[1].decision === 'deny').map((kv) => kv[0] + '：' + kv[1].reason);
      return {
        ok: true, id: st.id, phase: st.phase, requester: st.requester, note: st.note,
        targets: st.targets, votes: st.votes, pending,
        text: [
          'id=' + st.id + ' phase=' + st.phase,
          '发起者=' + st.requester + (st.note ? ' 备注=' + st.note : ''),
          '目标=' + st.targets.length + ' 已表决=' + Object.keys(st.votes).length + ' 未决=' + (pending.join(',') || '无'),
          denies.length ? '拒绝理由：\n' + denies.join('\n') : '',
          st.phase === 'approved' ? '已批准：调用 dsh_restart_commit 执行（只能提交一次）' : (st.phase === 'committed' ? '已提交：重启已安排' : ''),
        ].filter(Boolean).join('\n'),
      };
    },
  };

  const voteTool = (decision, toolName, description) => ({
    name: toolName,
    description,
    parameters: {
      type: 'object', additionalProperties: false,
      properties: decision === 'deny' ? { reason: { type: 'string', description: 'Why you refuse (required).' } } : {},
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => [{ type: 'text', text: ((typeof (v && v.text) === 'string' ? v.text : JSON.stringify(v))) }],
    },
    async execute(args, exec) {
      const sid = senderOf(exec);
      const st = readState();
      const r = recordVote(st, sid, decision, args && args.reason);
      if (r.error) return { ok: false, text: r.error };
      writeState(r.state);
      if (r.transition === 'approved') {
        // mode='turn'：纯流程通报（"已批准，等发起者提交"）。没人需要为此停下手上工作，
        // 插队只会平白打断；等它这一回合收尾再看完全够。
        notifyTargets(r.state.targets, 'notice', '全员已同意，重启进入待执行（由发起者提交）。', sid, { skip: [approvalSession()], mode: 'turn' });
        return { ok: true, phase: 'approved', text: '已同意（最后一票）⇒ 已批准；等待发起者提交执行。' };
      }
      if (r.transition === 'denied') {
        // mode='turn'：同上。拒绝也是通报，插队没有收益。
        notifyTargets(r.state.targets.concat(r.state.requester), 'notice', '已拒绝重启：' + String((args && args.reason) || ''), sid, { skip: [approvalSession()], mode: 'turn' });
        return { ok: true, phase: 'denied', text: '已拒绝，理由已记录并通知发起者。' };
      }
      return { ok: true, phase: 'collecting', text: '已同意，还剩 ' + pendingTargets(r.state).length + ' 个未决。' };
    },
  });

  ctx.effect(() => ctx.tools.register(defRequest), 'dsh-restart: dsh_restart');
  ctx.effect(() => ctx.tools.register(defCommit), 'dsh-restart: dsh_restart_commit');
  ctx.effect(() => ctx.tools.register(defStatus), 'dsh-restart: dsh_restart_status');
  ctx.effect(() => ctx.tools.register(defAudit), 'dsh-restart: restart_audit');
  ctx.effect(() => ctx.tools.register(defWake), 'dsh-restart: dsh_wake_session');
  ctx.effect(() => ctx.tools.register(voteTool('allow', 'allowdshrestarting', 'Agree to the pending DSH restart.')), 'dsh-restart: allow');
  ctx.effect(() => ctx.tools.register(voteTool('deny', 'stopdshfromrestarting', 'Refuse the pending DSH restart; a reason is required.')), 'dsh-restart: deny');

  // 后台推进：5 分钟催、10 分钟作废（每 30 秒检查；重启后按时间戳继续）
  const timer = setInterval(() => {
    const st = readState();
    if (!st) return;
    const out = tick(st);
    if (out.state !== st) writeState(out.state);
    if (out.nudge) {
      const pending = pendingTargets(out.state);
      // 消息里带上请求 id：实测审批会话会因为读到旧请求（上一条已 denied）而说"没有待表决请求"，
      // 带上 id 它就能对着这一条表决，而不是靠"最近一条"猜。
      // 2026-11-11：催办也改成 'steer'（插入）。原来用 'turn' 排队，用户实测表现为
      // "界面一直显示等待/催了也没反应"——催办的唯一目的就是让对方立刻看到并表决，
      // 排队就等于没催。表决类消息统一走插入。
      notifyTargets(pending, 'notice', '重启表决还在等你（请求 ' + out.state.id + '）：同意请 allowdshrestarting；拒绝请 stopdshfromrestarting 并附理由。', out.state.requester, { mode: 'steer' });
      log('nudged ' + pending.join(','));
    }
  }, 30000);
  try { timer.unref(); } catch {}

  // ───────────────────────────────────────────────────────────────────────
  // 【已合并到 dsh-session-resume】2026-11-28
  //
  // 这里原本是"重启完成后回放通知"（下面整块保留为注释，随时可回滚）。
  // 为什么停用：同一次重启，`dsh-session-resume` 会发【自动恢复】唤醒会话，
  // 本插件又发【重启完成】再唤醒一次 ⇒ 用户连续收到两轮（"双层回执"）。
  //
  // 现在的分工：
  //   · 本插件只负责：调度重启、写 result.json（oldPid/newPid/up）、
  //     在 state.json 里留 pendingNotify / targets / requester / committedAt。
  //   · 发送全交给 resume：它把「自动恢复」与「重启结果」取并集，合成
  //     **一条 steer**，正文里带上 pid 变化。
  //   · resume 投递成功后，负责把本插件的 state 置 phase='done' 并清空 pendingNotify。
  //
  // 如果哪天要恢复本插件的自主通知：解注释下面的代码即可，但务必同时关掉
  // resume 里的合并投递，否则又回到双唤醒。
  // ───────────────────────────────────────────────────────────────────────
  /*
  const replay = (attempt) => {
    const st = readState();
    if (!st || st.phase !== 'committed' || !Array.isArray(st.pendingNotify) || st.pendingNotify.length === 0) return;
    let res = null; let resMtime = 0;
    try { res = JSON.parse(fs.readFileSync(RESULT, 'utf8')); resMtime = fs.statSync(RESULT).mtimeMs; } catch (e) { res = null; }
    const committedAt = Date.parse(st.committedAt || st.approvedAt || st.at || 0) || 0;
    if (!res || resMtime <= committedAt) {
      // 结果文件还没被这一次的 doer 写出来 —— 等下一轮，绝不能拿旧结果充数
      log('replay#' + attempt + ' 结果未就绪（mtime=' + new Date(resMtime).toISOString() + ' ≤ committedAt=' + new Date(committedAt).toISOString() + '），等下一轮');
      if (attempt < 5) {
        const wait = [15000, 25000, 25000, 30000][attempt - 1] || 30000;
        const t = setTimeout(() => replay(attempt + 1), wait);
        try { t.unref(); } catch {}
      }
      return;
    }
    const summary = '重启完成：旧 pid ' + res.oldPid + ' → 新 pid ' + res.newPid + '，监听=' + res.up;
    const still = [];
    for (const sid of st.pendingNotify) {
      if (sid === approvalSession()) continue; // 审批员不收「重启完成」
      const r = relay(sid, 'notice', summary, st.requester, 'turn');
      if (!r.ok) still.push(sid);
    }
    log('replay#' + attempt + ' pending=' + st.pendingNotify.length + ' 未送达=' + still.length);
    if (still.length === 0) {
      writeState(Object.assign({}, st, { phase: 'done', pendingNotify: [] }));
    } else if (attempt < 5) {
      const wait = [15000, 25000, 25000, 30000][attempt - 1] || 30000;
      const t = setTimeout(() => replay(attempt + 1), wait);
      try { t.unref(); } catch {}
    }
  };
  const replayTimer = setTimeout(() => replay(1), 5000);
  try { replayTimer.unref(); } catch {}
  */

  // 用户命令：/restartdsh（0 延时、不走表决）
  try {
    ctx.inject(['commands'], (c) => {
      try {
        c.commands.register({
          name: 'restartdsh',
          description: '立即重启 DSH（仅用户；不走表决，无延时）',
          handler: async () => {
            const r = scheduleRestart();
            return r.ok ? { kind: 'success', text: '已排定重启（无延时）。约 20 秒后回来。' }
                        : { kind: 'error', text: r.error };
          },
        });
      } catch (e) { log('register /restartdsh failed: ' + (e && e.message)); }
    });
  } catch (e) { log('inject commands failed: ' + (e && e.message)); }
}


















