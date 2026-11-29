// 单测：ActivityTracker / readStreamFrame（在临时副本上跑，不碰 node_modules）
// 覆盖：10s 内完成、超 10s 先"进行中"后"完成"、notifyOnFinish 关闭、两个开关全关、
//       同 toolId 续接、换工具收尾、以及"状态消息必须是裸文本"。
import { readStreamFrame, ActivityTracker, PRE_NOTICE_MS } from './_tmp_services_progress.mjs';

let checks = 0;
let failures = 0;

function eq(label, actual, expected) {
    checks++;
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
        failures++;
        console.log(`  [FAIL] ${label}`);
        console.log(`         got  ${a}`);
        console.log(`         want ${e}`);
    }
    else {
        console.log(`  [ok]   ${label}`);
    }
}

/** 状态消息必须是裸文本：无反引号、无加粗、无代码块、无列表符号、单行。 */
function plainText(label, message) {
    checks++;
    const problems = [];
    if (message.includes('`'))
        problems.push('反引号');
    if (message.includes('**'))
        problems.push('加粗');
    if (message.includes('```'))
        problems.push('代码块');
    if (/^\s*[-*+]\s/.test(message))
        problems.push('列表符号');
    if (message.includes('\n'))
        problems.push('多行');
    if (problems.length > 0) {
        failures++;
        console.log(`  [FAIL] ${label} 含 ${problems.join('/')}: ${JSON.stringify(message)}`);
    }
    else {
        console.log(`  [ok]   ${label} 是裸文本: ${message}`);
    }
}

console.log('== A. readStreamFrame 字段识别 ==');
{
    const reasoning = readStreamFrame({
        agent: { session: { id: 's1' } },
        frame: { chunk: { type: 'reasoning-delta', text: '我先看一下' } },
    });
    eq('reasoning-delta 取到 reasoning', reasoning.reasoning, '我先看一下');
    eq('reasoning-delta 仍带 chunkType', reasoning.chunkType, 'reasoning-delta');
    checks++;
    if (typeof reasoning.chunkShape === 'string' && reasoning.chunkShape.includes('text='))
        console.log(`  [ok]   chunkShape 记录了字段形状: ${reasoning.chunkShape}`);
    else {
        failures++;
        console.log('  [FAIL] chunkShape 没记录字段形状');
    }

    const tool = readStreamFrame({
        agent: { session: { id: 's1' } },
        frame: { chunk: { type: 'tool-call-delta', name: 'read_file', argsDelta: '{"path":"a.txt"', toolCallId: 't1' } },
    });
    eq('tool-call-delta 取到工具名', tool.toolCall.name, 'read_file');
    eq('tool-call-delta 取到参数片段', tool.toolCall.argsDelta, '{"path":"a.txt"');
    eq('tool-call-delta 取到 toolCallId', tool.toolCall.toolId, 't1');

    const text = readStreamFrame({
        agent: { session: { id: 's1' } },
        frame: { chunk: { type: 'text-delta', text: '答案' } },
    });
    eq('text-delta 行为不变', [text.text, text.reasoning, text.toolCall], ['答案', undefined, undefined]);
}

console.log('\n== B. 思考 <=10s：只在结束时发一条，带真实耗时 ==');
{
    const t = new ActivityTracker();
    eq('开始时什么都不发', t.onReasoning('想一下', 0), []);
    const out = t.onOtherActivity(2300);
    eq('结束发一条', out, ['🧠 思考（2.3s）']);
    plainText('思考完成消息', out[0]);
}

console.log('\n== C. 思考 >10s：先"进行中"，完成后再一条 ==');
{
    const t = new ActivityTracker();
    t.onReasoning('长思考', 0);
    eq('不到 10s 不发', t.onTick(9_999), []);
    eq('到 10s 发"进行中"', t.onTick(10_000), ['🧠 思考（进行中）']);
    eq('同一活动不重复发', t.onTick(11_000), []);
    const done = t.onTurnEnd(12_000);
    eq('完成发"完成，12s"', done, ['🧠 思考（完成，12s）']);
    plainText('思考进行中消息', '🧠 思考（进行中）');
    plainText('思考完成消息(>10s)', done[0]);
}

console.log('\n== D. 工具 <=10s ==');
{
    const t = new ActivityTracker();
    eq('开始时什么都不发', t.onToolDelta({ name: 'read_file', toolId: 't1' }, 0), []);
    eq('同一 toolId 的后续 delta 不重开活动', t.onToolDelta({ name: 'read_file', toolId: 't1' }, 1000), []);
    const done = t.onTurnEnd(2300);
    eq('结束发 ✅', done, ['✅ read_file（2.3s）']);
    plainText('工具完成消息', done[0]);
}

console.log('\n== E. 工具 >10s ==');
{
    const t = new ActivityTracker();
    t.onToolDelta({ name: 'read_file', toolId: 't1' }, 0);
    eq('到 10s 发 ⚙️ 进行中', t.onTick(10_000), ['⚙️ read_file（进行中）']);
    const done = t.onTurnEnd(12_000);
    eq('完成发"完成，12s"', done, ['✅ read_file（完成，12s）']);
    plainText('工具进行中消息', '⚙️ read_file（进行中）');
    plainText('工具完成消息(>10s)', done[0]);
}

console.log('\n== F. notifyOnFinish=false：超时的那条不再补发 ==');
{
    const t = new ActivityTracker();
    t.configure({ notifyOnFinish: false });
    t.onToolDelta({ name: 'read_file', toolId: 't1' }, 0);
    eq('仍发"进行中"', t.onTick(10_000), ['⚙️ read_file（进行中）']);
    eq('完成后不补发', t.onTurnEnd(12_000), []);
}

console.log('\n== G. 开关全关：行为与未安装该功能一致 ==');
{
    const t = new ActivityTracker();
    t.configure({ forwardThinking: false, forwardToolCalls: false });
    eq('思考不发', t.onReasoning('想', 0), []);
    eq('思考超时也不发', t.onTick(20_000), []);
    eq('回合结束不发', t.onTurnEnd(21_000), []);
    eq('工具不发', t.onToolDelta({ name: 'read_file', toolId: 't1' }, 0), []);
    eq('工具超时也不发', t.onTick(30_000), []);
    eq('回合结束不发(工具)', t.onTurnEnd(31_000), []);
}

console.log('\n== H. 换工具：前一个收尾、后一个开启 ==');
{
    const t = new ActivityTracker();
    eq('工具 A 开始', t.onToolDelta({ name: 'read_file', toolId: 't1' }, 0), []);
    eq('换到工具 B 时把 A 收尾', t.onToolDelta({ name: 'write_file', toolId: 't2' }, 1000), ['✅ read_file（1.0s）']);
    eq('B 在回合结束时收尾', t.onTurnEnd(2000), ['✅ write_file（1.0s）']);
}

console.log('\n== I. PRE_NOTICE_MS ==');
eq('阈值是 10 秒', PRE_NOTICE_MS, 10_000);

console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
console.log(failures === 0 ? 'PROGRESS_TEST=PASS' : 'PROGRESS_TEST=FAIL');
process.exit(failures === 0 ? 0 : 1);
