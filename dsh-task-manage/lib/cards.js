/**
 * dsh-task-manage · lib/cards.js
 * ============================================================================
 * 第二章「任务卡组」：建卡 / 找卡 / 读卡 / 删卡 / 改卡 + 卡内聊天。
 *
 * 手稿 P03 口径：
 *   create★ name、内容 → cardid
 *   find★   name / time / 正则 / 内容 → cardid + name
 *   read    name / cardid（Worker 不填也行，填什么都返回自己的卡）
 *   delete★ name / cardid
 *   update★☆ name / cardid + 字段 + 值（PM 接口）
 *   聊天列表 read [条目]（不填只给总数）/ push [内容]
 *
 * 复用：**卡库就是 lib/store.js 的那个库**（store.tasks），不另起第二个库。
 * id 规则（沿用第一章）：4 位十六进制 = 高 2 位计数器 + 低 2 位自由栈。
 *   计数器：0001、0002…；释放出来的低 2 位进自由栈，下次优先复用。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { updateStore, readTasks, storePath, storeDir } from './store.js';

export const CARD_ID_RE = /^[0-9a-f]{4}$/;

/** 卡库里允许改的字段（其它字段一律忽略，避免乱塞） */
export const CARD_FIELDS = ['name', 'content', 'category', 'urgency', 'status', 'goal', 'steps', 'checks'];

const DEFAULT_META = () => ({ counter: 0, freeSlots: [] });

/** meta 侧文件（updateStore 重建 draft，未知键会被丢弃，所以计数器单独存） */
export function metaPath(home) {
  return path.join(storeDir(home), 'card-meta.json');
}
export function readMeta(home) {
  try {
    const j = JSON.parse(fs.readFileSync(metaPath(home), 'utf8'));
    if (j && Number.isInteger(j.counter) && Array.isArray(j.freeSlots)) {
      return { counter: j.counter, freeSlots: j.freeSlots.filter((n) => Number.isInteger(n) && n >= 0 && n <= 0xff) };
    }
  } catch { /* 不存在或坏文件都当全新 */ }
  return DEFAULT_META();
}
export function writeMeta(home, meta) {
  try {
    fs.mkdirSync(storeDir(home), { recursive: true });
    const file = metaPath(home);
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/** 取（必要时初始化）meta；store 里的 meta 不合法就当全新的 */
export function metaOf(store) {
  const m = store && store.meta;
  if (!m || typeof m !== 'object' || !Number.isInteger(m.counter) || !Array.isArray(m.freeSlots)) return DEFAULT_META();
  return { counter: m.counter, freeSlots: m.freeSlots.filter((n) => Number.isInteger(n) && n >= 0 && n <= 0xff) };
}

/**
 * 分配一个 cardid：高 2 位=计数器，低 2 位=自由栈弹出的槽。
 * 自由栈空时低 2 位用 0x00（即"计数器 1 → 0100"）。
 */
export function allocateId(meta, taken) {
  const m = { counter: meta.counter, freeSlots: [...meta.freeSlots] };
  const isTaken = (id) => Boolean(taken && taken[id]);
  for (let i = 0; i < 0x10000; i += 1) {
    let high;
    let low;
    if (m.freeSlots.length > 0) {
      high = m.counter;
      low = m.freeSlots.shift();
    } else {
      high = m.counter;
      low = 0;
    }
    if (high > 0xff) {
      // 高字节用尽：允许自由栈继续兜底，否则真的没号了
      if (m.freeSlots.length === 0) return { ok: false, code: 'id_exhausted', error: 'cardid 已用尽（高 2 位 00–ff）' };
      continue;
    }
    const id = high.toString(16).padStart(2, '0') + low.toString(16).padStart(2, '0');
    if (m.freeSlots.length === 0) m.counter = high + 1;   // 只要动过计数器就前进一格
    if (!isTaken(id)) return { ok: true, id, meta: m };
  }
  return { ok: false, code: 'id_exhausted', error: 'cardid 已用尽' };
}

/** 释放一个 id 的低 2 位回自由栈（delete 时调用） */
export function releaseId(meta, id) {
  const m = { counter: meta.counter, freeSlots: [...meta.freeSlots] };
  const low = parseInt(String(id).slice(2), 16);
  if (Number.isInteger(low) && !m.freeSlots.includes(low) && m.freeSlots.length < 256) m.freeSlots.push(low);
  return m;
}

/** 按 name 或 cardid 定位；返回 {id, card} 或 null */
export function locate(tasks, { name, cardid } = {}) {
  const all = Object.entries(tasks || {});
  if (cardid) {
    const c = tasks[String(cardid)];
    return c ? { id: String(cardid), card: c } : null;
  }
  if (name) {
    const hit = all.find(([, c]) => c && c.name === String(name));
    if (hit) return { id: hit[0], card: hit[1] };
  }
  return null;
}

/** create：建卡 */
export async function createCard({ home, name, content = '', now = Date.now() } = {}) {
  const nm = String(name || '').trim();
  if (!nm) return { ok: false, code: 'bad_name', error: 'name 不能为空' };
  const out = await updateStore((draft) => {
    draft.tasks = draft.tasks || {};
    const dup = Object.values(draft.tasks).find((c) => c && c.name === nm);
    if (dup) return null;                       // null ⇒ 不写盘，交给下面报重名
    const meta = readMeta(home);
    const alloc = allocateId(meta, draft.tasks);
    if (!alloc.ok) return null;
    writeMeta(home, alloc.meta);
    draft.tasks[alloc.id] = {
      id: alloc.id, name: nm, content: String(content || ''),
      createdAt: now, updatedAt: now, chat: [],
    };
    draft.lastCreatedId = alloc.id;
    return draft;
  }, { home, now });

  const id = out.store && out.store.lastCreatedId;
  if (!out.changed || !id) {
    const dup = Object.values(readTasks({ home, now })).find((c) => c && c.name === nm);
    if (dup) return { ok: false, code: 'name_taken', error: `已有同名卡：${nm}（cardid=${dup.id}）` };
    return { ok: false, code: 'create_failed', error: '建卡失败（未写盘）' };
  }
  return { ok: true, cardid: id, name: nm };
}

/** find：name / 正则 / 内容 / time 过滤 */
export function findCards({ home, name, nameRe, content, time, limit = 50, now = Date.now() } = {}) {
  const tasks = readTasks({ home, now });
  let re = null;
  if (nameRe) { try { re = new RegExp(String(nameRe)); } catch { return { ok: false, code: 'bad_regex', error: `正则非法：${nameRe}` }; } }
  const kw = content ? String(content) : null;
  const minTime = time === undefined || time === null ? null : Number(time);
  const rows = Object.entries(tasks).filter(([, c]) => {
    if (!c) return false;
    if (name && c.name !== String(name)) return false;
    if (re && !re.test(String(c.name))) return false;
    if (kw && !String(c.content || '').includes(kw)) return false;
    if (minTime !== null && !(Number(c.updatedAt || c.createdAt || 0) >= minTime)) return false;
    return true;
  }).sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));

  const page = rows.slice(0, Math.max(1, Math.min(Number(limit) || 50, 500)));
  return { ok: true, total: rows.length, items: page.map(([id, c]) => ({ cardid: id, name: c.name, content: String(c.content || '').slice(0, 80) })) };
}

/**
 * read：按 name / cardid 读一张卡。
 * Worker 语义：如果给了 actor，且 actor 名下绑着一张卡，则**无视传入参数**返回那张（手稿要求）。
 */
export function readCard({ home, name, cardid, actor, now = Date.now() } = {}) {
  const tasks = readTasks({ home, now });
  if (actor) {
    const mine = Object.entries(tasks).find(([, c]) => c && c.boundSession === String(actor));
    if (mine) return { ok: true, self: true, cardid: mine[0], card: mine[1] };
  }
  const hit = locate(tasks, { name, cardid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这张卡（name/cardid 都不匹配）' };
  return { ok: true, self: false, cardid: hit.id, card: hit.card };
}

/** delete：删卡，并把低 2 位还回自由栈 */
export async function deleteCard({ home, name, cardid, now = Date.now() } = {}) {
  const tasks = readTasks({ home, now });
  const hit = locate(tasks, { name, cardid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这张卡（name/cardid 都不匹配）' };
  const out = await updateStore((draft) => {
    delete draft.tasks[hit.id];
    writeMeta(home, releaseId(readMeta(home), hit.id));
    draft.lastDeletedId = hit.id;
    return draft;
  }, { home, now });
  return { ok: true, cardid: hit.id, name: hit.card.name, changed: out.changed };
}

/** update：改字段（权限在工具层判，这里只认字段白名单） */
export async function updateCard({ home, name, cardid, fields = {}, now = Date.now() } = {}) {
  const tasks = readTasks({ home, now });
  const hit = locate(tasks, { name, cardid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这张卡（name/cardid 都不匹配）' };
  const patch = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (!CARD_FIELDS.includes(k)) continue;
    patch[k] = typeof v === 'string' ? v : v;
  }
  if (Object.keys(patch).length === 0) return { ok: false, code: 'nothing_to_update', error: `没有可改字段（允许：${CARD_FIELDS.join('/')}）` };

  const out = await updateStore((draft) => {
    const card = draft.tasks[hit.id];
    if (!card) return null;
    Object.assign(card, patch);
    card.updatedAt = now;
    draft.lastUpdatedId = hit.id;
    return draft;
  }, { home, now });
  if (!out.changed) return { ok: false, code: 'not_found', error: '卡在写盘前消失了' };
  return { ok: true, cardid: hit.id, changed: Object.keys(patch) };
}

/** 聊天 push：往卡里加一条 */
export async function chatPush({ home, name, cardid, text, by = '', now = Date.now() } = {}) {
  const body = String(text || '').trim();
  if (!body) return { ok: false, code: 'bad_text', error: '聊天内容不能为空' };
  const tasks = readTasks({ home, now });
  const hit = locate(tasks, { name, cardid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这张卡（name/cardid 都不匹配）' };
  await updateStore((draft) => {
    const card = draft.tasks[hit.id];
    if (!card) return null;
    card.chat = Array.isArray(card.chat) ? card.chat : [];
    card.chat.push({ at: now, by: String(by || ''), text: body.slice(0, 2000) });
    card.updatedAt = now;
    return draft;
  }, { home, now });
  return { ok: true, cardid: hit.id, count: (hit.card.chat || []).length + 1 };
}

/** 聊天 read：不填 limit 只给总数；填了就返回最后 limit 条 */
export function chatRead({ home, name, cardid, limit, now = Date.now() } = {}) {
  const tasks = readTasks({ home, now });
  const hit = locate(tasks, { name, cardid });
  if (!hit) return { ok: false, code: 'not_found', error: '找不到这张卡（name/cardid 都不匹配）' };
  const all = Array.isArray(hit.card.chat) ? hit.card.chat : [];
  if (limit === undefined || limit === null) return { ok: true, total: all.length, items: [] };
  const n = Math.max(1, Math.min(Number(limit) || 10, 200));
  return { ok: true, total: all.length, items: all.slice(-n) };
}

export { storePath };
