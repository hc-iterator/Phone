/**
 * 「未覆盖就跟随全局」自测：验证会话文件只存用户显式改过的键。
 *
 * 用临时 DSH_HOME，不碰真实数据。
 * 对应需求：
 *   2. 绝不把全局值/默认值写进会话文件
 *   4. 删键后 GET 里该键消失（不是 null）；值回落为当前默认/全局
 *   4'. 别处改了默认值后，同一个会话在不重写的情况下显示新值（跟随不断）
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `follow-global-${Date.now()}`);
fs.mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;

const mod = await import('../index.js');
const T = mod._test;

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
    if (cond) { pass++; console.log('PASS', name, extra); }
    else { fail++; console.log('FAIL', name, extra); }
};

const SID = 'session-22222222-2222-2222-2222-222222222222';
const file = path.join(home, 'session-settings', `${SID}.json`);
const rawFile = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

// 1. 只改一项：会话文件里必须只有这一项（不能把默认值固化进来）
T.writeSessionSettings(SID, { maxSubagents: 9 }, []);
const stored1 = rawFile();
ok('1 会话文件只存改过的键', stored1 && Object.keys(stored1).length === 1 && stored1.maxSubagents === 9,
    JSON.stringify(stored1));

// 2. 覆盖生效：合并视图里是 9
ok('2 覆盖生效', T.readSessionSettings(SID).maxSubagents === 9);

// 3. 删键（「使用默认」的宿主动作）：键必须从文件里消失，而不是变成 null
T.writeSessionSettings(SID, {}, ['maxSubagents']);
const stored2 = rawFile();
ok('3 删键后文件里没有这个键', stored2 && !('maxSubagents' in stored2), JSON.stringify(stored2));
ok('3b 删键后 overrides 为空', Object.keys(T.readSessionOverrides(SID)).length === 0,
    JSON.stringify(T.readSessionOverrides(SID)));
ok('3c 删键后合并视图回落到默认值 3', T.readSessionSettings(SID).maxSubagents === 3,
    String(T.readSessionSettings(SID).maxSubagents));

// 4. 全局默认在别处被改：不重写会话文件，合并视图也跟着变（跟随不断）
T.writeSessionDefaults({ maxSubagents: 5 });
ok('4 改默认后同一会话跟随到新值', T.readSessionSettings(SID).maxSubagents === 5,
    String(T.readSessionSettings(SID).maxSubagents));
ok('4b 此时会话文件仍然是空的（没有快照）', (rawFile() || {}) && Object.keys(rawFile() || {}).length === 0,
    JSON.stringify(rawFile()));

// 5. 覆盖优先于默认
T.writeSessionSettings(SID, { maxSubagents: 7 }, []);
ok('5 覆盖优先于默认', T.readSessionSettings(SID).maxSubagents === 7);
T.writeSessionSettings(SID, {}, ['maxSubagents']);
ok('5b 再删一次又跟随默认 5', T.readSessionSettings(SID).maxSubagents === 5);

// 6. 校验仍然拦非法值
const bad = T.validateSessionSettings({ maxSubagents: 0 });
ok('6 非法并发上限被拒', bad && bad.ok === false);
const good = T.validateSessionSettings({ maxSubagents: 4 });
ok('6b 合法值通过', good && good.ok === true && good.value.maxSubagents === 4);

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);