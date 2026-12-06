/**
 * dsh-git-hub 自测
 * ---------------------------------------------------------------------------
 * 用依赖注入跑，不需要真仓库、不联网：
 *   · runGit  → 记录 argv 并返回预设输出
 *   · httpGet → 第一次抛错、第二次成功，用来验证加速器→直连的回退
 *
 * 跑法：node test/git-hub.test.mjs
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  createHandlers, normalizeGithubUrl, assertIdentifier, assertMessage,
  resolveProjectDir, ArgError, TOOLS,
} from '../index.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('PASS', name); }
  else { fail += 1; console.log('FAIL', name, extra); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-hub-'));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo, { recursive: true });
const notDir = path.join(tmp, 'file.txt');
fs.writeFileSync(notDir, 'x', 'utf8');

/** 记录每次调用的假 git：按 argv 里出现的子命令返回预设。 */
function makeFakeGit(overrides = {}) {
  const calls = [];
  const fake = async (cwd, argv) => {
    calls.push({ cwd, argv });
    const joined = argv.join(' ');
    for (const [needle, value] of Object.entries(overrides)) {
      if (joined.includes(needle)) return value;
    }
    return { ok: true, code: 0, stdout: '', stderr: '' };
  };
  fake.calls = calls;
  return fake;
}

// ── 1. 成功：git_status 读到分支 / 改动 / 最近提交 ─────────────────────
{
  const runGit = makeFakeGit({
    'status --short --branch': { ok: true, code: 0, stdout: '## main...origin/main\n M a.js\n?? b.js\n', stderr: '' },
    'log -1': { ok: true, code: 0, stdout: 'abc1234 修好了\n', stderr: '' },
    'rev-parse --abbrev-ref': { ok: true, code: 0, stdout: 'main\n', stderr: '' },
  });
  const h = createHandlers({ runGit });
  const r = await h.git_status({ dir: repo });
  ok('1 git_status 成功并解析出分支/改动/最近提交',
    r.ok === true && r.branch === 'main' && r.changedCount === 2 && r.lastCommit === 'abc1234 修好了',
    JSON.stringify({ branch: r.branch, changed: r.changed, last: r.lastCommit }));
  ok('1b 每次都带 -C 指定仓库（不改进程 cwd）',
    runGit.calls.every((c) => c.argv[0] === '-C' && c.argv[1] === path.resolve(repo)),
    JSON.stringify(runGit.calls[0]));
}

// ── 2. 参数错误：空提交信息 / 含换行 ───────────────────────────────────
{
  const h = createHandlers({ runGit: makeFakeGit() });
  const empty = await h.git_commit({ dir: repo, message: '   ' });
  ok('2 空 message 被拒', empty.ok === false && /message 不能为空/.test(empty.text), empty.text);
  const multi = await h.git_commit({ dir: repo, message: '第一行\n第二行' });
  ok('2b 含换行的 message 被拒（会被 git 拆成多条）', multi.ok === false && /不能含换行/.test(multi.text), multi.text);
}

// ── 3. 路径不存在 / 不是目录 ───────────────────────────────────────────
{
  const h = createHandlers({ runGit: makeFakeGit() });
  const missing = await h.git_status({ dir: path.join(tmp, 'nope') });
  ok('3 目录不存在被拒', missing.ok === false && /目录不存在/.test(missing.text), missing.text);
  const file = await h.git_status({ dir: notDir });
  ok('3b 路径是文件而非目录被拒', file.ok === false && /不是目录/.test(file.text), file.text);
}

// ── 4. 加速器失败 → 退回直连 ───────────────────────────────────────────
{
  const seen = [];
  const httpGet = async (url, opts) => {
    seen.push({ url, insecure: opts.insecure });
    if (opts.insecure === true) throw new Error('加速器没启动：ECONNREFUSED');
    return { status: 200, body: '{"ok":true}' };
  };
  const h = createHandlers({ runGit: makeFakeGit(), httpGet });
  const r = await h.github_api({ url: '/rate_limit' });
  ok('4 加速器失败后回退直连并成功',
    r.ok === true && r.route === 'direct' && r.status === 200 && r.text.includes('直连'),
    JSON.stringify({ route: r.route, seen }));
  ok('4b 先试加速器（insecure）再试直连（校验证书）',
    seen.length === 2 && seen[0].insecure === true && seen[1].insecure === false,
    JSON.stringify(seen));
}

// ── 4c. 两路都失败：如实报错，不静默 ──────────────────────────────────
{
  const httpGet = async () => { throw new Error('ECONNREFUSED'); };
  const h = createHandlers({ runGit: makeFakeGit(), httpGet });
  const r = await h.github_api({ url: '/rate_limit' });
  ok('4c 两路都失败时返回失败且两条原因都在', r.ok === false && r.attempts.length === 2 && /两路都失败/.test(r.text), r.text);
}

// ── 5. 注入尝试被挡 ───────────────────────────────────────────────────
{
  // 5a 分支名带 shell 元字符 → 参数校验直接拒，git 一次都不跑
  const runGit = makeFakeGit();
  const h = createHandlers({ runGit });
  const bad = await h.git_push({ dir: repo, branch: 'main; rm -rf /' });
  ok('5 分支名含 ; 被参数校验挡掉，git 未被调用',
    bad.ok === false && /不允许的字符/.test(bad.text) && runGit.calls.length === 0,
    JSON.stringify({ text: bad.text, calls: runGit.calls.length }));

  // 5b 提交信息带 shell 元字符 → 允许（自然语言），但必须作为「一个」argv 元素传进去
  const git2 = makeFakeGit({
    'rev-parse HEAD': { ok: true, code: 0, stdout: 'deadbee\n', stderr: '' },
    'commit -m': { ok: true, code: 0, stdout: '[main deadbee] ok\n', stderr: '' },
  });
  const h2 = createHandlers({ runGit: git2 });
  const payload = '修好了; rm -rf / # 别执行我';
  const r2 = await h2.git_commit({ dir: repo, message: payload });
  const commitCall = git2.calls.find((c) => c.argv.includes('commit'));
  ok('5b 提交信息里的 ; 不会被执行，整段作为单个参数传给 git',
    r2.ok === true && commitCall !== undefined && commitCall.argv[commitCall.argv.length - 1] === payload,
    JSON.stringify(commitCall && commitCall.argv));
  ok('5c 返回了 commit sha', r2.sha === 'deadbee', r2.sha);
}

// ── 6. URL 归一化与协议白名单 ─────────────────────────────────────────
{
  ok('6 /rate_limit → api.github.com',
    normalizeGithubUrl('/rate_limit') === 'https://api.github.com/rate_limit');
  ok('6b owner/repo → github.com',
    normalizeGithubUrl('deepseek-ai/dsh') === 'https://github.com/deepseek-ai/dsh');
  ok('6c 裸串 → api 路径',
    normalizeGithubUrl('repos/a/b') === 'https://api.github.com/repos/a/b');
  let threw = '';
  try { normalizeGithubUrl('file:///C:/Windows/win.ini'); } catch (e) { threw = e.message; }
  ok('6d file:// 被拒（不让它把本机文件读出来）', /只允许 http\/https/.test(threw), threw);
}

// ── 7. 直接校验器 ─────────────────────────────────────────────────────
{
  ok('7 assertIdentifier 空值用 fallback', assertIdentifier('remote', '', { fallback: 'origin' }) === 'origin');
  let t1 = '';
  try { assertIdentifier('branch', 'a|b'); } catch (e) { t1 = e.message; }
  ok('7b 标识符拒绝 | 和 $', /不允许的字符/.test(t1) && (() => { try { assertIdentifier('x', '$(id)'); return false; } catch { return true; } })());
  let t2 = '';
  try { assertMessage('正常的一句话，带标点；也可以有 & 和 $。'); } catch (e) { t2 = e.message; }
  ok('7c 散文允许标点与 & $（安全靠不经 shell，不靠字符黑名单）', t2 === '');
  let t3 = '';
  try { resolveProjectDir(path.join(tmp, 'nope')); } catch (e) { t3 = e instanceof ArgError ? e.code : 'wrong-type'; }
  ok('7d 路径校验抛的是 ArgError', t3 === 'bad_argument', t3);
}

// ── 8. 工具表形态 ─────────────────────────────────────────────────────
{
  const names = TOOLS.map((t) => t.name);
  ok('8 四个工具名齐全且都是 ASCII、无点无空格',
    JSON.stringify(names) === JSON.stringify(['git_status', 'git_commit', 'git_push', 'github_api'])
    && names.every((n) => /^[a-z][a-z0-9_]*$/.test(n)),
    JSON.stringify(names));
  ok('8b 每个工具都有 parameters 与 output', TOOLS.every((t) => t.parameters && t.output && typeof t.description === 'string'));

  // apply 注册：假 ctx 收工具
  const registered = [];
  const ctx = {
    tools: { register: (def) => { registered.push(def.name); return () => {}; } },
    effect: (fn) => { fn(); return () => {}; },
  };
  const mod = await import('../index.js');
  mod.apply(ctx);
  ok('8c apply 注册了 4 个工具', registered.length === 4, JSON.stringify(registered));
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exit(fail === 0 ? 0 : 1);
