/**
 * dsh-session-settings · 设置文件层（纯逻辑，无 Cordis、无 UI）
 * ======================================================================
 * 从 dsh-admin-gate 的「会话设置」拆出来的读写逻辑，行为与原实现一致：
 *
 *   存盘：<DSH_HOME>/session-settings/<sessionId>.json   ← 只存"用户覆盖的键"
 *        <DSH_HOME>/session-settings/_defaults.json      ← 新会话默认值
 *
 * 为什么要分开存：
 *   · 会话文件只放覆盖项 ⇒ "没覆盖就跟随默认"这一语义才成立；
 *   · 若把默认值一起写进会话文件，第一次保存就把当时的值固化下来，之后永远
 *     不会再跟随默认值（这是原实现注释里明确记录的坑）。
 *
 * 所有函数都显式接收 home 目录，方便测试直接指向临时目录，不依赖进程环境。
 */

import fs from 'node:fs';
import path from 'node:path';

export const IDENTITIES = ['manager', 'approver', 'worker', 'other'];

/** 缺省值（与 admin-gate 保持一致；改这里等于改所有未覆盖会话的显示）。 */
export const DEFAULTS = Object.freeze({
  identity: 'worker',
  identityPrompt: '',
  maxToolCallsPerStep: 0,
  subagentModels: [],
  maxSubagents: 3,
});

/** 设置文件目录。 */
export function settingsDir(home) {
  return path.join(home, 'session-settings');
}

/**
 * 规范化会话 id：接受 `session-<uuid>` 或裸 uuid，统一成小写带前缀形式。
 * 不接受任何其它形状（路径穿越 / 空串 / 带斜杠一律拒绝）。
 */
export function normalizeSessionId(input) {
  const raw = String(input || '').trim();
  if (/^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return raw.toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return `session-${raw.toLowerCase()}`;
  return null;
}

/** 会话设置文件路径；sessionId 必须已规范化。 */
export function fileFor(home, sessionId) {
  return path.join(settingsDir(home), `${sessionId}.json`);
}

/** 新会话默认值文件。 */
export function defaultsFile(home) {
  return path.join(settingsDir(home), '_defaults.json');
}

function readJsonObject(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 只读"用户覆盖的键"；文件不存在 / 坏掉都返回 {}（不抛）。 */
export function readOverrides(home, sessionId) {
  return readJsonObject(fileFor(home, sessionId));
}

/** 新会话默认值（缺省 + _defaults.json 覆盖）。 */
export function readDefaults(home) {
  return { ...DEFAULTS, ...readJsonObject(defaultsFile(home)) };
}

/** 覆盖 + 默认值的合并结果（给 UI 显示与对账用）。 */
export function readEffective(home, sessionId) {
  return { ...readDefaults(home), ...readOverrides(home, sessionId) };
}

/**
 * 写会话覆盖：只合并"这次提交的键"，并按 clearKeys 删键。
 * 刻意不读 readEffective 起手，否则会把默认值固化成会话值。
 */
export function writeOverrides(home, sessionId, patch, clearKeys = []) {
  const next = { ...readOverrides(home, sessionId), ...(patch || {}) };
  if (Array.isArray(clearKeys)) for (const key of clearKeys) delete next[key];
  fs.mkdirSync(settingsDir(home), { recursive: true });
  fs.writeFileSync(fileFor(home, sessionId), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/** 把一组值存成新会话默认值（与现有 _defaults.json 合并）。 */
export function writeDefaults(home, patch) {
  const next = { ...readDefaults(home), ...(patch || {}) };
  fs.mkdirSync(settingsDir(home), { recursive: true });
  fs.writeFileSync(defaultsFile(home), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/** 校验并归一化一份设置补丁；非法返回 {ok:false,error}。 */
export function validate(patch) {
  const p = patch || {};
  const out = {};
  if (p.identity !== undefined) {
    if (!IDENTITIES.includes(p.identity)) return { ok: false, error: `identity 只能是 ${IDENTITIES.join('/')}` };
    out.identity = p.identity;
  }
  if (p.identityPrompt !== undefined) {
    const s = String(p.identityPrompt ?? '');
    if (s.length > 4000) return { ok: false, error: '身份提示词超过 4000 字上限' };
    out.identityPrompt = s;
  }
  if (p.maxToolCallsPerStep !== undefined) {
    const n = Number(p.maxToolCallsPerStep);
    if (!Number.isFinite(n) || n < 0 || n > 1000) return { ok: false, error: '单步工具上限需在 0–1000' };
    out.maxToolCallsPerStep = Math.floor(n);
  }
  if (p.maxSubagents !== undefined) {
    const n = Number(p.maxSubagents);
    if (!Number.isFinite(n) || n < 1 || n > 10) return { ok: false, error: '子代理并发上限需在 1–10' };
    out.maxSubagents = Math.floor(n);
  }
  if (p.subagentModels !== undefined) {
    if (!Array.isArray(p.subagentModels) || p.subagentModels.some((x) => typeof x !== 'string' || !x.includes('/'))) {
      return { ok: false, error: 'subagentModels 必须是 "provider/model" 字符串数组' };
    }
    if (p.subagentModels.length > 32) return { ok: false, error: 'subagentModels 最多 32 条' };
    out.subagentModels = p.subagentModels;
  }
  return { ok: true, value: out };
}

/** 由一份会话设置算出注入文本；空提示词返回 ''（表示不注入）。 */
export function identityTextFromSettings(st) {
  const prompt = st && typeof st.identityPrompt === 'string' ? st.identityPrompt : '';
  if (prompt === '') return '';
  return `【会话设置·身份：${st.identity || 'worker'}】\n${prompt}`;
}

/**
 * 扫一遍设置目录，算出 sessionId → 身份文本（启动快照用）。
 * 只处理 `<uuid>.json`，跳过 `_defaults.json` 等以下划线开头的文件。
 */
export function buildIdentitySnapshot(home) {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync(settingsDir(home)).filter((n) => n.endsWith('.json') && !n.startsWith('_'));
  } catch {
    return out;
  }
  for (const name of names) {
    const sid = name.replace(/\.json$/, '');
    try {
      const text = identityTextFromSettings(readEffective(home, sid));
      if (text !== '') out.set(sid, text);
    } catch { /* 单个文件坏了不影响其它会话 */ }
  }
  return out;
}
