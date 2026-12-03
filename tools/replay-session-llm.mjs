/**
 * 复放：把某个会话「压缩之后」的真实上下文，原样发一次官方 API。
 * 目的：日志里被吞成 TRANSPORT 的错误，从官方返回里拿到真实 4xx/5xx 原因。
 *
 * 用法：node tools/replay-session-llm.mjs <session.v4.jsonl.zstd> [--dry]
 *       需要环境变量 DS_KEY（DeepSeek key）
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

const file = process.argv[2];
const dry = process.argv.includes('--dry');
if (!file) { console.error('用法: node tools/replay-session-llm.mjs <session.v4.jsonl.zstd> [--dry]'); process.exit(2); }

// ── 1. 逐帧解压
const all = fs.readFileSync(file);
const chunks = [];
let off = 0;
while (off < all.length - 4) {
  if (!(all[off] === 0x28 && all[off + 1] === 0xB5 && all[off + 2] === 0x2F && all[off + 3] === 0xFD)) { off++; continue; }
  try { chunks.push(zlib.zstdDecompressSync(all.subarray(off)).toString('utf8')); off++; } catch { off++; }
}
const lines = chunks.join('').split('\n').filter(Boolean);

// ── 2. 找最后一次 compaction/end 与最后一次 request/header
let ci = -1, hi = -1;
lines.forEach((l, i) => {
  if (l.includes('compaction/end')) ci = i;
  if (l.includes('"request/header"')) hi = i;
});
if (hi < 0) { console.error('日志里没有 request/header'); process.exit(2); }

const header = JSON.parse(lines[hi]).data.header;
const tools = header.tools || [];

// ── 3. 组装 messages（只要压缩之后的）
const messages = [];
const idMap = new Map(); // tool call id → ok
for (let i = Math.max(0, ci + 1); i < lines.length; i++) {
  let j; try { j = JSON.parse(lines[i]); } catch { continue; }
  const d = j.data || {};
  const m = d.message;
  if (!m) continue;

  if (j.type === 'user/message') {
    if (typeof m.content === 'string') messages.push({ role: 'user', content: m.content });
    else if (Array.isArray(m.content)) {
      const text = m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      if (text) messages.push({ role: 'user', content: text });
    }
    continue;
  }

  if (j.type === 'assistant/message') {
    const parts = Array.isArray(m.content) ? m.content : [];
    const text = parts.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const calls = parts.filter((c) => c.type === 'tool-call' || c.type === 'tool_use');
    const reasoning = parts.filter((c) => c.type === 'reasoning').map((c) => c.text).join('\n');
    const msg = { role: 'assistant', content: text || null };
    if (reasoning) msg.reasoning_content = reasoning;
    if (calls.length) {
      msg.tool_calls = calls.map((c) => ({
        id: c.id || c.toolCallId,
        type: 'function',
        function: { name: c.name || c.toolName, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) },
      }));
      for (const c of calls) idMap.set(c.id || c.toolCallId, true);
    }
    if (text || calls.length) messages.push(msg);
    continue;
  }

  if (j.type === 'tool/result') {
    const id = m.toolCallId || m.tool_call_id || m.id;
    let out = '';
    if (typeof m.content === 'string') out = m.content;
    else if (Array.isArray(m.content)) out = m.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
    else if (m.result !== undefined) out = typeof m.result === 'string' ? m.result : JSON.stringify(m.result);
    messages.push({ role: 'tool', tool_call_id: id, content: out.slice(0, 200000) });
  }
}

// 只保留有 tool_calls 的 assistant 后紧跟的 tool 消息（避免孤儿导致 400 干扰判断）
const cleaned = [];
for (let i = 0; i < messages.length; i++) {
  const m = messages[i];
  if (m.role === 'tool') {
    let k = i - 1, found = false;
    while (k >= 0 && messages[k].role === 'tool') k--;
    if (k >= 0 && messages[k].tool_calls?.some((t) => t.id === m.tool_call_id)) found = true;
    if (!found) continue;
  }
  cleaned.push(m);
}

// header 里的 tools 可能是内部格式，转成 OpenAI function 格式
const toolsOut = tools.map((t) => {
  if (t && t.type === 'function') return t;
  const name = t.name || t.function?.name;
  const description = t.description || t.function?.description || '';
  const parameters = t.parameters || t.input_schema || t.function?.parameters || { type: 'object', properties: {} };
  return { type: 'function', function: { name, description, parameters } };
});

const payload = {
  model: header.config.model,
  messages: cleaned,
  tools: toolsOut,
  max_tokens: 256,
  stream: false,
};

const bytes = Buffer.byteLength(JSON.stringify(payload));
console.log(`压缩后消息 ${cleaned.length} 条 · 工具 ${tools.length} 个 · 请求体 ${(bytes / 1048576).toFixed(2)} MB`);
console.log(`model=${header.config.model} provider=${header.config.provider} effort=${header.config.reasoningEffort}`);

if (dry) {
  fs.writeFileSync('debug_logs/replay-payload.json', JSON.stringify(payload, null, 1));
  console.log('已写出 debug_logs/replay-payload.json（未发送）');
  process.exit(0);
}

const key = process.env.DS_KEY;
if (!key) { console.error('缺 DS_KEY'); process.exit(2); }

const t0 = Date.now();
const res = await fetch('https://api.deepseek.com/v1/chat/completions', {
  method: 'POST',
  headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});
const text = await res.text();
console.log(`HTTP ${res.status}  用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(text.slice(0, 1200));
