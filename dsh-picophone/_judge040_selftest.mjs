// 信任审判（pico_amend 的审判员）适配 DSH 0.4.0-rc.2 的自测。用法: node _judge040_selftest.mjs
// 只测纯函数 + 假 subagents 服务，不启动真实子代理、不碰硬件、不写任何文件。
import assert from 'node:assert/strict';
import { _test } from './index.js';

const { parseJudgeVerdict, runTrustJudge } = _test;
let n = 0;
const ok = (name, fn) => { fn(); n += 1; console.log('PASS ' + name); };

ok('0.4 文本裁决：直接 JSON', () => {
  const r = parseJudgeVerdict({ stopReason: 'completed', output: [{ type: 'text', text: '{"verdict":"合理","reasons":["只改了注释"]}' }] });
  assert.equal(r.ok, true);
  assert.equal(r.verdict, '合理');
  assert.deepEqual(r.reasons, ['只改了注释']);
});

ok('0.4 文本裁决：代码块 + 前后说明', () => {
  const r = parseJudgeVerdict({
    stopReason: 'completed',
    output: [{ type: 'text', text: '裁决如下：\n```json\n{"verdict":"可疑","reasons":["理由一","理由二"]}\n```\n完毕' }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.verdict, '可疑');
  assert.deepEqual(r.reasons, ['理由一', '理由二']);
});

ok('旧 result.structured 不再被信任', () => {
  const r = parseJudgeVerdict({ stopReason: 'completed', output: [], structured: { verdict: '合理', reasons: ['旧的'] } });
  assert.equal(r.ok, false);
});

ok('非 completed / 非文本 / 非法 verdict 一律 ok:false', () => {
  assert.equal(parseJudgeVerdict({ stopReason: 'max-tokens', output: [{ type: 'text', text: '{"verdict":"合理","reasons":[]}' }] }).ok, false);
  assert.equal(parseJudgeVerdict({ stopReason: 'completed', output: [{ type: 'image', data: 'x' }] }).ok, false);
  assert.equal(parseJudgeVerdict({ stopReason: 'completed', output: [{ type: 'text', text: '{"verdict":"通过","reasons":[]}' }] }).ok, false);
  assert.equal(parseJudgeVerdict({ stopReason: 'completed', output: [{ type: 'text', text: '不是 JSON' }] }).ok, false);
  assert.equal(parseJudgeVerdict(null).ok, false);
});

// —— 异步部分 ——
let captured = null;
let disposed = 0;
const fakeSvc = {
  getProvider: (n) => (n === 'spawn' ? { name: 'spawn', capabilities: { agentOptions: true, agentPreset: true, depthLimit: true }, continuable: true } : undefined),
  startActivation: async (spec) => {
    captured = spec;
    return {
      childId: 'child-1',
      name: 'trust-judge',
      result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '{"verdict":"有害","reasons":["往外写文件"]}' }] }),
      dispose: async () => { disposed += 1; },
    };
  },
};
const parent = { id: 'parent-agent' };
const r1 = await runTrustJudge(fakeSvc, parent, '请裁决');
assert.equal(r1.ok, true);
assert.equal(r1.verdict, '有害');
assert.equal(disposed, 1);
assert.equal(captured.provider, 'spawn');
assert.equal(captured.delivery, 'caller');
assert.equal(captured.maxDepth, 1);
assert.equal(captured.parent, parent);
assert.equal(captured.label, 'trust-judge');
assert.deepEqual(captured.prompt, [{ type: 'text', text: '请裁决' }]);
assert.ok(Array.isArray(captured.prompt) && captured.prompt[0].type === 'text');
assert.equal(Object.hasOwn(captured, 'outputSchema'), false);
assert.equal(typeof captured.signal?.aborted, 'boolean');
console.log('PASS runTrustJudge → startActivation(spec)/result.output/dispose');
n += 1;

// 只实现了 0.3 旧 API 的服务必须明确失败，而不是假装审过
const oldSvc = { start: async () => ({ result: Promise.resolve({ structured: { verdict: '合理' } }), dispose: async () => {} }), list: () => [{ name: 'spawn' }] };
const r2 = await runTrustJudge(oldSvc, parent, 'x');
assert.equal(r2.ok, false);
assert.match(r2.error, /startActivation/);
console.log('PASS 旧 0.3 API 被拒绝');
n += 1;

// 没有注册 spawn provider
const r3 = await runTrustJudge({ getProvider: () => undefined, startActivation: async () => { throw new Error('不应调用'); } }, parent, 'x');
assert.equal(r3.ok, false);
assert.match(r3.error, /spawn/);
console.log('PASS 缺少 spawn provider 时拒绝');
n += 1;

// result 基础设施失败：ok:false 且仍 dispose
let disposed2 = 0;
const badSvc = {
  getProvider: () => ({ name: 'spawn' }),
  startActivation: async () => ({ result: Promise.reject(new Error('boom')), dispose: async () => { disposed2 += 1; } }),
};
const r4 = await runTrustJudge(badSvc, parent, 'x');
assert.equal(r4.ok, false);
assert.match(r4.error, /boom/);
assert.equal(disposed2, 1);
console.log('PASS result 失败仍 dispose 且不返回 verdict');
n += 1;

console.log(`\n${n} passed`);
