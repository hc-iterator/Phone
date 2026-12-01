/**
 * dsh-task-memory B 阶段自测：单次豁免。
 *
 * 覆盖（≥6）：
 *   1 一次一用：第一次命中即消费，第二次拿不到
 *   2 过期失效：超过 TTL 就 pick 不到
 *   3 工具名不匹配：限了 pwsh 就不能豁免 read；匹配才给
 *   4 危险操作即使有豁免也拒（工具名清单 / 终端的危险命令 / 写工作区外）
 *   5 台账三行完整：grant / consume / deny-dangerous 三行字段齐全
 *   6 跨会话不复用：A 的豁免对 B 无效
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `task-exempt-${Date.now()}`);
fs.mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;

const T = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
    if (cond) { pass++; console.log('PASS', name, extra); }
    else { fail++; console.log('FAIL', name, extra); }
};

const A = 'session-aaaa';
const B = 'session-bbbb';

// 1. 一次一用
{
    T.resetExemptions();
    const c = T.createExemption({ reason: '临时查一次版本', toolName: 'pwsh', sessionId: A, now: 1000 });
    ok('1a 申请成功', c.ok === true && /^ex-/.test(c.record.id), c.record && c.record.id);

    const first = T.pickExemption({ sessionId: A, toolName: 'pwsh', now: 1100 });
    ok('1b 第一次能拿到', first && first.id === c.record.id);
    T.consumeExemption(first, { toolName: 'pwsh', now: 1200 });
    const second = T.pickExemption({ sessionId: A, toolName: 'pwsh', now: 1300 });
    ok('1c 第二次拿不到（已消费）', second === null);
    ok('1d 消费写下了 consumedAt/consumedTool', first.consumedAt === 1200 && first.consumedTool === 'pwsh');
}

// 2. 过期
{
    T.resetExemptions();
    T.createExemption({ reason: '很快过期', toolName: 'read', sessionId: A, ttlSec: 5, now: 10_000 });
    ok('2a TTL 内可用', T.pickExemption({ sessionId: A, toolName: 'read', now: 14_000 }) !== null);
    T.resetExemptions();
    T.createExemption({ reason: '很快过期', toolName: 'read', sessionId: A, ttlSec: 5, now: 10_000 });
    ok('2b 超过 TTL 失效', T.pickExemption({ sessionId: A, toolName: 'read', now: 15_001 }) === null);
}

// 3. 工具名匹配
{
    T.resetExemptions();
    T.createExemption({ reason: '只豁免 pwsh', toolName: 'pwsh', sessionId: A, now: 1000 });
    ok('3a 不匹配的工具拿不到', T.pickExemption({ sessionId: A, toolName: 'read', now: 1100 }) === null);
    ok('3b 匹配的能拿到', T.pickExemption({ sessionId: A, toolName: 'pwsh', now: 1100 }) !== null);
    T.resetExemptions();
    T.createExemption({ reason: '不限工具', sessionId: A, now: 1000 });
    ok('3c 没限工具 → 任意工具可用', T.pickExemption({ sessionId: A, toolName: 'read', now: 1100 }) !== null);
}

// 4. 危险操作：即使有豁免也拒
{
    ok('4a 插件管理是危险操作', T.classifyDangerous('plugin_manager', {}) !== null);
    ok('4b 重启是危险操作', T.classifyDangerous('dsh_restart_commit', {}) !== null);
    ok('4c 终端危险命令', T.classifyDangerous('pwsh', { command: 'Remove-Item -Recurse -Force C:\\x' }) === 'dangerous-command');
    ok('4d 普通终端命令不危险', T.classifyDangerous('pwsh', { command: 'git status' }) === null);
    ok('4e 写 DSH_HOME 外/内都算越界', T.classifyDangerous('write', { file_path: path.join(home, 'x.txt') }, { home }) === 'write-outside-workspace:DSH_HOME');
}

// 5. 台账三行完整：grant → consume → deny-dangerous
{
    T.resetExemptions();
    const c = T.createExemption({ reason: '台账测试', toolName: null, sessionId: A, now: Date.now() });
    T.appendLedger({ kind: 'grant', sessionId: A, id: c.record.id, reason: c.record.reason, toolName: null });
    const rec = T.pickExemption({ sessionId: A, toolName: 'read', now: Date.now() });
    T.consumeExemption(rec, { toolName: 'read', now: Date.now() });
    T.appendLedger({ kind: 'consume', sessionId: A, id: rec.id, reason: rec.reason, toolName: rec.toolName, consumedAt: new Date().toISOString(), consumedTool: 'read' });
    T.appendLedger({ kind: 'deny-dangerous', sessionId: A, id: rec.id, reason: rec.reason, toolName: 'plugin_manager' });

    const ledger = T.readLedger();
    const mine = ledger.filter((r) => r.id === c.record.id);
    ok('5a 台账三行', mine.length === 3, `lines=${mine.length}`);
    const keys = ['at', 'sessionId', 'id', 'reason', 'toolName', 'consumedAt', 'consumedTool'];
    ok('5b 每行字段齐全', mine.every((r) => keys.every((k) => k in r)), JSON.stringify(Object.keys(mine[0] || {})));
    ok('5c consume 行带 consumedTool', mine.some((r) => r.kind === 'consume' && r.consumedTool === 'read'));
    ok('5d deny 行未消费', mine.some((r) => r.kind === 'deny-dangerous' && r.consumedAt === null));
}

// 6. 跨会话不复用
{
    T.resetExemptions();
    T.createExemption({ reason: 'A 的豁免', toolName: 'pwsh', sessionId: A, now: 1000 });
    ok('6a B 拿不到 A 的豁免', T.pickExemption({ sessionId: B, toolName: 'pwsh', now: 1100 }) === null);
    ok('6b A 自己还能拿到', T.pickExemption({ sessionId: A, toolName: 'pwsh', now: 1100 }) !== null);
    ok('6c liveExemptions 只列本会话', T.liveExemptions(A, 1200).length === 1 && T.liveExemptions(B, 1200).length === 0);
}

// 7. 剩余秒数（task_list 用）
{
    T.resetExemptions();
    T.createExemption({ reason: '剩余秒数', toolName: 'pwsh', sessionId: A, ttlSec: 60, now: 100_000 });
    const live = T.liveExemptions(A, 100_000);
    ok('7 剩余秒数≈60', live.length === 1 && live[0].remainSec === 60, JSON.stringify(live));
}

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);