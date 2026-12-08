/** lib/cards.js 自测：建卡/找卡/读卡/删卡/改卡/聊天 + id 规则（高2位计数器+低2位自由栈） */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as C from '../lib/cards.js';
import { readTasks } from '../lib/store.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-'));

// ① 建卡
const a = await C.createCard({ home: HOME, name: '转写A', content: '把 P01 转成文字' });
check('① 建卡成功', a.ok === true && C.CARD_ID_RE.test(a.cardid), JSON.stringify(a));
check('① cardid 是 4 位十六进制', /^[0-9a-f]{4}$/.test(a.cardid), a.cardid);

// ② 重名拒
const b = await C.createCard({ home: HOME, name: '转写A', content: 'x' });
check('② 重名被拒', b.ok === false && b.code === 'name_taken', JSON.stringify(b));

// ③ id 规则：第二张 = 高2位+1，低2位 00
const c = await C.createCard({ home: HOME, name: '转写B', content: 'P02' });
check('③ 第二张计数器前进', c.ok === true && parseInt(c.cardid.slice(0, 2), 16) === parseInt(a.cardid.slice(0, 2), 16) + 1, `${a.cardid} → ${c.cardid}`);

// ④ find：name / 正则 / 内容
const f1 = C.findCards({ home: HOME, name: '转写A' });
check('④ 按 name 找到 1 张', f1.ok === true && f1.total === 1 && f1.items[0].cardid === a.cardid, JSON.stringify(f1.total));
const f2 = C.findCards({ home: HOME, nameRe: '^转写' });
check('④ 正则找到 2 张', f2.total === 2, String(f2.total));
const f3 = C.findCards({ home: HOME, content: 'P02' });
check('④ 按内容找到转写B', f3.total === 1 && f3.items[0].name === '转写B', JSON.stringify(f3.items));
check('④ 返回 cardid+name', f3.items.every((x) => x.cardid && x.name));

// ⑤ read：按 cardid / 按 name
const r1 = C.readCard({ home: HOME, cardid: a.cardid });
check('⑤ 按 cardid 读', r1.ok === true && r1.card.name === '转写A', JSON.stringify(r1).slice(0, 120));
const r2 = C.readCard({ home: HOME, name: '转写B' });
check('⑤ 按 name 读', r2.ok === true && r2.cardid === c.cardid);

// ⑥ Worker 语义：绑了卡就只返回自己的卡（传别人的也无效）
await new Promise((r) => setTimeout(r, 5));
const storeFile = path.join(HOME, 'dsh-task-manage', 'tasks.json');
const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
raw.tasks[c.cardid].boundSession = 'session-worker-1';
fs.writeFileSync(storeFile, JSON.stringify(raw, null, 2), 'utf8');
const r3 = C.readCard({ home: HOME, cardid: a.cardid, actor: 'session-worker-1' });
check('⑥ Worker 只拿到自己的卡', r3.ok === true && r3.self === true && r3.cardid === c.cardid, JSON.stringify(r3).slice(0, 140));

// ⑦ update：字段白名单
const u1 = await C.updateCard({ home: HOME, cardid: a.cardid, fields: { content: '改过的内容', 乱写: 1 } });
check('⑦ 改卡成功且只改白名单字段', u1.ok === true && u1.changed.includes('content') && !u1.changed.includes('乱写'), JSON.stringify(u1));
const u2 = await C.updateCard({ home: HOME, cardid: a.cardid, fields: { 乱写: 1 } });
check('⑦ 无可改字段时拒绝', u2.ok === false && u2.code === 'nothing_to_update', JSON.stringify(u2));

// ⑧ 聊天 push / read
const cp = await C.chatPush({ home: HOME, cardid: a.cardid, text: '第一条', by: 'session-w' });
check('⑧ push 成功', cp.ok === true && cp.count === 1, JSON.stringify(cp));
await C.chatPush({ home: HOME, cardid: a.cardid, text: '第二条' });
const cr0 = C.chatRead({ home: HOME, cardid: a.cardid });
check('⑧ 不填 limit 只给总数', cr0.ok === true && cr0.total === 2 && cr0.items.length === 0, JSON.stringify(cr0));
const cr1 = C.chatRead({ home: HOME, cardid: a.cardid, limit: 1 });
check('⑧ 填 limit 返回最后 N 条', cr1.items.length === 1 && cr1.items[0].text === '第二条', JSON.stringify(cr1.items));

// ⑨ delete：删卡并把低 2 位还给自由栈
const before = parseInt(a.cardid.slice(2), 16);
const d1 = await C.deleteCard({ home: HOME, cardid: a.cardid });
check('⑨ 删卡成功', d1.ok === true && d1.cardid === a.cardid, JSON.stringify(d1));
const metaFile = path.join(HOME, 'dsh-task-manage', 'card-meta.json');
const raw2 = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
check('⑨ 自由栈收到了释放的槽', (raw2.freeSlots || []).includes(before), JSON.stringify(raw2));
const nxt = await C.createCard({ home: HOME, name: '转写C', content: 'x' });
check('⑨ 下一张复用了释放的槽', nxt.ok === true && nxt.cardid !== c.cardid && nxt.cardid !== a.cardid, `${nxt.cardid}`);

// ⑩ 找不到 / 删不存在的卡
check('⑩ 读不存在的卡 ⇒ not_found', C.readCard({ home: HOME, cardid: 'ffff' }).code === 'not_found');
check('⑩ 删不存在的卡 ⇒ not_found', (await C.deleteCard({ home: HOME, name: '不存在' })).code === 'not_found');

// ⑪ 卡库只有一份（复用 store.js）
const all = readTasks({ home: HOME });
check('⑪ 卡都写在同一个 store 里', Object.keys(all).length === 2 && Object.values(all).every((x) => x.name), JSON.stringify(Object.keys(all)));

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
