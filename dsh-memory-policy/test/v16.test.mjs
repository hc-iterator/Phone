/**
 * dsh-memory-policy 自测：V1.6 三档策略 + 块重载 + 墓碑收纳（记忆管理）
 * ======================================================================
 * 本文件覆盖用户验收要求 8 条：
 *   1. manager 档走墓碑（不是直接丢）
 *   2. worker 档直接丢过程、只留事实 + 经验两条
 *   3. 重载后回原位（recall → 下次整理回到原 index）
 *   4. 墓碑超限收纳成「更早查询，请调用 memory_query」
 *   5. 查询默认分页（10 条，只给索引）
 *   6. 未知身份回落 manager 档
 *   7. recall 超预算拒绝
 *   8. pinned 块不被换出
 * 另含 V1.2 原有行为的回归（投票折叠、agent-bus 不进墓碑等）。
 *
 * 跑法：node test/v16.test.mjs
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `memory-policy-v16-${Date.now()}`);
fs.mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;

const T = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS', name, extra); }
  else { fail++; console.log('FAIL', name, extra); }
};

// ── 1. manager 档走墓碑 ──────────────────────────────────────────────
{
  ok('1a manager → compress 档', T.policyFor('manager') === 'compress' && T.tierOf('manager') === 'manager');
  ok('1b approver → compress 档', T.policyFor('approver') === 'compress');
  ok('1c manager 阈值动作是压缩', T.decideAtThreshold('manager') === 'compress');

  const blocks = [
    { id: 'm1', text: '第一块的正文', source: 'agent' },
    { id: 'm2', text: '第二块的正文', source: 'agent' },
  ];
  const ev = T.evictBlocks(blocks, { limit: 20 });
  ok('1d manager 换出后留墓碑占位（不丢正文）', ev.blocks.every((b) => b.placeholder === true) && ev.tombstones.length === 2,
    JSON.stringify(ev.tombstones.map((t) => t.id)));
  ok('1e 正文存进 bodies 可回取', T.loadBody('m1') === '第一块的正文');
}

// ── 2. worker 直接丢 ─────────────────────────────────────────────────
{
  ok('2a worker → discard 档', T.policyFor('worker') === 'discard' && T.tierOf('worker') === 'worker');
  ok('2b tester → discard 档', T.policyFor('tester') === 'discard');
  ok('2c worker 阈值动作是丢弃', T.decideAtThreshold('worker') === 'discard');

  const blocks = Array.from({ length: 30 }, (_, i) => ({ id: 'w' + i, text: '过程第 ' + i + ' 步' }));
  const r = T.discardProcessForWorker(blocks, { fact: '构建成功，产物在 build/', lesson: '沙箱拦写入要先申请' });
  ok('2d 过程全部丢弃，只剩两条', r.kept.length === 2 && r.dropped === 30, JSON.stringify(r.kept));
  ok('2e 两条分别是事实与经验', r.kept[0].field === 'keyFacts' && r.kept[1].field === 'lessons');
  ok('2f 不留任何过程正文', !JSON.stringify(r.kept).includes('过程第'));
}

// ── 3. 重载后回原位 ──────────────────────────────────────────────────
{
  T.saveBlocks([]);
  const blocks = [
    { id: 'r0', text: 'A 块', source: 'agent' },
    { id: 'r1', text: 'B 块', source: 'agent' },
    { id: 'r2', text: 'C 块', source: 'agent' },
  ];
  const ev = T.evictBlocks(blocks, { limit: 20 });
  T.saveBlocks(ev.tombstones);
  ok('3a 换出后三块都在墓碑里', T.loadBlocks().length === 3);

  // 只打捞中间那块
  const got = T.recallBlock('r1');
  ok('3b recall 拿到正文与原位', got.text === 'B 块' && got.index === 1, JSON.stringify(got));

  const re = T.reorganizeBlocks(T.loadBlocks());
  ok('3c 被打捞的块回原位', re.blocks.length === 1 && re.blocks[0].index === 1 && re.blocks[0].text === 'B 块',
    JSON.stringify(re.blocks));
  ok('3d 没被打捞的块被清掉', re.dropped.includes('r0') && re.dropped.includes('r2'));
  ok('3e 恢复记录里带原位', re.restored.length === 1 && re.restored[0].index === 1);
}

// ── 4. 墓碑超限收纳 ──────────────────────────────────────────────────
{
  const many = Array.from({ length: 25 }, (_, i) => T.tombstoneEntry({ id: 't' + i, text: '块 ' + i, source: 'agent' }));
  const out = T.condenseTombstones(many, 20);
  ok('4a 收纳后条数 ≤ 上限', out.length <= 20, 'len=' + out.length);
  ok('4b 第一条是「更早查询，请调用 memory_query」',
    out[0].condensed === true && out[0].oneLine.includes('更早查询') && out[0].oneLine.includes('memory_query'), out[0].oneLine);
  ok('4c 收纳条数对得上', out[0].covered === 25 - Math.floor(20 / 2), 'covered=' + out[0].covered);

  // 二次收纳要累加覆盖数，不能把旧账丢掉
  const again = T.condenseTombstones(Array.from({ length: 25 }, () => T.tombstoneEntry({ text: 'x' })), 10);
  const twice = T.condenseTombstones([...again, ...Array.from({ length: 15 }, () => T.tombstoneEntry({ text: 'y' }))], 10);
  ok('4d 二次收纳累加 covered', twice[0].covered >= out[0].covered, 'covered=' + twice[0].covered);
}

// ── 5. 查询默认分页 ──────────────────────────────────────────────────
{
  const list = Array.from({ length: 25 }, (_, i) => ({ id: 'p' + i, oneLine: '摘要' + i, tokens: 1 }));
  const p1 = T.paginate(list);
  ok('5a 默认每页 10 条', p1.size === 10 && p1.items.length === 10 && p1.total === 25 && p1.hasMore === true);
  ok('5b 第二页 hasMore 仍为真', T.paginate(list, 2).hasMore === true);
  ok('5c 第三页 5 条且没有更多', T.paginate(list, 3).items.length === 5 && T.paginate(list, 3).hasMore === false);
  ok('5d 每页上限 50', T.paginate(list, 1, 999).size === 50);
}

// ── 6. 未知身份回落 ──────────────────────────────────────────────────
{
  ok('6a 未知身份回落 compress', T.policyFor('root') === 'compress' && T.policyFor(undefined) === 'compress' && T.policyFor('') === 'compress');
  ok('6b 大小写不敏感', T.policyFor('MANAGER') === 'compress' && T.policyFor('Worker') === 'discard');
  ok('6c 拼错的身份也算未知', T.policyFor('workr') === 'compress');
}

// ── 7. recall 超预算拒绝 ─────────────────────────────────────────────
{
  const big = '很长的正文。'.repeat(400); // 约 2400 token
  T.saveBody('big-block', big);
  const handlers = new Map();
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'on') return (n, fn) => { handlers.set(n, fn); return () => {}; };
      if (prop === 'effect') return (fn) => { fn(); return () => {}; };
      if (prop === 'get') return () => undefined;
      if (prop === 'tools') return { register: (def) => { handlers.set(def.name, def); return () => {}; } };
      return undefined;
    },
  });
  T.apply(ctx, { recallMaxTokens: 400 });
  const recall = handlers.get('memory_recall');
  const r = await recall.execute({ id: 'big-block' }, {});
  ok('7a 超预算被拒', r.ok === false && r.tokens > 400, JSON.stringify(r).slice(0, 120));
  ok('7b 拒绝信息说明原因', r.text.includes('超过单次预算') && r.text.includes('拒绝'), r.text);

  T.saveBody('small-block', '短正文');
  const s = await recall.execute({ id: 'small-block' }, {});
  ok('7c 预算内照常返回', s.ok === true && s.body === '短正文');
}

// ── 8. pinned 不换出 ────────────────────────────────────────────────
{
  const blocks = [
    { id: 'pin1', text: '不许换出的块', source: 'agent', pinned: true },
    { id: 'free1', text: '可以换出的块', source: 'agent' },
  ];
  const ev = T.evictBlocks(blocks, { limit: 20 });
  const pinnedKept = ev.blocks.find((b) => b.id === 'pin1');
  const freeKept = ev.blocks.find((b) => b.id === 'free1');
  ok('8a pinned 块原样留下', Boolean(pinnedKept) && !pinnedKept.placeholder && pinnedKept.text === '不许换出的块');
  ok('8b 普通块被换出成墓碑', Boolean(freeKept) && freeKept.placeholder === true);
  ok('8c pinned 不进墓碑', !ev.tombstones.some((t) => t.id === 'pin1'));
  ok('8d 换出的正文没被覆盖', T.loadBody('free1') === '可以换出的块');
}

// ── 回归：V1.2 原有行为 ──────────────────────────────────────────────
{
  const votes = [{ id: 'v1', kind: 'vote', text: '重启？' }, { id: 'v2', kind: 'vote', text: '另一条' }];
  ok('9a 只有投票的会话折叠成一条', T.normalizeSession(votes).length === 1 && T.normalizeSession(votes)[0].text === 'xxx投票');
  ok('9b agent_bus 不进墓碑', T.normalizeBlock({ id: 'b', source: 'agent-bus', text: 'x' }).tombstone === false);
  ok('9c userinput 不进墓碑', T.normalizeBlock({ id: 'u', source: 'userinput', text: 'x' }).tombstone === false);
  ok('9d 普通块进墓碑', T.normalizeBlock({ id: 'n', source: 'agent', text: 'x' }).tombstone === true);
  ok('9e 估算 token 正常', T.estimateTokens('中文四个字') === 5 && T.estimateTokens('') === 0);
}

// 无 sessionSettings 服务时不崩
{
  let threw = '';
  try {
    const ctx = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'on') return () => () => {};
        if (prop === 'effect') return (fn) => { try { fn(); } catch { /* ignore */ } return () => {}; };
        if (prop === 'get') return () => undefined;
        if (prop === 'tools') return { register: () => () => {} };
        return undefined;
      },
    });
    T.apply(ctx, {});
  } catch (e) { threw = String(e && e.message); }
  ok('10 无 sessionSettings 不崩', threw === '', threw);
}

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
