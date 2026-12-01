/** 会话级设置：存储与校验自测（临时 DSH_HOME，不碰真实数据）。 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `session-settings-${Date.now()}`);
process.env.DSH_HOME = home;

const mod = await import('../index.js');
const T = mod._test;

let pass = 0; let fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS', n, extra); } else { fail++; console.log('FAIL', n, extra); } };

const SID = 'session-11111111-1111-1111-1111-111111111111';

// 1 默认值
const d = T.readSessionSettings(SID);
ok('1 缺文件返回默认值', d.identity === 'worker' && d.maxSubagents === 3 && Array.isArray(d.subagentModels), JSON.stringify(d));

// 2 写入后可读（模拟重启：新读盘）
T.writeSessionSettings(SID, { identity: 'manager', identityPrompt: '你是 manager' });
const again = T.readSessionSettings(SID);
ok('2 保存后可读', again.identity === 'manager' && again.identityPrompt === '你是 manager');

// 3 校验：非法 identity
ok('3 非法 identity 被拒', T.validateSessionSettings({ identity: 'boss' }).ok === false);

// 4 校验：负数工具上限
ok('4 负数工具上限被拒', T.validateSessionSettings({ maxToolCallsPerStep: -1 }).ok === false);

// 5 校验：超长提示词
ok('5 超长提示词被拒', T.validateSessionSettings({ identityPrompt: 'x'.repeat(4001) }).ok === false);

// 6 校验：子代理模型格式
ok('6 子代理模型格式被拒', T.validateSessionSettings({ subagentModels: ['no-slash'] }).ok === false);

// 7 校验：并发上限越界
ok('7 并发上限越界被拒', T.validateSessionSettings({ maxSubagents: 50 }).ok === false);

// 8 合法 patch 通过
const v = T.validateSessionSettings({ identity: 'other', maxToolCallsPerStep: 20, subagentModels: ['hapiopen/claude-sonnet-5'], maxSubagents: 2 });
ok('8 合法 patch 通过', v.ok === true && v.value.maxToolCallsPerStep === 20 && v.value.subagentModels.length === 1);

// 9 只改一个字段时其余保留
T.writeSessionSettings(SID, { maxToolCallsPerStep: 7 });
const merged = T.readSessionSettings(SID);
ok('9 局部更新合并', merged.identity === 'manager' && merged.maxToolCallsPerStep === 7);

// 10 非法值不落盘
const before = fs.readFileSync(path.join(home, 'session-settings', `${SID}.json`), 'utf8');
const bad = T.validateSessionSettings({ identity: 'nope' });
ok('10 非法值不写盘', bad.ok === false && fs.readFileSync(path.join(home, 'session-settings', `${SID}.json`), 'utf8') === before);

const total = pass + fail;
console.log(`目录 ${path.join(home, 'session-settings')}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);