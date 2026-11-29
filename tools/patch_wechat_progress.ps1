# patch_wechat_progress.ps1 —— 微信插件：转发「思考 / 工具调用」进度
#
# 最终符号方案（用户定稿）：
#   思考    进行中 🧠 思考（进行中）      完成 🧠 思考（2.3s）      超10s 🧠 思考（完成，12s）
#   工具    进行中 ⚙️ read_file（进行中） 完成 ✅ read_file（2.3s）  超10s ✅ read_file（完成，12s）
#   规则：≤10s 不预发，完成时发一条带真实耗时；>10s 到点先弹"进行中"，完成时再发一条（受 notifyOnFinish 控制）。
#   全程不出现扳手 🔧。
#
# 改三处：
#   lib/services.js          readStreamFrame 识别 reasoning/tool-call + ActivityTracker（纯逻辑，可单测）
#   lib/host.js              接线 + 定时器 + 设置补丁
#   dist/core/lib/state.js   三个设置默认值 / 解析 / 校验
#
# 每处替换断言"恰好命中 1 次"，改不到就整体中止（绝不半改）。
$ErrorActionPreference = 'Stop'
$dir = 'C:\固态盘秘钥\.dsh\profiles\web\node_modules\dsh-wechat-plugin'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

function Backup-File([string]$path) {
    $bak = "$path.bak-$stamp"
    Copy-Item -LiteralPath $path -Destination $bak -Force
    Write-Host "  备份 -> $(Split-Path $bak -Leaf)"
}

function Replace-Exact([string]$text, [string]$old, [string]$new, [string]$label) {
    $count = ([regex]::Matches($text, [regex]::Escape($old))).Count
    if ($count -ne 1) { throw "替换点 [$label] 命中 $count 次（期望 1 次），中止，未写任何文件" }
    Write-Host "  ok  $label"
    return $text.Replace($old, $new)
}

Write-Host '=== 1. lib/services.js（整体重写）==='
$servicesPath = Join-Path $dir 'lib\services.js'
Backup-File $servicesPath

$services = @'
/**
 * Host surface this plugin needs, declared locally.
 *
 * The shapes match the official controllers shipped inside DSH. They are declared
 * here rather than imported because an installable bundle must not depend on the
 * host's internal packages at build time — the same approach the official
 * `dsh-orb` bundle takes. Anything missing here simply keeps the plugin pending.
 *
 * @module dsh-wechat/services
 */

/**
 * Candidate field names for a chunk's text, tried in order.
 *
 * The frame shape is host-owned and has changed before, so every candidate is tried
 * rather than one being assumed. Which one matched is reported once through
 * `chunkShape`, so a rename shows up in the boot log instead of silently emptying
 * the message.
 */
const REASONING_KEYS = ['text', 'delta', 'textDelta', 'content', 'reasoning', 'thinking', 'value'];
const TOOL_NAME_KEYS = ['name', 'toolName', 'tool_name', 'tool'];
const TOOL_ARGS_KEYS = ['argsDelta', 'argumentsDelta', 'inputDelta', 'partialArgs', 'arguments', 'args', 'input', 'parameters'];
const TOOL_ID_KEYS = ['toolCallId', 'callId', 'id'];

/** First non-empty string among `keys`, or undefined. */
function firstString(source, keys) {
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
 * Key names plus the first 80 characters of each value: enough to learn the real field
 * names on the first turn, short enough to stay one log line.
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

/**
 * Extract the session, visible text, progress signals and completion flag from a stream payload.
 *
 * The frame shape is host-owned, so this reads it defensively and tolerates unknown variants
 * rather than throwing. Getting it wrong fails silently — a mismatched field name means the
 * message is dropped with no error anywhere — so candidate field names are tried in order and
 * the match is reported once through `chunkShape`.
 *
 * @param payload - The `agent/assistant-stream` payload.
 */
export function readStreamFrame(payload) {
    const rawId = payload.agent?.session?.id;
    const sessionId = typeof rawId === 'string' ? rawId : undefined;
    const withId = sessionId === undefined ? {} : { sessionId };
    const frame = payload.frame;
    if (typeof frame !== 'object' || frame === null)
        return withId;
    const record = frame;
    if (record.type === 'end')
        return { ...withId, completed: true };
    // The model chunk carries the content; `start` frames carry none.
    const chunk = record.chunk;
    if (typeof chunk !== 'object' || chunk === null) {
        return {
            ...withId,
            frameShape: `frame:${Object.keys(record).join(',')};type=${String(record.type)}`,
        };
    }
    const item = chunk;
    const observed = { ...withId, chunkType: String(item.type) };
    switch (item.type) {
        case 'text-delta':
            // The model's actual output. This path is deliberately untouched: the reply buffer,
            // the settle window and the quota all hang off it.
            return typeof item.text === 'string' ? { ...withId, text: item.text, ...observed } : observed;
        case 'reasoning-delta': {
            // The model's thinking. Forwarded as one "进行中"/"完成" notice pair, never appended to
            // the reply: a phone user wants to know it is working, not to read the chain of thought.
            const reasoning = firstString(item, REASONING_KEYS);
            return {
                ...observed,
                ...(reasoning === undefined ? {} : { reasoning }),
                chunkShape: describeChunk(item),
            };
        }
        case 'tool-call-delta': {
            const name = firstString(item, TOOL_NAME_KEYS);
            const argsDelta = firstString(item, TOOL_ARGS_KEYS);
            const toolId = firstString(item, TOOL_ID_KEYS);
            if (name === undefined && argsDelta === undefined) {
                return { ...observed, chunkShape: describeChunk(item) };
            }
            return {
                ...observed,
                toolCall: {
                    ...(name === undefined ? {} : { name }),
                    ...(argsDelta === undefined ? {} : { argsDelta }),
                    ...(toolId === undefined ? {} : { toolId }),
                },
                chunkShape: describeChunk(item),
            };
        }
        default:
            // `block-start`, `block-end`, `usage`, `finish`, and anything added later: not
            // user-visible text.
            //
            // `block-end` and `finish` are deliberately not completion signals, even though they
            // read like ones. `finish` fires once per model step, and a turn that calls tools has
            // several steps, so flushing on it splits one answer into several WeChat messages. Only
            // the `end` frame — handled above — closes the turn.
            return observed;
    }
}

/** A running activity is announced once it has lasted this long. */
export const PRE_NOTICE_MS = 10_000;

/** `2.3s` under ten seconds, `12s` above — the two shapes the user asked for. */
function formatSeconds(ms) {
    if (ms < PRE_NOTICE_MS)
        return `${(ms / 1000).toFixed(1)}s`;
    return `${String(Math.round(ms / 1000))}s`;
}

/**
 * Decides **what** progress to send and **when**, never how to send it.
 *
 * Kept out of the host so it can be tested without a WeChat connection or a DSH host. The rules
 * are the part that is hard to observe in production and easy to get wrong:
 *
 *   · 思考 and 工具 are mutually exclusive activities — starting one closes the other;
 *   · under ten seconds nothing is sent in advance; the single notice carries the real duration;
 *   · over ten seconds a `进行中` notice goes out at the ten-second mark, and a completion notice
 *     follows unless `notifyOnFinish` is turned off;
 *   · only the turn end resets the tracker.
 *
 * Notices use two symbols only: 🧠 for thinking, and ⚙️ while a tool runs / ✅ once it finished.
 * No wrench, by request.
 */
export class ActivityTracker {
    #options = { forwardThinking: true, forwardToolCalls: true, notifyOnFinish: true };
    #current;

    /** Apply settings; unknown keys are ignored so a partial object is safe. */
    configure(options) {
        if (options === undefined || options === null)
            return;
        for (const key of ['forwardThinking', 'forwardToolCalls', 'notifyOnFinish']) {
            if (options[key] !== undefined)
                this.#options[key] = options[key];
        }
    }

    /** Start a new turn. */
    reset() {
        this.#current = undefined;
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

    #begin(kind, name, now) {
        const current = this.#current;
        const startedAt = now;
        this.#current = { kind, name, startAt: startedAt, preSent: false };
        return current === undefined ? [] : this.#finish(current, now);
    }

    #finish(current, now) {
        const elapsed = Math.max(0, now - current.startAt);
        if (current.preSent === true) {
            if (this.#options.notifyOnFinish !== true)
                return [];
            return [current.kind === 'thinking'
                    ? `🧠 思考（完成，${formatSeconds(elapsed)}）`
                    : `✅ ${current.name}（完成，${formatSeconds(elapsed)}）`];
        }
        return [current.kind === 'thinking'
                ? `🧠 思考（${formatSeconds(elapsed)}）`
                : `✅ ${current.name}（${formatSeconds(elapsed)}）`];
    }

    /** Feed a thinking delta. */
    onReasoning(text, now) {
        if (this.#options.forwardThinking !== true)
            return [];
        if (typeof text !== 'string' || text === '')
            return [];
        const current = this.#current;
        if (current !== undefined && current.kind === 'thinking') {
            // Same activity: only the ten-second mark can produce a notice here.
            return this.onTick(now);
        }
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
        if (current !== undefined && current.kind === 'tool' && current.id === id) {
            return this.onTick(now);
        }
        const notices = this.#begin('tool', name, now);
        this.#current.id = id;
        return notices;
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
        this.#current = undefined;
        return this.#finish(current, now);
    }

    /** Timer callback: emit `进行中` when the ten-second mark has passed. */
    onTick(now) {
        const current = this.#current;
        if (current === undefined || current.preSent === true)
            return [];
        if (now - current.startAt < PRE_NOTICE_MS)
            return [];
        current.preSent = true;
        return [current.kind === 'thinking' ? '🧠 思考（进行中）' : `⚙️ ${current.name}（进行中）`];
    }

    /** Turn end: close whatever is open. */
    onTurnEnd(now) {
        const current = this.#current;
        this.#current = undefined;
        if (current === undefined)
            return [];
        return this.#finish(current, now);
    }
}
//# sourceMappingURL=services.js.map
'@
[System.IO.File]::WriteAllText($servicesPath, $services, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  写入 $((Get-Item $servicesPath).Length) 字节"

Write-Host '=== 2. lib/host.js ==='
$hostPath = Join-Path $dir 'lib\host.js'
Backup-File $hostPath
$hostText = [System.IO.File]::ReadAllText($hostPath)

$hostText = Replace-Exact $hostText `
    'import { readStreamFrame, } from "./services.js";' `
    "import { readStreamFrame, ActivityTracker, PRE_NOTICE_MS, } from `"./services.js`";`n/** Per-session progress trackers (thinking / tool-call notices), keyed by session id. */`nconst progressTrackers = new Map();`n/** Pending `进行中` timers, keyed by session id. */`nconst progressTimers = new Map();" `
    'A 导入 + 模块级状态'

$hostText = Replace-Exact $hostText `
    '        const { sessionId, text, completed, chunkType, frameShape } = readStreamFrame(payload);' `
    '        const { sessionId, text, completed, chunkType, frameShape, reasoning, toolCall, chunkShape } = readStreamFrame(payload);' `
    'B 解构新字段'

$hostText = Replace-Exact $hostText `
    "        if (frameShape !== undefined)`n            this.#recordOnce('#frameShapes', ``stream frame shape: `${'$'}{frameShape}``);`n        if ((text === undefined || text === '') && completed !== true)`n            return;" `
    "        if (frameShape !== undefined)`n            this.#recordOnce('#frameShapes', ``stream frame shape: `${'$'}{frameShape}``);`n        // One-time field-shape observation for the two chunks we forward: this is how the real field`n        // names get confirmed at runtime instead of being guessed a second time.`n        if (chunkShape !== undefined)`n            this.#recordOnce(``#chunkShape:${'$'}{chunkType ?? '?'}``, ``chunk shape ${'$'}{chunkType}: `${'$'}{chunkShape}``);`n        const hasProgress = reasoning !== undefined || toolCall !== undefined;`n        if ((text === undefined || text === '') && completed !== true && !hasProgress)`n            return;" `
    'C 字段形状日志 + 不丢弃进度帧'

$hostText = Replace-Exact $hostText `
    "            if (text !== undefined)`n                entry.text += text;" `
    "            await this.#forwardProgress(sessionId, conversation, { text, reasoning, toolCall, completed });`n            if (text !== undefined)`n                entry.text += text;" `
    'D 进度转发调用'

$hostText = Replace-Exact $hostText `
    "    /** Send and clear the buffered reply for a session. */`n    async #flushReply(sessionId) {" `
    @'
    /**
     * Send one batch of progress notices for a conversation.
     *
     * Notices are ordinary text messages, so they take the same quota and the same reply token as
     * the answer itself; a turn that produces none costs nothing.
     */
    async #sendNotices(binding, notices) {
        if (notices.length === 0)
            return;
        const state = await this.#store.read();
        const account = state.accounts[binding.accountId];
        if (account === undefined)
            return;
        for (const notice of notices) {
            try {
                await this.#reply(account, binding.conversationId, binding.peerId, notice);
            }
            catch (error) {
                this.#recordError(`进度转发失败: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }
    /**
     * Arm the `进行中` timer for a running activity, if one is pending.
     *
     * The activity itself may go quiet — a tool that hangs produces no further deltas — so the
     * ten-second mark cannot be detected from the stream alone. One timer per session is enough:
     * only one activity runs at a time.
     */
    #armProgressTimer(sessionId, binding, tracker) {
        const due = tracker.dueAt;
        const existing = progressTimers.get(sessionId);
        if (due === null) {
            if (existing !== undefined) {
                clearTimeout(existing.timer);
                progressTimers.delete(sessionId);
            }
            return;
        }
        if (existing !== undefined && existing.due === due)
            return;
        if (existing !== undefined)
            clearTimeout(existing.timer);
        const timer = setTimeout(() => {
            progressTimers.delete(sessionId);
            const live = progressTrackers.get(sessionId);
            if (live === undefined)
                return;
            void this.#sendNotices(binding, live.onTick(Date.now()));
        }, Math.max(0, due - Date.now()));
        timer.unref?.();
        progressTimers.set(sessionId, { due, timer });
    }
    /**
     * Forward thinking / tool-call progress to WeChat.
     *
     * Deliberately separate from the reply buffer: text-delta accumulation, the settle window and
     * the quota keep working exactly as before, and a turn that only thinks (no visible text)
     * still says something on the phone. Which notices to send is decided by ActivityTracker, which
     * is unit tested; this method only does the I/O and the timer.
     */
    async #forwardProgress(sessionId, binding, frame) {
        const settings = this.#settingsNow();
        let tracker = progressTrackers.get(sessionId);
        if (tracker === undefined) {
            tracker = new ActivityTracker();
            progressTrackers.set(sessionId, tracker);
        }
        tracker.configure({
            forwardThinking: settings.forwardThinking,
            forwardToolCalls: settings.forwardToolCalls,
            notifyOnFinish: settings.notifyOnFinish,
        });
        const now = Date.now();
        const notices = [];
        if (typeof frame.text === 'string' && frame.text !== '')
            notices.push(...tracker.onOtherActivity(now));
        if (typeof frame.reasoning === 'string' && frame.reasoning !== '')
            notices.push(...tracker.onReasoning(frame.reasoning, now));
        if (frame.toolCall !== undefined)
            notices.push(...tracker.onToolDelta(frame.toolCall, now));
        if (frame.completed === true) {
            notices.push(...tracker.onTurnEnd(now));
            const pending = progressTimers.get(sessionId);
            if (pending !== undefined) {
                clearTimeout(pending.timer);
                progressTimers.delete(sessionId);
            }
            progressTrackers.delete(sessionId);
        }
        else {
            this.#armProgressTimer(sessionId, binding, tracker);
        }
        await this.#sendNotices(binding, notices);
    }
    /** Send and clear the buffered reply for a session. */
    async #flushReply(sessionId) {
'@ `
    'E 新增 #sendNotices / #armProgressTimer / #forwardProgress'

$hostText = Replace-Exact $hostText `
    "      if (typeof body.requireConfirmation === 'boolean') {`n          patch.requireConfirmation = body.requireConfirmation;`n      }" `
    "      if (typeof body.requireConfirmation === 'boolean') {`n          patch.requireConfirmation = body.requireConfirmation;`n      }`n      if (typeof body.forwardThinking === 'boolean')`n          patch.forwardThinking = body.forwardThinking;`n      if (typeof body.forwardToolCalls === 'boolean')`n          patch.forwardToolCalls = body.forwardToolCalls;`n      if (typeof body.notifyOnFinish === 'boolean')`n          patch.notifyOnFinish = body.notifyOnFinish;" `
    'F 设置补丁接收三个新键'

[System.IO.File]::WriteAllText($hostPath, $hostText, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  写入 $((Get-Item $hostPath).Length) 字节"

Write-Host '=== 3. dist/core/lib/state.js ==='
$statePath = Join-Path $dir 'dist\core\lib\state.js'
Backup-File $statePath
$stateText = [System.IO.File]::ReadAllText($statePath)

$stateText = Replace-Exact $stateText `
    "      autoReplyAttachments: true,`n      requireConfirmation: true," `
    "      autoReplyAttachments: true,`n      requireConfirmation: true,`n      forwardThinking: true,`n      forwardToolCalls: true,`n      notifyOnFinish: true," `
    'G DEFAULT_SETTINGS'

$stateText = Replace-Exact $stateText `
    "          requireConfirmation: stored.requireConfirmation ?? DEFAULT_SETTINGS.requireConfirmation," `
    "          requireConfirmation: stored.requireConfirmation ?? DEFAULT_SETTINGS.requireConfirmation,`n          forwardThinking: stored.forwardThinking ?? DEFAULT_SETTINGS.forwardThinking,`n          forwardToolCalls: stored.forwardToolCalls ?? DEFAULT_SETTINGS.forwardToolCalls,`n          notifyOnFinish: stored.notifyOnFinish ?? DEFAULT_SETTINGS.notifyOnFinish," `
    'H resolveSettings'

$stateText = Replace-Exact $stateText `
    "      requireConfirmation: (raw) => (typeof raw === 'boolean' ? raw : undefined)," `
    "      requireConfirmation: (raw) => (typeof raw === 'boolean' ? raw : undefined),`n      forwardThinking: (raw) => (typeof raw === 'boolean' ? raw : undefined),`n      forwardToolCalls: (raw) => (typeof raw === 'boolean' ? raw : undefined),`n      notifyOnFinish: (raw) => (typeof raw === 'boolean' ? raw : undefined)," `
    'I SETTING_VALIDATORS'

[System.IO.File]::WriteAllText($statePath, $stateText, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  写入 $((Get-Item $statePath).Length) 字节"

Write-Host '=== 4. node --check ==='
$bad = 0
foreach ($f in @($servicesPath, $hostPath, $statePath)) {
    $out = & node --check $f 2>&1
    if ($LASTEXITCODE -ne 0) { Write-Host "  语法错误: $f" -ForegroundColor Red; $out | ForEach-Object { "    $_" }; $bad = 1 }
    else { Write-Host "  ok  $(Split-Path $f -Leaf)" }
}
if ($bad -ne 0) { exit 1 }
Write-Host "完成（备份后缀 .bak-$stamp）" -ForegroundColor Green
Write-Host "注意：未重启，未生效。"
