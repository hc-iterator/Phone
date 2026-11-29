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