/**
 * 终端覆盖修复自测：`tools/pre-execute` 里**不改只读参数**，且异常不冒给模型。
 *
 * 复现的旧 bug：会话设 terminalTimeoutMs=2000，钩子里 `args.timeoutMs = 2000`
 * 在冻结对象上抛 "Cannot assign to read only property 'timeoutMs'"，工具直接报错。
 *
 * 这里用假 ctx 把 apply() 挂起来，拿到真正的 pre-execute 监听器，喂一个 **冻结** 的 exec：
 *   1. 不许抛异常，必须放行（allow）；
 *   2. args 保持原样（没被塞进 timeoutMs）；
 *   3. 写一条"advisory"日志；
 *   4. maxToolCallsPerStep 那条路径同样不抛（它只读判断 + deny）。
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `terminal-fix-${Date.now()}`);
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

const SID = 'session-66666666-6666-6666-6666-666666666666';
T.writeSessionSettings(SID, { terminalTimeoutMs: 2000, terminalMaxOutputBytes: 4096, maxToolCallsPerStep: 1 }, []);

// ── 假 ctx：只实现 apply() 真正会用到的那几个成员，其余给可调用的空实现 ──
// 注意：同一个事件会被注册多个监听器（闸门 / 生效逻辑 / 单步上限），所以要收成数组。
const handlers = new Map();
const noop = () => () => {};
const chainable = () => new Proxy(function () {}, {
    get: () => chainable(),
    apply: () => ({}),
});
const ctx = new Proxy({}, {
    get(_t, prop) {
        if (prop === 'on') return (name, fn) => {
            const list = handlers.get(name) || [];
            list.push(fn);
            handlers.set(name, list);
            return () => {};
        };
        if (prop === 'effect') return (fn) => { try { fn(); } catch { /* 单个注册失败不影响测试 */ } return () => {}; };
        if (prop === 'get') return () => undefined;
        if (prop === 'provide') return noop;
        if (prop === 'set') return noop;
        if (prop === 'logger') return { info() {}, warn() {}, error() {}, debug() {} };
        return chainable();
    },
});

let applyError = '';
try { mod.apply(ctx, {}); } catch (err) { applyError = err && err.message ? err.message : String(err); }
ok('0 apply 能在假 ctx 上跑起来', applyError === '', applyError);
const allPreExecute = handlers.get('tools/pre-execute') || [];
ok('0b 拿到 tools/pre-execute 监听器（多个）', allPreExecute.length >= 2, `count=${allPreExecute.length}`);

// ── 1. 冻结参数：旧实现会在这里抛 TypeError ──
const frozenArgs = Object.freeze({ command: 'Start-Sleep -Seconds 5', timeoutMs: undefined });
const exec = Object.freeze({
    name: 'pwsh',
    arguments: frozenArgs,
    agent: { id: SID, session: { id: SID } },
    callId: 'c1',
    signal: new AbortController().signal,
});
let threw = '';
const decisions = [];
for (const h of allPreExecute) {
    try { decisions.push(await h(exec, async () => ({ kind: 'allow' }))); }
    catch (err) { threw += `[${err && err.message ? err.message : String(err)}]`; }
}
ok('1 冻结参数不抛异常（所有监听器）', threw === '', threw);
ok('2 全部放行了调用', decisions.length === allPreExecute.length && decisions.every((d) => d && d.kind === 'allow'), JSON.stringify(decisions));

// ── 3. args 没被改写（仍是原对象、没有 timeoutMs 值）──
ok('3 参数对象未被改写', !Object.prototype.hasOwnProperty.call(frozenArgs, 'timeoutMs') || frozenArgs.timeoutMs === undefined, JSON.stringify(frozenArgs));
ok('3b 参数仍是冻结的（说明没被替换/解开）', Object.isFrozen(frozenArgs));

// ── 4. 日志里必须有"advisory"这条，且带会话 id ──
const logFile = path.join(os.tmpdir(), 'dsh-admin-gate.log');
const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
const lines = logText.split('\n').filter((l) => l.includes(SID) && l.includes('advisory'));
const hit = lines.find((l) => l.includes('terminal timeoutMs override is advisory here')) || '';
ok('4 写了 timeoutMs 的 advisory 日志', hit !== '', JSON.stringify((hit || lines.slice(-1)[0] || '').slice(0, 140)));
ok('4b maxOutputBytes 也记了一条', lines.some((l) => l.includes('terminal maxOutputBytes override is advisory here')), `lines=${lines.length}`);

// ── 5. maxToolCallsPerStep 路径：只读判断 + deny，同样不抛 ──
let denied = null;
let threw2 = '';
for (const h of allPreExecute) {
    try {
        const d = await h({ name: 'read', arguments: Object.freeze({ path: 'a' }), agent: { id: SID, session: { id: SID } }, callId: 'c2', signal: new AbortController().signal }, async () => ({ kind: 'allow' }));
        if (d && d.kind === 'deny' && String(d.reason).includes('上限')) { denied = d; break; }
    } catch (err) { threw2 += `[${err && err.message ? err.message : String(err)}]`; }
}
ok('5 maxToolCallsPerStep 不抛', threw2 === '', threw2);
ok('5b 第二次调用被拒（上限 1）', denied !== null, JSON.stringify(denied));

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);