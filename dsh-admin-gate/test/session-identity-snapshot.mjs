/**
 * 身份提示词"启动快照"自测：证明只在 DSH 启动时读一次，改文件后**不重启不会变**。
 *
 * 对应需求：
 *   1. apply() 时扫 session-settings 目录，算出每个会话的身份文本放进 BOOT_IDENTITY；
 *   2. agent 装配时只 `BOOT_IDENTITY.get(agentId) ?? ''`，绝不读盘；
 *   3. 改设置文件后快照不变（不重启不生效），重新建快照才变（等价于重启）。
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `identity-snapshot-${Date.now()}`);
fs.mkdirSync(path.join(home, 'session-settings'), { recursive: true });
process.env.DSH_HOME = home;

const mod = await import('../index.js');
const T = mod._test;

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
    if (cond) { pass++; console.log('PASS', name, extra); }
    else { fail++; console.log('FAIL', name, extra); }
};

const SID = 'session-44444444-4444-4444-4444-444444444444';
const SID2 = 'session-55555555-5555-5555-5555-555555555555';

// 1. 建快照前的空状态
T.writeSessionSettings(SID, { identity: 'worker', identityPrompt: '启动前 111' }, []);
T.writeSessionSettings(SID2, { identity: 'manager', identityPrompt: '第二个会话' }, []);
const snap1 = T.buildIdentitySnapshot();
ok('1 快照覆盖两个会话', snap1.size === 2, `size=${snap1.size}`);
ok('1b 文本带身份前缀', snap1.get(SID).includes('【会话设置·身份：worker】') && snap1.get(SID).includes('启动前 111'), JSON.stringify(snap1.get(SID)));
ok('1c 另一会话角色不同', snap1.get(SID2).includes('【会话设置·身份：manager】'));

// 2. 模拟"启动时把快照装进 BOOT_IDENTITY"——等价 apply() 里那段
T.BOOT_IDENTITY.clear();
for (const [k, v] of snap1) T.BOOT_IDENTITY.set(k, v);
ok('2 BOOT_IDENTITY 装好', T.BOOT_IDENTITY.get(SID) === snap1.get(SID));

// 3. 改设置文件（等于用户在面板里改了提示词）：快照**不变**
T.writeSessionSettings(SID, { identityPrompt: '改了 222' }, []);
ok('3 不重启：快照还是旧文案', T.BOOT_IDENTITY.get(SID).includes('启动前 111') && !T.BOOT_IDENTITY.get(SID).includes('改了 222'), JSON.stringify(T.BOOT_IDENTITY.get(SID)));
ok('3b 但文件里已是新文案', T.readSessionSettings(SID).identityPrompt === '改了 222');

// 4. 重建快照（等价于重启 DSH）：这时才变
const snap2 = T.buildIdentitySnapshot();
ok('4 重启后快照更新', snap2.get(SID).includes('改了 222') && !snap2.get(SID).includes('启动前 111'), JSON.stringify(snap2.get(SID)));

// 5. 没有提示词的会话不进快照（装配时 get() 得 undefined → 传 ''）
T.writeSessionSettings(SID2, {}, ['identityPrompt']);
const snap3 = T.buildIdentitySnapshot();
ok('5 无提示词的会话不在快照里', !snap3.has(SID2) && snap3.has(SID), JSON.stringify([...snap3.keys()]));
ok('5b 装配时取不到就是空字符串', (snap3.get(SID2) ?? '') === '');

// 6. 目录里混进坏文件时不炸（单个文件坏了不能拖垮整个快照）
fs.writeFileSync(path.join(home, 'session-settings', 'bad.json'), '{ this is not json', 'utf8');
let snap4 = null;
try { snap4 = T.buildIdentitySnapshot(); } catch (err) { snap4 = 'threw'; }
ok('6 坏文件不影响建快照', snap4 instanceof Map && snap4.size === 1 && snap4.has(SID), String(snap4 instanceof Map ? `size=${snap4.size}` : snap4));

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);