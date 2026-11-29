/** dsh-token-meter 自测（核心计量逻辑，不依赖 DSH）。 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const dir = path.join(os.tmpdir(), `meter-test-${Date.now()}`);
const meter = await import('../lib/meter.js');

let pass = 0; let fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS', n, extra); } else { fail++; console.log('FAIL', n, extra); } };

// 1 基本成本
const price = { in: 20, out: 100, cacheRead: 2 };
const c1 = meter.costOf({ inputTokens: 1_000_000, outputTokens: 0 }, price);
ok('1 输入百万=20元', Math.abs(c1 - 20) < 1e-9, String(c1));

// 2 缓存折算（输入含缓存）
const c2 = meter.costOf({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 500_000 }, price);
ok('2 缓存折算=11元', Math.abs(c2 - 11) < 1e-9, String(c2));

// 3 输出计费
const c3 = meter.costOf({ inputTokens: 0, outputTokens: 250_000 }, price);
ok('3 输出 25 万=25 元', Math.abs(c3 - 25) < 1e-9, String(c3));

// 4 无价格
ok('4 无价格返回 null', meter.costOf({ inputTokens: 10 }, null) === null);

// 5 缺 usage 不崩
ok('5 缺 usage', meter.hasUsage(null) === false && meter.hasUsage({}) === false && meter.costOf(null, price) === null);

// 6 价格表默认 cacheRead=in
const p = meter.normalizePrices({ m1: { in: 3, out: 9 } });
ok('6 缺省 cacheRead', p.m1.cacheRead === 3);

// 7 落盘 + 读取
meter.record(dir, { at: new Date().toISOString(), model: 'm1', provider: 'p', promptTokens: 100, completionTokens: 50, cachedTokens: 0, cost: 0.005 });
meter.record(dir, { at: new Date().toISOString(), model: 'm2', provider: 'p', promptTokens: 200, completionTokens: 100, cachedTokens: 20, cost: null, unpriced: true });
const rows = meter.readDays(dir, 1);
ok('7 落盘可读', rows.length === 2, `rows=${rows.length}`);

// 8 多模型 + 缺 usage 汇总
rows.push({ at: new Date().toISOString(), model: 'm1', promptTokens: 0, completionTokens: 0, cost: null, unpriced: true, usageMissing: true });
const agg = meter.aggregate(rows);
ok('8 汇总', agg.byModel.m1.calls === 2 && agg.byModel.m2.calls === 1 && agg.total.unpriced === 2 && agg.total.missingUsage === 1,
  JSON.stringify(agg.total));

// 9 校准波动判定：正常
const normal = meter.judgeProbe([{ promptTokens: 1000, completionTokens: 10 }, { promptTokens: 1001, completionTokens: 11 }, { promptTokens: 999, completionTokens: 10 }]);
ok('9 波动正常', normal.suspicious === false, JSON.stringify(normal));

// 10 校准波动判定：异常（0 用量 + 大波动）
const bad = meter.judgeProbe([{ promptTokens: 0, completionTokens: 0 }, { promptTokens: 1000, completionTokens: 40 }, { promptTokens: 1200, completionTokens: 12 }]);
ok('10 判定注水', bad.suspicious === true, bad.reason);

// 11 探针文本尺寸
const probes = meter.probeTexts();
ok('11 探针尺寸', probes[0].text.length === 1024 && probes[1].text.length === 1024 && probes[2].text.length === 5120,
  probes.map((x) => x.text.length).join('/'));

// 12 坏行不炸
fs.appendFileSync(meter.dayFile(dir), '{not json}\n', 'utf8');
const rows2 = meter.readDays(dir, 1);
ok('12 坏行跳过', rows2.length >= 2);

console.log(`\n合计 ${pass} 通过 / ${fail} 失败；目录 ${dir}`);
process.exit(fail === 0 ? 0 : 1);
