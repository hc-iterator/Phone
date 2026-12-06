/**
 * dsh-task-memory 换出/回填/触发 自测（P1）。
 *
 * 覆盖：
 *  1 换出后写墓碑（块ID/类型/token数/一行索引/原文指针）
 *  2 换出后注入文本只含墓碑索引，不含过程原文
 *  3 回填超预算被拒（400t）
 *  4 回填在预算内成功
 *  5 冷却：60s 内二次读回被拒，过冷却后可以
 *  6 pinned 卡不换出
 *  7 70% 触发换出
 *  8 80% 强制全部换出
 *  9 60% 只标候选、不换出
 * 10 换出后卡仍可读（recall 拿得到字段）
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `task-evict-${Date.now()}`);
fs.mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;

const T = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS', name, extra); }
  else { fail++; console.log('FAIL', name, extra); }
};

const SID = 'session-evict-test';

function card(id, { pinned = false, at = '2026-01-01T00:00:00.000Z', result = '结果' } = {}) {
  return {
    id, kind: 'task-card', level: 'L1', goal: '目标 ' + id,
    scope: '', sessionId: SID, parentId: null, childIds: [],
    status: 'closed', openedAt: at, closedAt: at,
    card: { result, lessons: ['教训 ' + id], keyFacts: ['事实 ' + id], openQuestions: [], pointers: [{ kind: 'raw', path: 'task-memory/raw/' + id + '.jsonl', lines: 3 }] },
    tokens: { card: 10 }, pinned, evicted: false,
  };
}

T.ensureDirs();

// 1. 换出写墓碑
{
  const c = card('tm-ev1', { result: 'ev1 结果正文' });
  T.saveCard(c);
  T.appendRaw('tm-ev1', { t: 'now', tool: 'pwsh', args: '{"command":"长命令正文"}' });
  const tomb = T.evictCard(c);
  ok('1a 墓碑字段齐全', tomb && tomb.kind === 'tombstone' && tomb.blockId === 'tm-ev1' && tomb.type === 'process' && typeof tomb.tokens === 'number' && !!tomb.oneLine && !!tomb.pointer, JSON.stringify(tomb));
  const idx = T.loadIndex().find((e) => e.id === 'tm-ev1');
  ok('1b 索引里是墓碑条目', idx && idx.kind === 'tombstone' && idx.pointer === 'task-memory/raw/tm-ev1.jsonl');
  ok('1c 卡被标记 evicted', T.loadCard('tm-ev1').evicted === true);
}

// 2. 换出后注入只含墓碑索引（一行摘要 ≤60 字，过程正文不进上下文）
{
  const longText = '这是一段很长的过程正文'.repeat(40);
  const c2 = card('tm-ev2', { result: longText });
  T.saveCard(c2);
  T.evictCard(c2);
  T.appendRaw('tm-ev2', { t: 'now', tool: 'pwsh', args: '{"command":"长命令正文"}' });

  const cards = [T.loadCard('tm-ev1'), T.loadCard('tm-ev2')].filter(Boolean);
  const block = T.renderBlock({ openTask: null, closedCards: cards, maxClosedCards: 5 });
  ok('2a 有墓碑章节', block.includes('墓碑') && block.includes('tm-ev1'), block.split('\n').slice(0, 3).join(' | '));
  ok('2b 不含过程原文', !block.includes('长命令正文') && !block.includes(longText), 'ok');
  const ev2Line = block.split('\n').find((l) => l.includes('tm-ev2')) || '';
  ok('2c 墓碑行只是索引（≤120 token）', ev2Line.length > 0 && T.estimateTokens(ev2Line) <= 120, ev2Line.length + ' 字符 / ' + T.estimateTokens(ev2Line) + 't');
}

// 3/4. 回填预算
{
  // 造一张很大的卡（结果 + 大量 raw），让读回超 400t
  const big = card('tm-big', { result: '很大的结果'.repeat(200) });
  T.saveCard(big);
  for (let i = 0; i < 40; i++) T.appendRaw('tm-big', { t: 'now', tool: 'pwsh', args: JSON.stringify({ command: 'cmd-' + i, note: 'x'.repeat(200) }) });
  T.resetRecallState();
  const over = T.recallWithBudget('tm-big', { rawLimit: 40, maxTokens: 400, cooldownSec: 60, now: 1000 });
  ok('3 超预算被拒', over.ok === false && /预算/.test(over.reason), over.reason);

  T.resetRecallState();
  const small = T.recallWithBudget('tm-ev1', { rawLimit: 0, maxTokens: 400, cooldownSec: 60, now: 2000 });
  ok('4 预算内成功', small.ok === true && small.tokens <= 400, 'tokens=' + (small.tokens || 0));
}

// 5. 冷却
{
  T.resetRecallState();
  const a = T.recallWithBudget('tm-ev1', { maxTokens: 400, cooldownSec: 60, now: 10_000 });
  const b = T.recallWithBudget('tm-ev1', { maxTokens: 400, cooldownSec: 60, now: 30_000 });
  const c = T.recallWithBudget('tm-ev1', { maxTokens: 400, cooldownSec: 60, now: 75_000 });
  ok('5a 首次可以', a.ok === true);
  ok('5b 60s 内被拒', b.ok === false && /冷却/.test(b.reason), b.reason);
  ok('5c 过冷却可以', c.ok === true);
}

// 6. pinned 不换出
{
  const p = card('tm-pin', { pinned: true });
  T.saveCard(p);
  const tomb = T.evictCard(p);
  ok('6a pinned 换出返回 null', tomb === null);
  ok('6b pinned 卡未被标记', T.loadCard('tm-pin').evicted !== true);

  const r = T.applyEvictionRatio(0.9);
  ok('6c 强制换出也不动 pinned', !r.evicted.includes('tm-pin'), r.evicted.join(','));
}

// 9. 60% 只标候选
{
  const cand = T.applyEvictionRatio(0.62);
  ok('9a 60% 是 candidate', cand.level === 'candidate' && cand.evicted.length === 0, cand.level);
  ok('9b triggerLevel 边界', T.triggerLevel(0.59) === 'none' && T.triggerLevel(0.6) === 'candidate' && T.triggerLevel(0.7) === 'evict' && T.triggerLevel(0.8) === 'force');
}

// 7/8. 70% 换出 / 80% 强制
{
  // 清场，造 5 张未 pin 未换出的卡
  for (const e of T.loadIndex()) T.removeFromIndex(e.id);
  for (let i = 0; i < 5; i++) T.saveCard(card('tm-x' + i, { at: '2026-01-0' + (i + 1) + 'T00:00:00.000Z' }));

  const ev = T.applyEvictionRatio(0.75);
  ok('7a 70% 触发换出', ev.level === 'evict' && ev.evicted.length > 0, 'evicted=' + ev.evicted.length);
  const leftVisible = T.listCards({ limit: 50 }).filter((c) => c.status === 'closed' && c.evicted !== true && !c.pinned);
  ok('7b 70% 只换出一部分', leftVisible.length > 0, 'left=' + leftVisible.length);

  const force = T.applyEvictionRatio(0.85);
  ok('8a 80% 强制全部换出', force.level === 'force');
  const left2 = T.listCards({ limit: 50 }).filter((c) => c.status === 'closed' && c.evicted !== true && !c.pinned);
  ok('8b 强制后没有可见的未 pin 卡', left2.length === 0, 'left=' + left2.length);
}

// 10. 换出后卡仍可读
{
  T.resetRecallState();
  const got = T.recallWithBudget('tm-ev1', { maxTokens: 400, cooldownSec: 60, now: 200_000 });
  ok('10 换出后仍可读回', got.ok === true && got.card.card.result === 'ev1 结果正文' && got.card.evicted === true, 'result=' + (got.card && got.card.card.result));
}

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
