/**
 * tokenMeter 服务的内容估算
 * ===========================================================================
 * 目的：官方 pruner 插件要 `ctx.tokenMeter.estimateMessage(message)` 才能启用
 *       （它用这个数算"被裁落的 token"）。本文件只做粗估，不改任何计量/计价。
 *
 * 口径（用户 2026-12-09 定）：
 *   · 中文按 1.5 字/token；英文/其它按 4 字符/token；
 *   · 能复用 lib/meter.js 的 ESTIMATE.charsToTokens 就复用，避免两套口径。
 *
 * 接受三种输入：
 *   1) 字符串
 *   2) 单条消息 { role, content }，content 可以是字符串或内容块数组
 *   3) 消息数组（逐条累加）
 */
import { ESTIMATE } from './meter.js';

/** 英文密度：4 字符 ≈ 1 token。 */
export const CHARS_PER_TOKEN = 4;
/** 每条消息的角色/框架开销（与官方 estimate.js 的 ROLE_OVERHEAD 取同值）。 */
export const ROLE_OVERHEAD = 4;
/** 每个内容块的结构开销（JSON 引号、type 字段等）。 */
export const BLOCK_OVERHEAD = 4;

/** 纯文本估算：中文 1.5 字/token，其它 4 字符/token。 */
export function estimateText(text) {
  return ESTIMATE.charsToTokens(text);
}

/** 单个内容块估算。认得的块精确算，认不得的按 JSON 结构粗算（保守，不低估）。 */
export function estimateBlock(block) {
  if (block === null || block === undefined) return 0;
  if (typeof block === 'string') return estimateText(block);
  const type = block.type;
  switch (type) {
    case 'text':
    case 'reasoning':
      return estimateText(block.text) + BLOCK_OVERHEAD;
    case 'tool-call':
      return estimateText(block.name) + estimateText(block.arguments) + BLOCK_OVERHEAD;
    case 'tool-result': {
      const inner = block.content;
      if (Array.isArray(inner)) return inner.reduce((n, b) => n + estimateBlock(b), 0) + BLOCK_OVERHEAD;
      return estimateText(inner) + BLOCK_OVERHEAD;
    }
    default:
      try { return Math.ceil(JSON.stringify(block).length / CHARS_PER_TOKEN) + BLOCK_OVERHEAD; }
      catch { return BLOCK_OVERHEAD; }
  }
}

/** 单条消息估算：{ role, content }。content 可能是字符串，也可能是块数组。 */
export function estimateOneMessage(message) {
  if (message === null || message === undefined) return 0;
  if (typeof message === 'string') return estimateText(message);
  const content = message.content;
  if (content === undefined || content === null) return ROLE_OVERHEAD;
  if (typeof content === 'string') return estimateText(content) + ROLE_OVERHEAD;
  if (Array.isArray(content)) return content.reduce((n, b) => n + estimateBlock(b), 0) + ROLE_OVERHEAD;
  return estimateBlock(content) + ROLE_OVERHEAD;
}

/**
 * 对外主入口（就是 pruner 调的那个）：
 *   接受字符串、单条消息、或消息数组；空输入返回 0，绝不抛。
 */
export function estimateMessage(message) {
  try {
    if (message === null || message === undefined) return 0;
    if (typeof message === 'string') return estimateText(message);
    if (Array.isArray(message)) {
      return message.reduce((n, m) => n + (Array.isArray(m) ? estimateMessage(m) : estimateOneMessage(m)), 0);
    }
    return estimateOneMessage(message);
  } catch {
    // 估算失败不能把调用方（pruner）带崩：返回 0 让它按"没有收益"处理。
    return 0;
  }
}

/** 直接算一批消息，等价于 estimateMessage(数组)。 */
export function estimateMessages(messages) {
  return Array.isArray(messages) ? estimateMessage(messages) : estimateMessage(messages);
}

/** 供 Cordis 注册的服务对象（名字必须是 tokenMeter，pruner 的 static inject 里写死了）。 */
export const tokenMeterService = {
  name: 'tokenMeter',
  estimateMessage,
  estimateMessages,
  estimateText,
  estimateBlock,
  estimateOneMessage,
};
