/**
 * dsh-git-hub —— Git / GitHub 能力，从 dsh-picophone 拆出来的独立插件
 * ===========================================================================
 * 拆分理由（基准②「依赖与职责同域」）：台的职责是"板子"，不是"仓库"。
 * 原来 pico_git / pico_github 混在 dsh-picophone 里（index.js:2032 opGit、
 * index.js:2314 opGithub），台架插件因此带出了 git 凭据与 GitHub 网络访问两种
 * 与板子无关的能力。这里把它们独立成插件，两边各自只做本职。
 *
 * 四个工具：
 *   git_status  dir?                  分支 / 改动 / 最近一次提交
 *   git_commit  dir, message, add?    暂存并提交，返回 sha
 *   git_push    dir, remote?, branch? 推送
 *   github_api  url, raw?             加速器优先，失败退回直连
 *
 * ── 安全约定（本项目铁律）───────────────────────────────────────────────
 * 1. **永不拼 shell**：所有外部命令一律 execFile(文件, 参数数组) —— execFile 默认
 *    不经 shell，参数里带 `;` `|` `$()` 也只是一个普通字符串。这是结构性保证，
 *    不依赖调用方自觉。
 * 2. **标识符与散文分开校验**：分支名 / remote / 路径这类"标识符"额外拒绝 shell
 *    元字符；提交信息是自然语言，允许空格与标点，只拒绝 NUL 与换行（换行会让
 *    git 把一段话拆成多条命令）。
 * 3. **路径必须真实存在且是目录**：不接受"不存在就建"，避免手滑把整个盘当仓库。
 *
 * 依赖注入：createHandlers({runGit, httpGet}) 让测试可以在不起 git、不联网的前提下
 * 覆盖成功 / 参数错 / 路径不存在 / 加速器回退 / 注入被挡五类分支。
 */
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import https from 'node:https';

export const name = 'dsh-git-hub';
export const inject = ['tools'];

/** git 命令默认超时。 */
const GIT_TIMEOUT_MS = 120_000;
/** GitHub 请求默认超时。 */
const GITHUB_TIMEOUT_MS = 30_000;
/** 单次输出上限，防止 git log 之类把内存吃穿。 */
const MAX_BUFFER = 4 * 1024 * 1024;

/**
 * 这些字符只对"标识符"（分支名、remote、路径）有害。
 *
 * 提交信息不套这一条：`fix: a & b` 是正常的提交信息，把 `&` 也拒掉等于逼人改词。
 * 提交信息的安全由"不经 shell"保证，不由字符黑名单保证。
 */
export const SHELL_META = /[;&|<>`$(){}[\]!*?~"'\\\r\n]/;

/** 参数错误统一用这个类型抛出，工具层转成 {ok:false}。 */
export class ArgError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArgError';
    this.code = 'bad_argument';
  }
}

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

/**
 * 校验"标识符"类参数：非空、不含 NUL/换行、不含 shell 元字符、长度受限。
 *
 * @param {string} label 给用户看的参数名
 * @param {string} value 原始值
 * @param {{max?: number, fallback?: string}} opts max = 长度上限；fallback = 空值时用它
 */
export function assertIdentifier(label, value, { max = 200, fallback = '' } = {}) {
  if (isBlank(value)) {
    if (fallback !== '') return fallback;
    throw new ArgError(`${label} 不能为空`);
  }
  const text = String(value).trim();
  if (text.length > max) throw new ArgError(`${label} 太长（${text.length} > ${max}）`);
  if (text.includes('\0')) throw new ArgError(`${label} 含 NUL 字符`);
  const meta = text.match(SHELL_META);
  if (meta) throw new ArgError(`${label} 含不允许的字符 ${JSON.stringify(meta[0])}（不接受 shell 元字符）`);
  return text;
}

/**
 * 校验"散文"类参数（提交信息）：只挡 NUL 与换行。
 *
 * @param {string} value 提交信息
 * @param {{max?: number}} opts 长度上限
 */
export function assertMessage(value, { max = 4000 } = {}) {
  if (isBlank(value)) throw new ArgError('message 不能为空');
  const text = String(value);
  if (text.includes('\0')) throw new ArgError('message 含 NUL 字符');
  if (/[\r\n]/.test(text)) throw new ArgError('message 不能含换行（会被 git 拆成多条命令）');
  if (text.length > max) throw new ArgError(`message 太长（${text.length} > ${max}）`);
  return text;
}

/**
 * 解析仓库目录：必须是已存在的目录。
 *
 * @param {string|undefined} dir 用户给的值；省略时用进程当前目录
 * @returns {string} 绝对路径
 */
export function resolveProjectDir(dir) {
  const raw = isBlank(dir) ? process.cwd() : String(dir).trim();
  if (raw.includes('\0')) throw new ArgError('dir 含 NUL 字符');
  const abs = path.resolve(raw);
  if (!existsSync(abs)) throw new ArgError(`目录不存在：${abs}`);
  let st;
  try {
    st = statSync(abs);
  } catch (error) {
    throw new ArgError(`无法读取目录：${abs}（${(error && error.message) || error}）`);
  }
  if (!st.isDirectory()) throw new ArgError(`不是目录：${abs}`);
  return abs;
}

/**
 * 把各种写法归一成可请求的 URL。
 *
 * 与 picophone 的老实现保持一致的三条捷径：`/rate_limit` → api.github.com、
 * `owner/repo` → github.com、其它裸串 → api.github.com。只放行 http/https，
 * 免得有人传 `file://` 之类把本机文件读出来。
 *
 * @param {string} value 用户输入
 */
export function normalizeGithubUrl(value) {
  const v = String(value ?? '').trim();
  if (v === '') throw new ArgError('url 不能为空');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
    let parsed;
    try {
      parsed = new URL(v);
    } catch {
      throw new ArgError(`url 无法解析：${v}`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new ArgError(`只允许 http/https，收到 ${parsed.protocol}`);
    }
    return parsed.toString();
  }
  if (v.startsWith('/')) return `https://api.github.com${v}`;
  if (/^[^/\s]+\/[^/\s]+$/.test(v)) return `https://github.com/${v}`;
  return `https://api.github.com/${v}`;
}

/**
 * 默认的 git 执行器：execFile + 参数数组，**不经过 shell**。
 *
 * @param {string} cwd 工作目录
 * @param {string[]} args 参数（第一个是 git 的子命令）
 * @returns {Promise<{ok:boolean, code:number|null, stdout:string, stderr:string}>}
 */
export function runGitProcess(cwd, args) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error && typeof error.code === 'number' ? error.code : (error ? 1 : 0),
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          spawnError: error && typeof error.code === 'string' ? error.message : null,
        });
      },
    );
  });
}

/**
 * 默认的 HTTP 取数器。
 *
 * 为什么要自己实现而不用 fetch：
 *   1. hosts 把 github 域名指到 127.0.0.1，由本机加速器在 443 上终止 TLS 再转发，
 *      加速器证书没有吊销列表，schannel/.NET 与 fetch 都会报 SSL/REVOCATION 失败；
 *   2. DSH 的 web_fetch 拒绝解析到非公网 IP，直接报错。
 * 所以加速器这一路用 node:https + rejectUnauthorized:false（加速器是设计上的 MITM），
 * 直连那一路保持完整校验。
 *
 * @param {string} url 目标
 * @param {{raw?: boolean, timeoutMs?: number, insecure?: boolean, hops?: number}} opts
 */
export function httpGet(url, opts = {}) {
  const hops = opts.hops ?? 0;
  const timeoutMs = opts.timeoutMs ?? GITHUB_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'GET',
        rejectUnauthorized: opts.insecure !== true ? true : false,
        headers: {
          'User-Agent': 'dsh-git-hub',
          Accept: opts.raw ? '*/*' : 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        // 跟随重定向（GitHub 的 raw / archive 都会跳），最多 5 跳。
        if (status >= 300 && status < 400 && typeof location === 'string' && hops < 5) {
          res.resume();
          httpGet(new URL(location, url).toString(), { ...opts, hops: hops + 1 }).then(resolve, reject);
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error(`请求超时（${timeoutMs} ms）`)));
    req.on('error', reject);
    req.end();
  });
}

const line = (s) => String(s ?? '').replace(/\s+$/, '');
const trimOut = (s) => line(s).trim();

/**
 * 构造四个工具的处理器。deps 让测试可以不碰真 git / 真网络。
 *
 * @param {{runGit?: Function, httpGet?: Function}} deps
 */
export function createHandlers(deps = {}) {
  const runGit = deps.runGit ?? runGitProcess;
  const get = deps.httpGet ?? httpGet;

  /** 统一把异常收成 {ok:false, text}，别让 ArgError 冒到工具层变成崩溃。 */
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ArgError) return { ok: false, error: error.message, text: error.message };
      return { ok: false, error: String((error && error.message) || error), text: `执行失败：${String((error && error.message) || error)}` };
    }
  };

  /** git_status —— 分支 / 改动 / 最近一次提交。 */
  const git_status = (args = {}) => guard(async () => {
    const dir = resolveProjectDir(args.dir);
    const short = await runGit(dir, ['-C', dir, 'status', '--short', '--branch']);
    if (!short.ok && short.spawnError) return { ok: false, dir, error: short.spawnError, text: `git 无法执行：${short.spawnError}` };
    const last = await runGit(dir, ['-C', dir, 'log', '-1', '--pretty=format:%h %s']);
    const branch = await runGit(dir, ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']);
    const changed = trimOut(short.stdout).split('\n').filter((l) => l && !l.startsWith('##'));
    return {
      ok: short.ok,
      dir,
      branch: trimOut(branch.stdout),
      changed,
      changedCount: changed.length,
      lastCommit: trimOut(last.stdout),
      text: [
        `仓库：${dir}`,
        `分支：${trimOut(branch.stdout) || '(未知)'}`,
        `改动：${changed.length} 个文件`,
        ...changed.slice(0, 40).map((l) => `  ${l}`),
        `最近提交：${trimOut(last.stdout) || '(无)'}`,
      ].join('\n'),
    };
  });

  /** git_commit —— 可选 add -A，然后提交，返回 sha。 */
  const git_commit = (args = {}) => guard(async () => {
    const dir = resolveProjectDir(args.dir);
    // 提交信息是散文：不套 shell 元字符黑名单，只挡 NUL/换行。
    const message = assertMessage(args.message);
    if (args.add === true) {
      const added = await runGit(dir, ['-C', dir, 'add', '-A']);
      if (!added.ok) return { ok: false, dir, text: `git add 失败：${trimOut(added.stderr) || trimOut(added.stdout)}` };
    }
    const committed = await runGit(dir, ['-C', dir, 'commit', '-m', message]);
    if (!committed.ok) {
      return { ok: false, dir, text: `git commit 失败：${trimOut(committed.stderr) || trimOut(committed.stdout) || '(无输出)'}` };
    }
    const sha = await runGit(dir, ['-C', dir, 'rev-parse', 'HEAD']);
    return {
      ok: true,
      dir,
      sha: trimOut(sha.stdout),
      text: `已提交 ${trimOut(sha.stdout)}\n${trimOut(committed.stdout)}`,
    };
  });

  /** git_push —— 默认 origin + 当前分支。 */
  const git_push = (args = {}) => guard(async () => {
    const dir = resolveProjectDir(args.dir);
    // remote / branch 是标识符：走严格校验，`main; rm -rf /` 在这里就被挡掉。
    const remote = assertIdentifier('remote', args.remote, { fallback: 'origin', max: 100 });
    let branch = isBlank(args.branch) ? '' : assertIdentifier('branch', args.branch, { max: 200 });
    if (branch === '') {
      const cur = await runGit(dir, ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']);
      branch = trimOut(cur.stdout);
      if (branch === '') return { ok: false, dir, text: '无法确定当前分支，请显式给 branch' };
    }
    const pushed = await runGit(dir, ['-C', dir, 'push', remote, branch]);
    return {
      ok: pushed.ok,
      dir,
      remote,
      branch,
      text: pushed.ok
        ? `已推送 ${remote} ${branch}\n${trimOut(pushed.stderr) || trimOut(pushed.stdout)}`
        : `推送失败：${trimOut(pushed.stderr) || trimOut(pushed.stdout) || '(无输出)'}`,
    };
  });

  /** github_api —— 加速器优先，失败退回直连。 */
  const github_api = (args = {}) => guard(async () => {
    const target = normalizeGithubUrl(args.url);
    const raw = args.raw === true;
    const timeoutMs = Number.isFinite(args.timeoutMs) ? Math.max(1000, args.timeoutMs) : GITHUB_TIMEOUT_MS;
    const attempts = [];
    // 第一路：本机加速器（证书是设计上的 MITM，只对这一路放开校验）。
    try {
      const res = await get(target, { raw, timeoutMs, insecure: true });
      attempts.push({ route: 'accelerator', ok: true, status: res.status });
      return {
        ok: res.status >= 200 && res.status < 300,
        route: 'accelerator',
        status: res.status,
        url: target,
        text: `GET ${target}（加速器）\nHTTP ${res.status}  ${Buffer.byteLength(res.body ?? '', 'utf8')} B\n${'-'.repeat(40)}\n${res.body ?? ''}`,
      };
    } catch (error) {
      attempts.push({ route: 'accelerator', ok: false, error: String((error && error.message) || error) });
    }
    // 第二路：直连（完整证书校验）。
    try {
      const res = await get(target, { raw, timeoutMs, insecure: false });
      attempts.push({ route: 'direct', ok: true, status: res.status });
      return {
        ok: res.status >= 200 && res.status < 300,
        route: 'direct',
        status: res.status,
        url: target,
        attempts,
        text: `GET ${target}（直连，加速器那一路失败）\nHTTP ${res.status}  ${Buffer.byteLength(res.body ?? '', 'utf8')} B\n${'-'.repeat(40)}\n${res.body ?? ''}`,
      };
    } catch (error) {
      attempts.push({ route: 'direct', ok: false, error: String((error && error.message) || error) });
      return {
        ok: false,
        url: target,
        attempts,
        text: `GET ${target}\n两路都失败：\n  加速器：${attempts[0].error}\n  直连：${attempts[1].error}\n` +
          '（加速器没启动时 hosts 把域名指到 127.0.0.1，两路都必然连不上；启动 Steam++ 后重试）',
      };
    }
  });

  return { git_status, git_commit, git_push, github_api };
}

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_a, v) => [{ type: 'text', text: typeof v?.text === 'string' ? v.text : JSON.stringify(v) }],
};

/** 四个工具的定义（名字不带点、不带空格）。 */
export const TOOLS = [
  {
    name: 'git_status',
    description: 'Show a repository\'s current branch, changed files and last commit. Read-only.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { dir: { type: 'string', description: '仓库目录（默认当前工作目录）' } },
    },
    output: OUTPUT,
    handler: 'git_status',
  },
  {
    name: 'git_commit',
    description: 'Stage (add -A, optional) and commit, returning the new commit sha.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        dir: { type: 'string', description: '仓库目录（默认当前工作目录）' },
        message: { type: 'string', description: '提交信息（不允许换行）' },
        add: { type: 'boolean', description: '提交前先 git add -A（默认 false）' },
      },
      required: ['message'],
    },
    output: OUTPUT,
    handler: 'git_commit',
  },
  {
    name: 'git_push',
    description: 'Push a branch to a remote. Defaults: origin and the current branch.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        dir: { type: 'string', description: '仓库目录（默认当前工作目录）' },
        remote: { type: 'string', description: '远端名（默认 origin）' },
        branch: { type: 'string', description: '分支名（默认当前分支）' },
      },
    },
    output: OUTPUT,
    handler: 'git_push',
  },
  {
    name: 'github_api',
    description: 'GET a GitHub URL through the local accelerator first, then fall back to a direct connection.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        url: { type: 'string', description: '完整 URL、/rate_limit 这样的 API 路径，或 owner/repo' },
        raw: { type: 'boolean', description: '用 Accept: */* 取原始内容（原始文件、网页）' },
      },
      required: ['url'],
    },
    output: OUTPUT,
    handler: 'github_api',
  },
];

export function apply(ctx) {
  const handlers = createHandlers();
  for (const def of TOOLS) {
    const tool = {
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      output: def.output,
      execute: (args) => handlers[def.handler](args ?? {}),
    };
    ctx.effect(() => ctx.tools.register(tool), `dsh-git-hub: ${def.name}`);
  }
}
