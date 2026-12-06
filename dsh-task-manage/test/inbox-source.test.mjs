/**
 * dsh-task-manage · 注入消息形状回归测试
 *
 * 事故（2026-12-04）：wakeMember() 往别人会话里 steer 了一条
 *   { role: 'user', content: [...] }  —— 没有 source
 * v4 会话格式要求每条 message 都有"producer-owned source kind"，
 * 缺了会让整份 session.v4.jsonl.zstd 校验失败 → 会话打不开（对话空白 / 轨迹卡住）。
 * 受害会话：3 个 Worker + 1 个管理员（管理员是被 notifyManager 打中的）。
 *
 * 本测试就是钉死这一点：任何插进会话的消息都必须带合法 source。
 */
import { _internals } from '../index.js';

const { buildInboxMessage } = _internals;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${label}`); }
  else { fail++; console.log(`  FAIL ${label} ${extra}`); }
};

/** 与 dsh-session-format-v3-to-v4 的 source() 判定保持一致 */
const validSource = (m) => {
  const s = m && m.source;
  return s !== null && typeof s === 'object' && !Array.isArray(s)
    && typeof s.kind === 'string' && s.kind.length > 0 && s.kind !== 'plugin';
};

// ① keepAlive 戳的那句话
{
  const text = '【系统】任务 task-abc 仍在进行，请用 task_status 推进或用 task_board 留言；完成后调 report_ack。';
  const m = buildInboxMessage('session-task-manage', text);
  check('有 id', typeof m.id === 'string' && m.id.length > 0);
  check('role 为 user（v4 只认 user/assistant/system/tool/developer）', m.role === 'user');
  check('content 是数组且带 text', Array.isArray(m.content) && m.content[0]?.type === 'text' && m.content[0].text === text);
  check('source 合法（kind 非空且不是 "plugin"）', validSource(m), JSON.stringify(m.source));
  check('source.kind 是 agent-message', m.source?.kind === 'agent-message', JSON.stringify(m.source));
  check('source 带 senderSessionId', typeof m.source?.senderSessionId === 'string' && m.source.senderSessionId.length > 0);
}

// ② notifyManager 那句（打中管理员的就是它）
{
  const m = buildInboxMessage('session-task-manage', '任务task-abc：运行中→已停止 by manager');
  check('状态通知也带合法 source', validSource(m), JSON.stringify(m.source));
}

// ③ 空文本也不能产生非法消息
{
  const m = buildInboxMessage('session-x', '');
  check('空文本仍合法', validSource(m) && Array.isArray(m.content));
}

// ④ 每次调用 id 唯一（避免投影里出现重复 id）
{
  const a = buildInboxMessage('s', 'x');
  const b = buildInboxMessage('s', 'x');
  check('id 不重复', a.id !== b.id);
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;
