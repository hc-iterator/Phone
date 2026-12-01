/**
 * dsh-task-memory A 阶段自测（不依赖 DSH 运行时）。
 *
 * 覆盖（≥8）：
 *   1  卡字段完整（三层 + 未决 + 外部指针）
 *   2  父卡只含子卡 id，不含子任务细节
 *   3  卡 token 估算 <200（超了会被裁），keyFacts 不被裁
 *   4  recall 能读回卡 + 原文行
 *   5  pin 的卡不会被换出（超预算时先丢未 pin 的）
 *   6  墓碑是一行索引（含 id/类型/token/摘要/指针，无换行）
 *   7  关任务后注入文本里不再含过程全文（只留一行摘要）
 *   8  门控开关行为（关=放行；开=无任务时拒非 task_*，task_* 放行）
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const home = path.join(os.tmpdir(), `task-memory-${Date.now()}`);
fs.mkdirSync(home, { recursive: true });
process.env.DSH_HOME = home;

const T = await import('../index.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
    if (cond) { pass++; console.log('PASS', name, extra); }
    else { fail++; console.log('FAIL', name, extra); }
};

const SID = 'session-test-task-memory';

function makeCard(id, over = {}) {
    return {
        id, kind: 'task-card', level: 'L1', goal: '目标 ' + id,
        scope: '', sessionId: SID, parentId: null, childIds: [],
        status: 'open', openedAt: new Date().toISOString(), closedAt: null,
        card: { result: '', lessons: [], keyFacts: [], openQuestions: [], pointers: [] },
        tokens: { card: 0 }, pinned: false,
        ...over,
    };
}

// 1. token 估算与等级归一
ok('1a 中文 1 token/字', T.estimateTokens('任务记忆压缩') === 6);
ok('1b 英文 4 字符/token', T.estimateTokens('abcdefgh') === 2);
ok('1c level 归一', T.normalizeLevel('L2') === 'L2' && T.normalizeLevel(0) === 'L0' && T.normalizeLevel('x') === null);

// 2. 卡字段完整
{
    const card = makeCard('tm-full', {
        status: 'closed', closedAt: new Date().toISOString(),
        card: {
            result: 'npx tsc 通过，dist 生成',
            lessons: T.normalizeLessons([{ symptom: '构建失败', cause: '路径含空格', fix: '加引号', nextCheck: '先看路径' }]),
            keyFacts: ['脚本 tools/build.ps1 用 -File 调用'],
            openQuestions: ['Windows 上 CI 未验证'],
            pointers: [{ kind: 'raw', path: 'task-memory/raw/tm-full.jsonl', lines: 3 }],
        },
    });
    const has = card.card.result && card.card.lessons.length === 1 && card.card.keyFacts.length === 1
        && card.card.openQuestions.length === 1 && card.card.pointers[0].kind === 'raw';
    ok('2 卡三层 + 未决 + 外部指针齐全', has, JSON.stringify(card.card.lessons[0] || ''));
}

// 3. 预算：超 200 被裁，keyFacts 保住
{
    const huge = '这是一段很长很长的结果说明'.repeat(40);
    const card = makeCard('tm-big', {
        status: 'closed',
        card: {
            result: huge,
            lessons: ['教训一'.repeat(30), '教训二'.repeat(30)],
            keyFacts: ['KEY-FACT-必须保留'],
            openQuestions: ['未决1', '未决2', '未决3'],
            pointers: [],
        },
    });
    const out = T.enforceBudget(card, 200);
    ok('3a 裁剪后 <200 token', out.tokens.card <= 200, `tokens=${out.tokens.card}`);
    ok('3b keyFacts 不被裁', out.card.keyFacts.includes('KEY-FACT-必须保留'));
    ok('3c 标了 truncated', out.truncated === true);
}

// 4. 存储 + recall 读回（卡 + 原文）
{
    T.ensureDirs();
    const card = makeCard('tm-store', { status: 'closed', closedAt: new Date().toISOString() });
    card.card.result = '召回目标结果';
    T.saveCard(card);
    T.appendRaw('tm-store', { t: 'now', tool: 'pwsh', args: '{"command":"ls"}' });
    T.appendRaw('tm-store', { t: 'now', tool: 'read', args: '{"file_path":"a"}' });

    const back = T.loadCard('tm-store');
    ok('4a 卡读回一致', back && back.card.result === '召回目标结果');
    const raw = T.readRaw('tm-store', 10);
    ok('4b 原文读回 2 条', raw.length === 2 && raw[1].tool === 'read', JSON.stringify(raw));
    ok('4c 原文有行数', T.rawCount('tm-store') === 2);
}

// 5. 父卡只记子卡 id
{
    const parent = makeCard('tm-parent', { status: 'open' });
    T.saveCard(parent);
    const child = makeCard('tm-child', { status: 'closed', parentId: 'tm-parent', closedAt: new Date().toISOString() });
    child.card.result = '子任务细节：改了 7 个文件、跑了 3 次测试';
    T.saveCard(child);

    const p = T.loadCard('tm-parent');
    p.childIds.push('tm-child');
    T.saveCard(p);

    const raw = fs.readFileSync(path.join(home, 'task-memory', 'tasks', 'tm-parent.json'), 'utf8');
    ok('5a 父卡里有子卡 id', raw.includes('tm-child'));
    ok('5b 父卡不含子任务细节', !raw.includes('改了 7 个文件'), raw.slice(0, 120));
}

// 6. 墓碑一行索引
{
    const card = makeCard('tm-tomb', { status: 'closed', closedAt: new Date().toISOString() });
    card.card.result = '墓碑摘要\n带换行';
    const entries = T.upsertIndex(card);
    const e = entries.find((x) => x.id === 'tm-tomb');
    ok('6a 索引字段齐全', e && e.kind === 'task-card' && typeof e.tokens === 'number' && typeof e.pointer === 'string');
    ok('6b 摘要是一行', e && !String(e.summary).includes('\n'), JSON.stringify(e && e.summary));
    ok('6c 指针指向卡文件', e && e.pointer === 'task-memory/tasks/tm-tomb.json', e && e.pointer);
}

// 7. pin 不被换出 + 渲染只留一行摘要
{
    const closed = [];
    for (let i = 0; i < 6; i++) {
        const c = makeCard('tm-c' + i, { status: 'closed', closedAt: new Date(2026, 0, 1 + i).toISOString() });
        c.card.result = i === 0 ? '最早的但被 pin 的卡' : '第 ' + i + ' 张卡的完整结果正文'.repeat(8);
        c.pinned = i === 0;
        closed.push(c);
    }
    const { closed: chosen, dropped } = T.selectRendered(null, closed, 3);
    ok('7a pin 的卡保留', chosen.some((c) => c.id === 'tm-c0'), chosen.map((c) => c.id).join(','));
    ok('7b 超出上限被丢', dropped > 0, `dropped=${dropped}`);

    const block = T.renderBlock({ openTask: null, closedCards: closed, keyFacts: [], maxClosedCards: 3 });
    ok('7c 渲染里只有一行摘要（无过程全文）', block.includes('tm-c0') && !block.includes('完整结果正文'.repeat(8)), block.slice(0, 90).replace(/\n/g, ' | '));
}

// 8. 门控
{
    const off = { requireActiveTask: false };
    ok('8a 关闭时放行', T.gateDeny(off, false, 'pwsh') === null);
    const on = { requireActiveTask: true };
    ok('8b 开启且无任务 → 拒普通工具', /task_open/.test(T.gateDeny(on, false, 'pwsh') || ''));
    ok('8c 开启且有任务 → 放行', T.gateDeny(on, true, 'pwsh') === null);
    ok('8d task_* 永远放行', T.gateDeny(on, false, 'task_open') === null && T.gateDeny(on, false, 'task_close') === null);
}

const total = pass + fail;
console.log(`目录 ${home}`);
console.log(`RESULT: ${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);