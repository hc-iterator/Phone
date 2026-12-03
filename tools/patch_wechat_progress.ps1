# patch_wechat_progress.ps1 —— 微信通道：把「思考 / 工具调用」进度转发到手机
#
# 用户定稿的规则（写死在下面的 ActivityTracker 里）：
#   思考    进行中 🧠 思考（进行中）      完成 🧠 思考（2.3s）      超10s 🧠 思考（完成，12s）
#   工具    进行中 ⚙️ read_file（进行中） 完成 ✅ read_file（2.3s）  超10s ✅ read_file（完成，12s）
#   · ≤10s 返回：不预发，只发一条完成行，耗时取真实值；
#   · >10s 未返回：先发「进行中」，返回后再发「完成，12s」；
#   · 纯文本，不带反引号/Markdown（否则微信把 emoji 画成黑白）；
#   · 每个会话每回合最多 3 条，防刷屏。
#
# 只改两个文件：
#   lib\services.js   readStreamFrame 额外解析 reasoning-delta / tool-call-delta / tool-result-delta；
#                     新增 ActivityTracker（纯逻辑，决定发什么、什么时候发）
#   lib\host.js       接线：每会话一个 tracker、10 秒定时器、进度消息发送、回合结束清场
#
# 硬性约束（本脚本自己遵守）：
#   1. 只写脚本、改文件——不执行插件、不重启 3080 服务；
#   2. 每处替换先断言「旧串恰好出现 1 次」，一处不符就整体中止，绝不半改；
#   3. 任何写入前先做 .bak-<时间戳> 备份，写入后跑 node --check，语法错就用备份回滚；
#   4. 幂等：已打过补丁的文件被识别并跳过，重跑不产生重复插入。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\patch_wechat_progress.ps1 -DryRun
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\patch_wechat_progress.ps1 -Apply
#
# 说明：目标目录（C:\固态盘秘钥\.dsh\...）在工作区之外，写入需要越权审批。
[CmdletBinding()]
param(
    # 只做预检与命中统计，不写任何文件。不传 -Apply 时默认就是 DryRun。
    [switch]$DryRun,
    [switch]$Apply,
    # 插件目录，可覆盖。
    [string]$PluginDir = 'C:\固态盘秘钥\.dsh\profiles\web\node_modules\dsh-wechat-plugin'
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

# ================================================================ 基础工具

$script:Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$script:PatchMark = '[patch_wechat_progress]'

function Fail([string]$message) {
    throw "$($script:PatchMark) $message"
}

# 按 UTF-8 无 BOM 读回原文，不做换行归一化，保证写回的字节只差补丁本身。
function Read-Text([string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { Fail "文件不存在：$path" }
    return [System.IO.File]::ReadAllText($path, [System.Text.UTF8Encoding]::new($false))
}

# 把 here-string 模板统一成 LF：文件是 LF 的，这里顺手把编辑器引入的 CRLF 抹平。
function To-Lf([string]$text) {
    return ($text -replace "`r`n", "`n")
}

# 把旧串按「忽略 CRLF 差异」的方式定位：全部转成 LF 再数命中。
function Count-Hits([string]$text, [string]$needle) {
    $hay = To-Lf $text
    $pin = To-Lf $needle
    return [regex]::Matches($hay, [regex]::Escape($pin)).Count
}

# 断言 old 在文件里恰好 1 次；返回替换后的全文。任何一处不是 1 次都立即中止。
function Replace-ExactlyOnce([string]$text, [string]$old, [string]$new, [string]$label) {
    $hits = Count-Hits $text $old
    if ($hits -ne 1) {
        Fail "替换点 [$label] 命中 $hits 次（期望 1 次），已整体中止，未写任何文件"
    }
    Write-Host ("  [1/1] {0}" -f $label)
    return (To-Lf $text).Replace((To-Lf $old), (To-Lf $new))
}

function Backup-File([string]$path) {
    $bak = "$path.bak-$($script:Stamp)"
    Copy-Item -LiteralPath $path -Destination $bak -Force
    Write-Host "  [备份] $(Split-Path -Leaf $bak)"
    return $bak
}

# 写入后做语法检查；失败就用备份盖回去，绝不留半改。
#
 # 找不到 node 时（例如本机没有装，或被沙箱挡住子进程）按「已写入，未校验」处理并明确说出来，
 # 而不是谎称校验通过：脚本的职责是改文件，语法由调用方用 node --check 复核。
 function Write-Verified([string]$path, [string]$content, [string]$backup) {
     [System.IO.File]::WriteAllText($path, $content, [System.Text.UTF8Encoding]::new($false))
     # 用绝对路径调用：只写 "node" 时 PowerShell 会把它当相对路径去解析，可能定位到错的地方。
     $exe = (Get-Command node -ErrorAction SilentlyContinue)?.Source
     if ($null -eq $exe) {
         Write-Host "  [未校验] 找不到 node：$(Split-Path -Leaf $path)" -ForegroundColor Yellow
         $script:PendingChecks += $path
         return
     }
     # 先清一次退出码：子进程根本没能启动时它保持为 null，据此区分「语法错」与「没校验」。
     $global:LASTEXITCODE = $null
     # 先探一次：被策略拦住时这里就失败，不会在最外层的 $ErrorActionPreference='Stop' 下把整段
     # 补丁中断在半路。
     $ready = $true
     try {
         $null = & $exe --version 2>&1
     }
     catch {
         $ready = $false
     }
     if (-not $ready -or $null -eq $LASTEXITCODE) {
         Write-Host "  [未校验] node 无法执行：$(Split-Path -Leaf $path)" -ForegroundColor Yellow
         $script:PendingChecks += $path
         return
     }
     $global:LASTEXITCODE = $null
     $out = & $exe --check $path 2>&1
     if ($null -eq $LASTEXITCODE) {
         Write-Host "  [未校验] node 无法执行：$(Split-Path -Leaf $path)" -ForegroundColor Yellow
         $script:PendingChecks += $path
         return
     }
     if ($LASTEXITCODE -ne 0) {
         Copy-Item -LiteralPath $backup -Destination $path -Force
         Fail "node --check 失败（已用备份回滚）：$path`n$($out -join "`n")"
     }
     Write-Host "  [node --check] 通过：$(Split-Path -Leaf $path)"
 }

 # 需要调用方手工复核语法检查的文件。
 $script:PendingChecks = @()

# ================================================================ 补丁正文

# ---- services.js：字段名候选表，插在模块注释之后、readStreamFrame 注释之前 ----
$ServicesKeyTables = @'
/*
 * Candidate field names for a chunk's payload, tried in order.
 *
 * The frame shape is host-owned and has been renamed before, so every candidate is tried rather
 * than one being assumed. Which spelling matched is reported once through `chunkShape`, so a
 * rename shows up in the boot log instead of silently emptying the progress line.
 */
const REASONING_KEYS = ['text', 'delta', 'textDelta', 'content', 'reasoning', 'thinking', 'value'];
const TOOL_NAME_KEYS = ['name', 'toolName', 'tool_name', 'tool'];
const TOOL_ARGS_KEYS = ['argsDelta', 'argumentsDelta', 'inputDelta', 'partialArgs', 'arguments', 'args', 'input', 'parameters'];
const TOOL_ID_KEYS = ['toolCallId', 'callId', 'id'];

/** First non-empty string among `keys`, or undefined. */
function firstString(source, keys) {
    if (source === undefined || source === null)
        return undefined;
    for (const key of keys) {
        const value = source[key];
        if (typeof value === 'string' && value !== '')
            return value;
    }
    return undefined;
}

/**
 * One-line description of a chunk's fields, for the boot log.
 *
 * Key names plus the first 80 characters of each value: enough to learn the real field names on
 * the first turn, short enough to stay one log line.
 */
function describeChunk(chunk) {
    const parts = [];
    for (const [key, value] of Object.entries(chunk)) {
        let shown;
        if (typeof value === 'string')
            shown = JSON.stringify(value.slice(0, 80));
        else if (typeof value === 'number' || typeof value === 'boolean')
            shown = String(value);
        else if (value === null)
            shown = 'null';
        else if (Array.isArray(value))
            shown = `array(${String(value.length)})`;
        else
            shown = typeof value;
        parts.push(`${key}=${shown}`);
    }
    return parts.join(' ');
}
'@

# ---- services.js：三个新分支，插在 default 之前 -----------------------------
$ServicesBranches = @'
        case 'reasoning-delta': {
            // The model's thinking. Reported as one 进行中 / 完成 pair and never appended to the reply:
            // a phone user needs to know it is still working, not to read the chain of thought.
            const reasoning = firstString(item, REASONING_KEYS);
            if (reasoning === undefined) {
                return { ...observed, chunkShape: describeChunk(item) };
            }
            return {
                ...observed,
                reasoning,
                chunkShape: describeChunk(item),
            };
        }
        case 'tool-call-delta': {
            // A tool starting. Its arguments stream in over many chunks, so only the name and the id
            // matter here: the call ends with a tool result, not with the last argument.
            const name = firstString(item, TOOL_NAME_KEYS);
            const argsDelta = firstString(item, TOOL_ARGS_KEYS);
            const toolId = firstString(item, TOOL_ID_KEYS);
            if (name === undefined && argsDelta === undefined && toolId === undefined) {
                return { ...observed, chunkShape: describeChunk(item) };
            }
            return {
                ...observed,
                toolCall: {
                    ...(name === undefined ? {} : { name }),
                    ...(toolId === undefined ? {} : { toolId }),
                },
                toolPhase: 'start',
                chunkShape: describeChunk(item),
            };
        }
        case 'tool-result-delta': {
            // A tool returning. Matched by id first: several tools may run inside one step, and the
            // duration reported has to belong to the call that actually ended.
            const result = item.result ?? {};
            const toolId = firstString(item, TOOL_ID_KEYS) ?? firstString(result, TOOL_ID_KEYS);
            const name = firstString(item, TOOL_NAME_KEYS) ?? firstString(result, TOOL_NAME_KEYS);
            return {
                ...observed,
                toolCall: {
                    ...(name === undefined ? {} : { name }),
                    ...(toolId === undefined ? {} : { toolId }),
                },
                toolPhase: 'end',
                chunkShape: describeChunk(item),
            };
        }
'@

# ---- services.js：进度状态机，追加到文件尾 ----------------------------------
$ServicesTracker = @'
/** A running activity is announced once it has lasted this long. */
export const PRE_NOTICE_MS = 10_000;

/** Most progress lines one conversation gets per turn, so a tool-heavy turn cannot flood the chat. */
export const MAX_NOTICES_PER_TURN = 3;

/** `2.3s` under ten seconds, `12s` above — the two shapes the user asked for. */
function formatSeconds(ms) {
    if (ms < PRE_NOTICE_MS)
        return `${(ms / 1000).toFixed(1)}s`;
    return `${String(Math.round(ms / 1000))}s`;
}

/**
 * Decide **what** progress to send and **when**; never how to send it.
 *
 * Kept out of the host so the rules can be exercised without WeChat or a DSH host. They are the
 * part that is hard to observe in production and easy to get wrong:
 *
 *   · 思考 and 工具 are mutually exclusive activities — starting one closes the other;
 *   · under ten seconds nothing is announced; the single notice carries the real duration;
 *   · at ten seconds a `进行中` notice goes out, and the completion notice follows;
 *   · a turn spends at most three notices, and only the turn end clears what is open.
 *
 * The two symbols are the user's: 🧠 for thinking, ⚙️ while a tool runs, ✅ once it finished.
 * Strings are plain text on purpose — Markdown would render the emoji monochrome in WeChat.
 */
export class ActivityTracker {
    #options = { forwardThinking: true, forwardToolCalls: true, notifyOnFinish: true };
    #current;
    #spent = 0;

    /** Apply settings; unknown keys are ignored so a partial object is safe. */
    configure(options) {
        if (options === undefined || options === null)
            return;
        for (const key of ['forwardThinking', 'forwardToolCalls', 'notifyOnFinish']) {
            if (options[key] !== undefined)
                this.#options[key] = options[key];
        }
    }

    /** Start a new turn: nothing open, full notice allowance. */
    reset() {
        this.#current = undefined;
        this.#spent = 0;
    }

    /** Notices already sent this turn. */
    get spent() {
        return this.#spent;
    }

    /** Whether an activity is open (the host uses this to arm the pre-notice timer). */
    get running() {
        return this.#current !== undefined;
    }

    /** When the open activity's `进行中` notice is due, or null when none is pending. */
    get dueAt() {
        const current = this.#current;
        if (current === undefined || current.preSent === true)
            return null;
        return current.startAt + PRE_NOTICE_MS;
    }

    /** One notice, spending from the per-turn allowance. */
    #emit(line) {
        if (this.#spent >= MAX_NOTICES_PER_TURN)
            return [];
        this.#spent += 1;
        return [line];
    }

    /** Close the open activity and report it, unless the turn's allowance is gone. */
    #finish(current, now) {
        const elapsed = Math.max(0, now - current.startAt);
        if (current.preSent === true && this.#options.notifyOnFinish !== true)
            return [];
        const label = current.kind === 'thinking' ? '🧠 思考' : `✅ ${current.name}`;
        const body = current.preSent === true
            ? `${label}（完成，${formatSeconds(elapsed)}）`
            : `${label}（${formatSeconds(elapsed)}）`;
        return this.#emit(body);
    }

    #close(now) {
        const current = this.#current;
        if (current === undefined)
            return [];
        this.#current = undefined;
        return this.#finish(current, now);
    }

    #begin(kind, name, now) {
        const notices = this.#close(now);
        this.#current = { kind, name, startAt: now, preSent: false };
        return notices;
    }

    /** Feed a thinking delta. */
    onReasoning(text, now) {
        if (this.#options.forwardThinking !== true)
            return [];
        if (typeof text !== 'string' || text === '')
            return [];
        const current = this.#current;
        if (current !== undefined && current.kind === 'thinking')
            return this.onTick(now);
        return this.#begin('thinking', undefined, now);
    }

    /** Feed a tool-call delta; a different tool (or tool id) closes the previous one. */
    onToolDelta(toolCall, now) {
        if (this.#options.forwardToolCalls !== true)
            return [];
        if (toolCall === undefined || toolCall === null)
            return [];
        const name = typeof toolCall.name === 'string' && toolCall.name !== '' ? toolCall.name : 'tool';
        const id = typeof toolCall.toolId === 'string' && toolCall.toolId !== '' ? toolCall.toolId : name;
        const current = this.#current;
        if (current !== undefined && current.kind === 'tool' && current.id === id)
            return this.onTick(now);
        const notices = this.#begin('tool', name, now);
        this.#current.id = id;
        return notices;
    }

    /** A tool returned: close its activity and report the real duration. */
    onToolEnd(toolCall, now) {
        if (this.#options.forwardToolCalls !== true)
            return [];
        const current = this.#current;
        if (current === undefined || current.kind !== 'tool')
            return [];
        const id = toolCall !== undefined && typeof toolCall.toolId === 'string' && toolCall.toolId !== ''
            ? toolCall.toolId
            : current.id;
        if (id !== current.id)
            return [];
        return this.#close(now);
    }

    /**
     * A visible answer started: thinking is over, tools are not necessarily.
     *
     * Only thinking closes here — a tool call is followed by text while the tool result is still
     * pending, and closing it would report a duration that is not the tool's.
     */
    onOtherActivity(now) {
        const current = this.#current;
        if (current === undefined || current.kind !== 'thinking')
            return [];
        return this.#close(now);
    }

    /** Timer callback: emit `进行中` once the ten-second mark has passed. */
    onTick(now) {
        const current = this.#current;
        if (current === undefined || current.preSent === true)
            return [];
        if (now - current.startAt < PRE_NOTICE_MS)
            return [];
        // Marked as announced even when no line goes out, so the finish line stays one notice.
        current.preSent = true;
        const label = current.kind === 'thinking' ? '🧠 思考' : null;
        return this.#emit(label === null ? `⚙️ ${current.name}（进行中）` : `${label}（进行中）`);
    }

    /** Turn end: close whatever is open. */
    onTurnEnd(now) {
        return this.#close(now);
    }
}
'@

# ---- host.js：帧的决策入口 + 发送 + 定时器，插在 onAssistantFrame 之前 ----
$HostProgressMethods = @'
    /**
     * Progress for the phone: decide from one stream frame what to announce, then send it.
     *
     * Separate from {@link onAssistantFrame} on purpose. Text accumulation, its settle window and
     * the quota are untouched, and a turn that only thinks (so produces no visible text) still says
     * something on the phone — which is what stops a long silent turn from looking like a dead
     * channel. Progress is best effort: it never throws into the reply path.
     *
     * @param payload - The `agent/assistant-stream` payload.
     */
    noteAssistantFrame(payload) {
        const frame = readStreamFrame(payload);
        const { sessionId, text, completed, reasoning, toolCall, toolPhase, chunkShape, chunkType } = frame;
        if (sessionId === undefined)
            return;
        const existing = this.#progress.get(sessionId);
        if (existing === undefined && reasoning === undefined && toolCall === undefined)
            return;
        /*
         * Learn the real field names on the first turn instead of guessing twice: this is the only
         * way a renamed chunk shows up as a log line rather than as silently missing notices.
         */
        if (chunkShape !== undefined) {
            this.#recordOnce(`#chunkShape:${String(chunkType)}`, `chunk shape ${String(chunkType)}: ${chunkShape}`);
        }
        const tracker = existing ?? new ActivityTracker();
        if (completed === true) {
            const notices = tracker.onTurnEnd(Date.now());
            void this.#sendNotices(sessionId, notices);
            this.#clearProgress(sessionId);
            return;
        }
        /*
         * Read through the synchronous settings cache: this runs inside the stream handler, which
         * must not await, or two frames of one answer could interleave.
         */
        const settings = this.#settingsNow();
        const trackerOptions = {
            forwardThinking: settings.forwardThinking ?? true,
            forwardToolCalls: settings.forwardToolCalls ?? true,
            notifyOnFinish: settings.notifyOnFinish ?? true,
        };
        tracker.configure(trackerOptions);
        const now = Date.now();
        const notices = [];
        if (typeof text === 'string' && text !== '')
            notices.push(...tracker.onOtherActivity(now));
        if (typeof reasoning === 'string' && reasoning !== '')
            notices.push(...tracker.onReasoning(reasoning, now));
        if (toolCall !== undefined && toolPhase === 'start')
            notices.push(...tracker.onToolDelta(toolCall, now));
        if (toolCall !== undefined && toolPhase === 'end')
            notices.push(...tracker.onToolEnd(toolCall, now));
        if (text === undefined && reasoning === undefined && toolCall === undefined)
            return;
        this.#progress.set(sessionId, tracker);
        this.#armProgressTimer(sessionId, tracker);
        if (notices.length > 0)
            void this.#sendNotices(sessionId, notices);
    }
    /** Drop the pending pre-notice timer for a session and forget its tracker. */
    #clearProgress(sessionId) {
        const pending = this.#progressTimers.get(sessionId);
        if (pending !== undefined) {
            clearTimeout(pending.timer);
            this.#progressTimers.delete(sessionId);
        }
        this.#progress.delete(sessionId);
    }
    /**
     * Arm the ten-second notice, or clear it when the open activity has finished.
     *
     * The activity may go quiet — a tool that hangs produces no further deltas — so the mark cannot
     * be detected from the stream alone. One timer per session is enough: activities never overlap.
     *
     * @param sessionId - Session whose tracker changed.
     * @param tracker - The tracker it changed on.
     */
    #armProgressTimer(sessionId, tracker) {
        const due = tracker.dueAt;
        const existing = this.#progressTimers.get(sessionId);
        if (due === null) {
            if (existing !== undefined) {
                clearTimeout(existing.timer);
                this.#progressTimers.delete(sessionId);
            }
            return;
        }
        if (existing !== undefined && existing.due === due)
            return;
        if (existing !== undefined)
            clearTimeout(existing.timer);
        const timer = setTimeout(() => {
            this.#progressTimers.delete(sessionId);
            const live = this.#progress.get(sessionId);
            if (live === undefined)
                return;
            void this.#sendNotices(sessionId, live.onTick(Date.now()));
        }, Math.max(0, due - Date.now()));
        timer.unref?.();
        this.#progressTimers.set(sessionId, { due, timer });
    }
    /**
     * Send progress notices as ordinary text messages.
     *
     * They take the same quota and reply token as the answer: a turn that produces none costs
     * nothing, and a send that fails is recorded rather than thrown, because the answer itself must
     * still arrive even if a progress line could not.
     *
     * @param sessionId - Session the notices belong to.
     * @param notices - Plain-text lines, already rendered.
     */
    async #sendNotices(sessionId, notices) {
        if (notices.length === 0)
            return;
        const target = await this.#conversationForSession(sessionId);
        if (target === undefined)
            return;
        const settings = await this.#settings();
        for (const notice of notices) {
            try {
                await this.#sendWithinLimit(target.account, target.conversationId, target.peerId, notice, settings, target.contextToken);
            }
            catch (error) {
                this.#recordError(`进度转发失败: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }
'@

# ================================================================ 预检

Write-Host '=== 0. 预检 ==='
if (-not (Test-Path -LiteralPath $PluginDir -PathType Container)) {
    Fail "插件目录不存在：$PluginDir"
}
$servicesPath = Join-Path $PluginDir 'lib\services.js'
$hostPath = Join-Path $PluginDir 'lib\host.js'

$services = Read-Text $servicesPath
$hostText = Read-Text $hostPath
Write-Host ("  services.js {0} 字符；host.js {1} 字符" -f $services.Length, $hostText.Length)

$servicesDone = (Count-Hits $services 'export class ActivityTracker') -eq 1
# host 侧补丁的标志是方法定义；注册点里也会出现同名调用，所以只认定义那一处。
$hostDone = (Count-Hits $hostText '    noteAssistantFrame(payload) {') -eq 1
if ($servicesDone -and $hostDone) {
    Write-Host '=== 已打过补丁，跳过（幂等）===' -ForegroundColor Green
    return
}
if ($servicesDone -xor $hostDone) {
    Fail "两个文件补丁状态不一致（services=$servicesDone，host=$hostDone），请人工核对后再跑"
}

# ================================================================ 1. services.js

Write-Host '=== 1. lib/services.js ==='

# 1a 字段名候选表：插在模块注释之后（@module 行的下一行是 */ ，用整段模块注释放锚）
$services = Replace-ExactlyOnce $services `
    @'
 * @module dsh-wechat/services
 */
'@ `
    (@'
 * @module dsh-wechat/services
 */
'@ + "`n" + $ServicesKeyTables) `
    'S1 字段名候选表与 firstString / describeChunk'

# 1b 三个新分支：插在 default 之前（旧串 = default 行 + 其注释首行，共两条；见下方 DefaultHead）
$defaultHead = @'
        default:
            // `reasoning-delta`, `block-start`, `block-end`, `usage`, `finish`, and anything added
'@
$services = Replace-ExactlyOnce $services `
    $defaultHead `
    ($ServicesBranches + $defaultHead) `
    'S2 reasoning-delta / tool-call-delta / tool-result-delta 分支'

# 1c 注释同步：结果帧同样不是用户可见文本
$services = Replace-ExactlyOnce $services `
    '            // later: not user-visible text.' `
    '            // later (a tool result included; the progress tracker reads those): not user-visible text.' `
    'S3 default 注释更新'

# 1d 状态机追加到文件尾，保留 sourceMappingURL 为最后一行
$services = Replace-ExactlyOnce $services `
    '//# sourceMappingURL=services.js.map' `
    ($ServicesTracker.TrimEnd("`n") + "`n//# sourceMappingURL=services.js.map") `
    'S4 ActivityTracker 状态机'

# ================================================================ 2. host.js

Write-Host '=== 2. lib/host.js ==='

# 2a 导入
$hostText = Replace-ExactlyOnce $hostText `
    'import { readStreamFrame, } from "./services.js";' `
    'import { ActivityTracker, readStreamFrame, } from "./services.js";' `
    'H1 导入 ActivityTracker'

# 2b 每会话状态字段，插在 #seenShapes 之后
$hostText = Replace-ExactlyOnce $hostText `
    @'
    /** Observations already written to the log, bucketed so each distinct value logs once. */
    #seenShapes = new Map();
'@ `
    (@'
    /** Observations already written to the log, bucketed so each distinct value logs once. */
    #seenShapes = new Map();
    /**
     * Progress trackers for the phone, keyed by session id.
     *
     * Present only for sessions that emitted thinking or a tool call since the last turn ended,
     * which is what keeps a desktop-only conversation from growing an entry.
     */
    #progress = new Map();
    /** Pending `进行中` timers, keyed by session id. */
    #progressTimers = new Map();
'@) `
    'H2 #progress / #progressTimers 字段'

# 2c 方法：插在 onAssistantFrame 之前
$hostText = Replace-ExactlyOnce $hostText `
    @'
    onAssistantFrame(payload) {
        const { sessionId, text, completed, chunkType, frameShape } = readStreamFrame(payload);
'@ `
    ($HostProgressMethods + @'
    onAssistantFrame(payload) {
        const { sessionId, text, completed, chunkType, frameShape } = readStreamFrame(payload);
'@) `
    'H3 noteAssistantFrame / 定时器 / #sendNotices'

# 2d 注册：与回复流处理并排，同一 effect 内
$hostText = Replace-ExactlyOnce $hostText `
    @'
            const detachStream = ctx.on('agent/assistant-stream', (payload) => {
                runtime.onAssistantFrame(payload);
            }, { global: true });
'@ `
    @'
            const detachStream = ctx.on('agent/assistant-stream', (payload) => {
                runtime.noteAssistantFrame(payload);
                runtime.onAssistantFrame(payload);
            }, { global: true });
'@ `
    'H4 注册进度帧处理'

# 2e 回合结束时把还没发完的进度线一并清掉，不留给下个回合
$hostText = Replace-ExactlyOnce $hostText `
    @'
    async flushReplies() {
'@ `
    @'
    async flushReplies() {
        // A turn that is ending owes the phone no further gear lines.
        for (const sessionId of [...this.#progressTimers.keys()])
            this.#clearProgress(sessionId);
'@ `
    'H5 flushReplies 清场'

# ================================================================ 3. 落盘

Write-Host '=== 3. 写入与校验 ==='
if (-not $Apply) {
    Write-Host '=== -DryRun：全部断言命中，未写任何文件 ===' -ForegroundColor Green
    Write-Host '    加 -Apply 才会真正写入（需要越权审批）。'
    return
}

$servicesBak = Backup-File $servicesPath
Write-Verified $servicesPath $services $servicesBak

$hostBak = Backup-File $hostPath
try {
    Write-Verified $hostPath $hostText $hostBak
}
catch {
    # host.js 失败：services.js 也一并回滚，保持两份文件同步。
    Copy-Item -LiteralPath $servicesBak -Destination $servicesPath -Force
    Write-Host "  [回滚] services.js <- $(Split-Path -Leaf $servicesBak)" -ForegroundColor Yellow
    throw
}

Write-Host "=== 完成（备份后缀 .bak-$($script:Stamp)）===" -ForegroundColor Green
if ($script:PendingChecks.Count -gt 0) {
    Write-Host '    以下文件已写入但未校验语法，请用 node --check 复核：' -ForegroundColor Yellow
    foreach ($pending in $script:PendingChecks) { Write-Host "      $pending" }
}
Write-Host '    未执行插件、未重启 3080 服务；下次重启后生效。'
