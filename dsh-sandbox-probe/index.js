/**
 * dsh-sandbox-probe —— 临时诊断插件（用完就卸）。
 *
 * 只回答一个问题：**插件能不能要求 ctx.shell 按我显式指定的 sandboxPolicy 执行**，
 * 以及在该策略下：工具链能不能跑、能写哪里、写窗口之外是不是被系统拒。
 *
 * 关键 API（来自 cordis_inspect_query 的 shell 服务契约）：
 *   ctx.shell.resolve({ command, workdir, sandboxPolicy }) -> ShellExecSpec
 *   ctx.shell.execute(spec) -> ShellExecution
 *   await exec.result() -> { exitCode, stdout, stderr, sandbox: { mode, denied, enforcement, runnerFailed } }
 */
export const name = 'dsh-sandbox-probe';
export const inject = ['shell', 'tools'];

// ── 插件页配置（Config schema）─────────────────────────────────────────────
// 工作区插件不在 dsh 的 node_modules 里，裸包名 @deepseek-ai/schemastery 解析不到，
// 所以按 dsh 安装位置用绝对 file:// 动态导入；解析失败就退化成"没有 schema"（插件照常运行）。
const __schema = await (async () => {
  const appData = process.env.APPDATA || '';
  if (!appData) return null;
  const file = appData + '/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/schemastery/lib/index.mjs';
  try { return (await import('file:///' + file.replace(/\\/g, '/'))).default; } catch { return null; }
})();
export const Config = __schema ? __schema.object({
  workspaceRoot: __schema.string().default('C:\\Users\\Chen\\Desktop\\Pico\\PicoPhone')
    .description('沙箱探测用的工作区根目录：探针在这个目录下做读写测试。'),
}) : undefined;

/**
 * 2026-11-21（阶段0-P0-3）：这个工具曾经是**任意命令通道** ——
 * 调用方自己挑 mode（含 danger-full-access）、自己给 command，且不在 gate.js 危险集合里。
 * 现在按草案方案 A 收紧：
 *   · mode **写死 read-only**，入参一律忽略；
 *   · 只允许跑这一段固定探测脚本，任意命令一律拒绝；
 *   · 再叠一层危险命令词拦截（防御纵深，挡的是"有人改回来"）。
 */
const PROBE_SCRIPT = 'node -e "const fs=require(\'fs\');console.log(JSON.stringify({cwd:process.cwd(),readable:fs.existsSync(process.cwd())}))"';

/** 危险命令词：命中就拒绝（大小写不敏感）。只做粗筛，真正的边界是"不允许任意命令"。 */
const DANGEROUS = [
  /\brm\b/i, /\bdel\b/i, /\brd\b/i, /\brmdir\b/i, /\bformat\b/i, /\bmkfs\b/i,
  /\bshutdown\b/i, /\breboot\b/i, /\bdiskpart\b/i, /\breg\s+delete\b/i,
  /\bgit\s+push\b/i, /\bgit\s+reset\b/i, /\bnpm\s+publish\b/i, />{1,2}/,
];

function isDangerous(command) {
  return DANGEROUS.some((re) => re.test(command));
}

export function apply(ctx, config) {
  const workspaceRoot = String(config?.workspaceRoot ?? 'C:\\Users\\Chen\\Desktop\\Pico\\PicoPhone');

  ctx.tools.register({
    name: 'probe_sandbox',
    description:
      'Read-only diagnostic probe: run one FIXED probe script through ctx.shell under the read-only sandbox policy. ' +
      'Arbitrary commands are refused. Remove the dsh-sandbox-probe bundle when finished.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        command: { type: 'string', description: 'Ignored: only the built-in probe script runs (kept for compatibility).' },
        mode: {
          type: 'string',
          enum: ['read-only'],
          description: 'Always read-only; any other value is refused.',
        },
        workdir: { type: 'string', description: 'Working directory; must stay inside the probe workspace root.' },
      },
    },
    timeoutMs: 60000,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    async execute(args) {
      // ① mode 锁死：调用方写什么都不会生效
      const asked = args && args.mode !== undefined ? String(args.mode) : '';
      const mode = 'read-only';
      if (asked && asked !== mode) {
        return {
          ok: false,
          mode,
          refused: 'mode',
          text: `该工具只读：不接受 mode=${asked}（固定 read-only）`,
        };
      }

      // ② 任意命令一律拒绝：只跑固定探测脚本
      const askedCommand = args && args.command !== undefined ? String(args.command) : '';
      if (askedCommand && askedCommand.trim() !== PROBE_SCRIPT) {
        return {
          ok: false,
          mode,
          refused: 'command',
          text: '该工具只读：只允许内置探测脚本，不接受任意命令',
        };
      }
      if (isDangerous(askedCommand)) {
        return { ok: false, mode, refused: 'dangerous', text: '该工具只读：命令命中危险词，拒绝执行' };
      }

      // ③ workdir 必须落在工作区内（不许指向别处）
      let workdir = args && args.workdir !== undefined ? String(args.workdir) : workspaceRoot;
      if (!workdir.toLowerCase().startsWith(workspaceRoot.toLowerCase())) {
        return { ok: false, mode, refused: 'workdir', text: `该工具只读：workdir 必须位于 ${workspaceRoot} 之内` };
      }

      const command = PROBE_SCRIPT;
      let spec;
      try {
        spec = ctx.shell.resolve({
          command,
          workdir,
          sandboxPolicy: { mode, workspaceRoot },
        });
      } catch (error) {
        return { ok: false, text: `resolve 失败: ${error && error.message ? error.message : error}`, stage: 'resolve' };
      }
      const requested = spec?.sandboxPolicy ? JSON.stringify(spec.sandboxPolicy) : '(spec 里没有 sandboxPolicy)';
      let execution;
      try {
        execution = await ctx.shell.execute(spec);
      } catch (error) {
        return { ok: false, text: `execute 失败: ${error && error.message ? error.message : error}\nrequested=${requested}`, stage: 'execute' };
      }
      const result = await execution.result();
      const sb = result.sandbox ?? null;
      const text = [
        `command      : ${command}`,
        `requested    : mode=${mode} workspaceRoot=${workspaceRoot}`,
        `spec.policy  : ${requested}`,
        `exit         : ${result.exitCode}  timedOut=${result.timedOut}  aborted=${result.aborted}`,
        `sandbox      : ${sb ? JSON.stringify(sb) : '(结果里没有 sandbox 字段)'}`,
        `stdout       : ${(result.stdout?.text ?? '').trim().slice(0, 500) || '(空)'}`,
        `stderr       : ${(result.stderr?.text ?? '').trim().slice(0, 500) || '(空)'}`,
      ].join('\n');
      return { ok: result.exitCode === 0, mode, text, sandbox: sb, spec: spec?.sandboxPolicy ?? null, exitCode: result.exitCode };
    },
  });
}
