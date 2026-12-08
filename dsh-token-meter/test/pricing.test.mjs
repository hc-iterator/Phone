/**
 * 峰谷计价自测
 * ===========================================================================
 * 官方口径：北京时间周一至周五（不含法定节假日）09–12、14–18 为峰时，三档×2；
 * 其余（含周末与法定节假日全天）为空闲。**周末即使调休上班也不算峰时**。
 *
 * 跑法：node test/pricing.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as peak from '../lib/peak.js';
import * as model from '../lib/model.js';
import * as holiday from '../lib/holiday.js';
import { costOf } from '../lib/meter.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('PASS', name); }
  else { fail += 1; console.log('FAIL', name, extra); }
};

const at = (y, m, d, hh, mm = 0) => new Date(y, m - 1, d, hh, mm, 0, 0);
const M = 1_000_000;
const usage = (inputTokens, outputTokens, cacheReadTokens = 0) => ({ inputTokens, outputTokens, cacheReadTokens });

// 2026-12-07 是周一，2026-12-05 是周六（先断言，免得日期错把后面的用例一起带偏）
ok('0a 2026-12-07 是周一', at(2026, 12, 7, 0).getDay() === 1);
ok('0b 2026-12-05 是周六', at(2026, 12, 5, 0).getDay() === 6);

// 1 峰时：周一上午
{
  ok('1 周一 09:00 是峰时', peak.isPeak(at(2026, 12, 7, 9, 0)) === true);
  ok('1b 周一 10:30 是峰时', peak.isPeak(at(2026, 12, 7, 10, 30)) === true);
  ok('1c 周一 14:00 是峰时', peak.isPeak(at(2026, 12, 7, 14, 0)) === true);
}

// 2 边界：左闭右开
{
  ok('2a 11:59 仍是峰时', peak.isPeak(at(2026, 12, 7, 11, 59)) === true);
  ok('2b 12:00 整已空闲（午休）', peak.isPeak(at(2026, 12, 7, 12, 0)) === false);
  ok('2c 13:59 仍空闲', peak.isPeak(at(2026, 12, 7, 13, 59)) === false);
  ok('2d 18:00 整已空闲', peak.isPeak(at(2026, 12, 7, 18, 0)) === false);
  ok('2e 08:59 空闲', peak.isPeak(at(2026, 12, 7, 8, 59)) === false);
}

// 3 谷时：周末（含调休上班）
{
  const makeup = { holidays: new Set(), workdays: new Set(['12-05']) }; // 周六被标成调休上班
  ok('3a 周六 10:00 空闲', peak.isPeak(at(2026, 12, 5, 10, 0)) === false);
  ok('3b 周六调休上班 10:00 仍空闲（用户明确：周末一律空闲）',
    peak.isPeak(at(2026, 12, 5, 10, 0), makeup) === false);
  ok('3c 周日 15:00 空闲', peak.isPeak(at(2026, 12, 6, 15, 0)) === false);
}

// 4 法定节假日
{
  const table = { holidays: new Set(['12-08']), workdays: new Set() }; // 周二被标成假日
  ok('4a 周二 10:00 平时是峰时', peak.isPeak(at(2026, 12, 8, 10, 0)) === true);
  ok('4b 该日若是法定假日则全天空闲', peak.isPeak(at(2026, 12, 8, 10, 0), table) === false);
}

// 5 断网：loadYear 不抛错，返回 ok:false，且不写坏缓存
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'holiday-'));
  let threw = '';
  let r = null;
  try {
    r = await holiday.loadYear(2026, {
      home,
      now: Date.parse('2026-12-07T00:00:00Z'),
      fetchImpl: () => { throw new Error('ENOTFOUND timor.tech'); },
    });
  } catch (e) { threw = String(e && e.message); }
  ok('5 断网不抛错', threw === '', threw);
  ok('5b 断网返回 ok:false 且表为空', r && r.ok === false && r.holidays.size === 0, JSON.stringify({ ok: r && r.ok }));
  ok('5c 断网不写缓存', !fs.existsSync(holiday.cacheFile(home, 2026)));
  ok('5d 没有表时峰时判定仍可用（不崩）', peak.isPeak(at(2026, 12, 7, 10, 0), null) === true);

  // 成功路径：写缓存，24h 内命中缓存不再请求
  let calls = 0;
  const payload = { code: 0, holiday: { '12-08': { holiday: true, name: '测试假日' }, '12-05': { holiday: false, name: '调休' } } };
  const fetchOk = async () => { calls += 1; return { ok: true, json: async () => payload }; };
  const r1 = await holiday.loadYear(2026, { home, now: 1000, fetchImpl: fetchOk });
  ok('5e 拉取成功解析出假日与调休', r1.ok === true && r1.holidays.has('12-08') && r1.workdays.has('12-05'), JSON.stringify([...r1.holidays]));
  const r2 = await holiday.loadYear(2026, { home, now: 1000 + 3600_000, fetchImpl: fetchOk });
  ok('5f 24h 内走缓存，不再请求', r2.fromCache === true && calls === 1, `calls=${calls}`);
  const r3 = await holiday.loadYear(2026, { home, now: 1000 + 25 * 3600_000, fetchImpl: fetchOk });
  ok('5g 超过 24h 重新请求', r3.fromCache === false && calls === 2, `calls=${calls}`);
  fs.rmSync(home, { recursive: true, force: true });
}

// 6 未知模型：不猜价
{
  ok('6a deepseek-flash 归 flash', model.groupOf('deepseek-flash') === 'flash');
  ok('6b deepseek-v4-flash（旧名）也归 flash', model.groupOf('deepseek-v4-flash') === 'flash');
  ok('6c deepseek-v4-pro 归 pro', model.groupOf('deepseek-v4-pro') === 'pro');
  ok('6d 未知模型归 unknown', model.groupOf('gpt-4o') === 'unknown' && model.groupOf('') === 'unknown');
  ok('6e 未知模型取不到价格（null，不猜）', model.priceOf('gpt-4o') === null);
  ok('6f 未知模型 costOf 返回 null', costOf(usage(M, M), model.priceOf('gpt-4o'), at(2026, 12, 7, 10).getTime()) === null);
}

// 7 实算：空闲 vs 峰时
{
  const flashIdle = model.priceOf('deepseek-flash', false);
  const idle = costOf(usage(M, M), flashIdle, at(2026, 12, 7, 20, 0).getTime()); // 周一晚 8 点 = 空闲
  const peak1 = costOf(usage(M, M), flashIdle, at(2026, 12, 7, 10, 0).getTime()); // 周一下午前 = 峰时
  ok('7a flash 1M 入 + 1M 出，空闲 = 5 元', Math.abs(idle - 5) < 1e-9, String(idle));
  ok('7b 同一笔峰时 = 10 元（×2）', Math.abs(peak1 - 10) < 1e-9, String(peak1));

  const proIdle = model.priceOf('deepseek-v4-pro', false);
  const pro = costOf(usage(M, M), proIdle, at(2026, 12, 5, 10, 0).getTime()); // 周六 = 空闲
  ok('7c pro 1M+1M，周末空闲 = 18 元', Math.abs(pro - 18) < 1e-9, String(pro));
  const proPeak = costOf(usage(M, M), proIdle, at(2026, 12, 7, 15, 0).getTime());
  ok('7d pro 峰时 = 36 元', Math.abs(proPeak - 36) < 1e-9, String(proPeak));

  // 缓存命中价：1M 全部命中缓存 → 只付 cacheRead
  const cached = costOf(usage(M, 0, M), flashIdle, at(2026, 12, 7, 20, 0).getTime());
  ok('7e flash 1M 全命中缓存 = 0.02 元', Math.abs(cached - 0.02) < 1e-9, String(cached));

  // 不传 atMs 时按空闲价（向后兼容）
  const legacy = costOf(usage(M, M), flashIdle);
  ok('7f 不传 atMs 仍按空闲价算', Math.abs(legacy - 5) < 1e-9, String(legacy));
}

// 8 峰时倍率只乘一次（price 若已含峰时倍率不应再传 atMs）
{
  const peakPrice = model.priceOf('deepseek-flash', true); // 已 ×2
  const withAt = costOf(usage(M, M), peakPrice, at(2026, 12, 7, 10, 0).getTime());
  ok('8 已含倍率的价再传 atMs 会乘两次（约定：price 必须是空闲价）',
    Math.abs(withAt - 20) < 1e-9, String(withAt));
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exit(fail === 0 ? 0 : 1);
