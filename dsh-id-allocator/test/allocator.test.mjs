/** ID 分配器自测：可逆 / 防反推 / 盐双射 / 密码轮换 / 回绕 / 复杂度 */
import * as A from '../lib/allocator.js';

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };
const SEED = 0x7f3a1c2d;

// ① 编解码可逆
{
  const a = A.createAllocator({ seed: SEED });
  let bad = 0;
  for (let i = 0; i < 300; i += 1) {
    const x = a.next();
    const d = A.decodeId(SEED, x.id);
    if (d.counter !== x.counter || d.slot !== x.slot) bad += 1;
  }
  check('① 300 个 ID 全部可逆', bad === 0, String(bad));
}

// ② 盐：固定高 8 位时是 0..255 的双射
{
  const t = A.saltTable(SEED, 7);
  const set = new Set(t);
  check('② 盐表是 0..255 的置换（双射）', set.size === 256 && t.every((x) => x >= 0 && x <= 255), String(set.size));
  check('② 同输入两次取值一致', A.saltOf(SEED, 7, 33) === A.saltOf(SEED, 7, 33));
}

// ③ 盐：高 8 位变了，映射无规律跳变（整张表不同）
{
  const t1 = A.saltTable(SEED, 7);
  const t2 = A.saltTable(SEED, 8);
  let same = 0;
  for (let i = 0; i < 256; i += 1) if (t1[i] === t2[i]) same += 1;
  check('③ 高 8 位变 ⇒ 盐表整体跳变（完全相同处很少）', same < 10, String(same));
}

// ④ 连号 ID 看不出递增（防反推的核心外观）
{
  const a = A.createAllocator({ seed: SEED });
  const hex = [];
  for (let i = 0; i < 8; i += 1) hex.push(a.next().hex);
  // 高 8 位（计数器）每次 +1，是设计使然；密文与盐不应呈简单递增
  const salts = hex.map((h) => parseInt(h.slice(-2), 16));
  let mono = 0;
  for (let i = 1; i < salts.length; i += 1) if (salts[i] === salts[i - 1] + 1) mono += 1;
  check('④ 盐不是简单递增', mono === 0, JSON.stringify(salts));
  // 密文中段也不应全部等差
  const mids = hex.map((h) => parseInt(h.slice(2, 6), 16));
  let midMono = 0;
  for (let i = 1; i < mids.length; i += 1) if (mids[i] === mids[i - 1] + 1) midMono += 1;
  check('④ 密文中段不是简单等差', midMono < 3, JSON.stringify(mids));
}

// ⑤ 密码 FIFO：每 16 个编号换一次，16 个一轮
{
  const p0 = A.passwordFor(SEED, 0);
  const p15 = A.passwordFor(SEED, 15);
  const p16 = A.passwordFor(SEED, 16);
  check('⑤ 0 与 15 用同一个密码', p0 === p15, `${p0} ${p15}`);
  check('⑤ 16 换新密码', p16 !== p0, `${p0} → ${p16}`);
  check('⑤ 16×16 后回到同一密码（FIFO 长度 16）', A.passwordFor(SEED, 16 * 16) === p0, `${A.passwordFor(SEED, 256)} vs ${p0}`);
  const distinct = new Set(Array.from({ length: 16 }, (_, i) => A.passwordFor(SEED, i * 16)));
  check('⑤ 一轮 16 个密码互不相同', distinct.size === 16, String(distinct.size));
}

// ⑥ 计数器回绕：0..255 后回到 0，slot 继续递增
{
  const a = A.createAllocator({ seed: SEED, counter: 255, slotStart: 100 });
  const x = a.next();   // counter 255
  const y = a.next();   // counter 0
  check('⑥ 计数器回绕到 0', x.counter === 255 && y.counter === 0, `${x.counter} → ${y.counter}`);
  check('⑥ slot 仍递增', y.slot === 101, String(y.slot));
  check('⑥ 回绕后仍可解码', A.decodeId(SEED, y.id).counter === 0 && A.decodeId(SEED, y.id).slot === 101);
}

// ⑦ 16 位置换的置换性（无碰撞）
{
  const seen = new Set();
  let clash = 0;
  for (let x = 0; x < 2000; x += 1) {
    const y = A.cipher16(x, 0x5a3c);
    if (seen.has(y)) clash += 1;
    seen.add(y);
  }
  check('⑦ cipher16 在 2000 个输入上无碰撞（是置换）', clash === 0, String(clash));
  let bad = 0;
  for (let x = 0; x < 500; x += 1) {
    const c = A.cipher16(x, 0xa5f1);
    if (A.decipher16(c, 0xa5f1) !== x) bad += 1;
  }
  check('⑦ decipher16 能还原', bad === 0, String(bad));
}

// ⑧ 不同 seed 产出不同 ID（换密码即换全盘）
{
  const a = A.createAllocator({ seed: 1 });
  const b = A.createAllocator({ seed: 2 });
  check('⑧ 换 seed 后同一 (counter,slot) 的 ID 不同', a.next().id !== b.next().id);
}

// ⑨ 分配复杂度：常数级（1000 次分配耗时很低，且不随已有数量增长）
{
  const a = A.createAllocator({ seed: SEED });
  const t0 = Date.now();
  for (let i = 0; i < 1000; i += 1) a.next();
  const dt = Date.now() - t0;
  check('⑨ 1000 次分配 < 200ms（常数级）', dt < 200, `${dt}ms`);
}

// ⑩ hex 往返
{
  const id = 0x0a1b2c3d;
  check('⑩ idToHex 补零到 8 位', A.idToHex(id) === '0a1b2c3d', A.idToHex(id));
  check('⑩ hexToId 往返', A.hexToId(A.idToHex(id)) === id);
  check('⑩ 非法 hex 返回 null', A.hexToId('xyz') === null && A.hexToId('12') === null);
}

// ⑪ 盐的输入是「计数器高8 + 低8」两个参数（P26）
{
  const salt = A.saltOf(SEED, 3, 9);
  check('⑪ 盐由 (高8, 低8) 两个输入决定', typeof salt === 'number' && salt >= 0 && salt <= 255);
  check('⑪ 两个输入任一改动盐都会变', A.saltOf(SEED, 3, 9) !== A.saltOf(SEED, 4, 9) && A.saltOf(SEED, 3, 9) !== A.saltOf(SEED, 3, 10));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;
