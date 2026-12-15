/**
 * tokenMeter 服务自测（不依赖 DSH）
 *
 * 覆盖：
 *   ① 字符串：中文 1.5 字/token、英文 4 字符/token
 *   ② 消息数组：多条累加，且比单条之和大（每条有角色开销）
 *   ③ 空输入：null / undefined / 空串 / 空数组 → 0，且不抛
 *   ④ 超长输入：10 万字中文不爆栈、结果为正且随长度线性增长
 *   ⑤ 内容块：text / tool-call / tool-result 都算得出来
 *   ⑥ 服务对象：名字是 tokenMeter，导出的 estimateMessage 可直接被 pruner 调用
 *
 * 跑法：node test/estimate.test.mjs；退出码 0 = 全过。
 */
import assert from 'node:assert/strict';

const E = await import('../lib/estimate.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  try { assert.ok(cond, name); pass += 1; console.log('PASS', name, extra); }
  catch { fail += 1; console.log('FAIL', name, extra); }
};

// ① 字符串
{
  const zh = E.estimateMessage('一二三四五六七八九十');     // 10 个汉字
  const en = E.estimateMessage('abcdefgh');                  // 8 个 ASCII
  ok('1a 中文 10 字 ≈ 7 token（10/1.5）', zh === 7, String(zh));
  ok('1b 英文 8 字符 = 2 token（8/4）', en === 2, String(en));
  ok('1c 中英混排按各自密度', E.estimateMessage('中文abcd') === Math.round(2 / 1.5 + 4 / 4), String(E.estimateMessage('中文abcd')));
}

// ② 消息数组
{
  const one = E.estimateMessage({ role: 'user', content: 'abcdefgh' });
  ok('2a 单条消息 = 内容 + 角色开销', one === 2 + E.ROLE_OVERHEAD, String(one));
  const many = E.estimateMessage([
    { role: 'user', content: 'abcdefgh' },
    { role: 'assistant', content: 'ijklmnop' },
  ]);
  ok('2b 两条 = 各自之和', many === 2 + E.ROLE_OVERHEAD + 2 + E.ROLE_OVERHEAD, String(many));
  ok('2c 数组结果 > 单条结果', many > one);
}

// ③ 空输入
{
  ok('3a null → 0', E.estimateMessage(null) === 0);
  ok('3b undefined → 0', E.estimateMessage(undefined) === 0);
  ok('3c 空串 → 0', E.estimateMessage('') === 0);
  ok('3d 空数组 → 0', E.estimateMessage([]) === 0);
  ok('3e 空对象 → 只有角色开销（不抛）', E.estimateMessage({ role: 'user' }) === E.ROLE_OVERHEAD, String(E.estimateMessage({ role: 'user' })));
}

// ④ 超长输入
{
  const long = '中'.repeat(100000);
  const t0 = Date.now();
  const n = E.estimateMessage(long);
  const ms = Date.now() - t0;
  ok('4a 10 万汉字能算完（不爆栈）', Number.isFinite(n) && n > 60000, String(n));
  ok('4b 结果随长度线性（约 100000/1.5）', Math.abs(n - Math.round(100000 / 1.5)) <= 2, String(n));
  ok('4c 计算没有卡死（<2s）', ms < 2000, `${ms}ms`);
}

// ⑤ 内容块
{
  const text = E.estimateMessage({ role: 'user', content: [{ type: 'text', text: 'abcdefgh' }] });
  ok('5a text 块 = 内容 + 块开销 + 角色开销', text === 2 + E.BLOCK_OVERHEAD + E.ROLE_OVERHEAD, String(text));
  const call = E.estimateMessage({ role: 'assistant', content: [{ type: 'tool-call', name: 'abcd', arguments: 'abcdefgh' }] });
  ok('5b tool-call 块算 name+arguments', call === 1 + 2 + E.BLOCK_OVERHEAD + E.ROLE_OVERHEAD, String(call));
  const result = E.estimateMessage({ role: 'tool', content: [{ type: 'tool-result', content: [{ type: 'text', text: 'abcdefgh' }] }] });
  ok('5c tool-result 递归算内层', result > 0 && Number.isFinite(result), String(result));
  const unknown = E.estimateMessage({ role: 'user', content: [{ type: 'image', url: 'data:x' }] });
  ok('5d 不认识的块按 JSON 粗算（不抛、>0）', unknown > 0, String(unknown));
}

// ⑥ 服务对象
{
  ok('6a 服务名是 tokenMeter', E.tokenMeterService.name === 'tokenMeter', E.tokenMeterService.name);
  ok('6b 服务上有 estimateMessage 且可用', typeof E.tokenMeterService.estimateMessage === 'function' && E.tokenMeterService.estimateMessage('abcd') === 1);
  ok('6c 估算函数不因怪输入抛错', E.estimateMessage({ content: { weird: 1 } }) >= 0);
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exitCode = fail === 0 ? 0 : 1;
