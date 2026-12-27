import { CloudHostManager } from './lib/manager.js';

export const name = 'dsh-cloud-host-manager';
export const inject = ['tools'];

const OUTPUT = {
  type: 'object',
  additionalProperties: true,
  properties: { ok: { type: 'boolean' } },
};

const HOST_PARAM = {
  type: 'string',
  description: '目标云主机：配置的别名、hostId 或 title；省略时用配置的默认云主机。有多台且未配置时必须显式指定，插件不会猜。',
};

function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function makeTool({ name, description, parameters, run }) {
  return {
    name,
    description,
    parameters,
    output: { schema: OUTPUT, render },
    async execute(args, exec) {
      return await run(args && typeof args === 'object' ? args : {}, exec || {});
    },
  };
}

export function buildTools(manager) {
  return [
    makeTool({
      name: 'cloud_host_status',
      description:
        '查云主机与云上 DSH 的状态：云主机 online、engine.state、资源/启动时间/活动摘要和最近操作。'
        + '默认只读，不唤醒主机、不取终端票、不取门禁码；probe=true 时额外对公网 3300 根路径做无凭据探针，'
        + '仅 403 且含 DOOR_DENIED 表示门禁就绪。不会运行 up.sh 或 rebuild。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          host: HOST_PARAM,
          probe: { type: 'boolean', description: '是否额外探测公网 3300 门禁；默认 false。' },
        },
      },
      run: (args, exec) => manager.status(args, exec),
    }),
    makeTool({
      name: 'cloud_host_connect',
      description:
        '连接云主机：唤醒主机（openHostView）、取终端票并验证终端通道；若公网门禁已就绪，则读取最新 dsh URL 与门禁 secret，'
        + '取一个新门禁码并返回可直接打开的入口 URL。不会运行 up.sh，也不会 rebuild；门禁未就绪时返回 dsh_not_ready，'
        + '请先让用户审批后调用 cloud_host_up。结果含短寿入口凭据，只在用户要求时调用。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { host: HOST_PARAM },
      },
      run: (args, exec) => manager.connect(args, exec),
    }),
    makeTool({
      name: 'cloud_host_rebuild',
      description:
        '重建现有云主机（高风险）：必须经过 DSH 人工审批；调用一次 ClawsGO rebuildHost，再轮询 getHostStatus 直到 engine.state=active。'
        + '会中断云上进程；/home/user 过去通常保留但接口未承诺。超时返回 rebuild_result_uncertain，绝不自动重试。成功后不自动 up.sh。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { host: HOST_PARAM },
      },
      run: (args, exec) => manager.rebuild(args, exec),
    }),
    makeTool({
      name: 'cloud_host_up',
      description:
        '在云主机上运行 bash ~/up.sh（高风险）：必须经过 DSH 人工审批。会重启门禁/终端服务，云上 DSH 会短暂断开。'
        + '只有脚本退出码 0、输出含 __UP_READY__ 且无 __UP_NOT_READY__，并且随后公网 3300 无码返回 403+DOOR_DENIED，才算成功。'
        + '断线或超时不自动重发。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { host: HOST_PARAM },
      },
      run: (args, exec) => manager.up(args, exec),
    }),
    makeTool({
      name: 'cloud_host_door',
      description:
        '按需取云上 DSH 的滚动门禁码和入口 URL。只在门禁已就绪时调用云上 /__token/door/code；会推进门禁计数器，不要轮询或预取。'
        + '返回的 code 与 entryUrl 会进入当前会话日志；secret 与 dsh token 不返回。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { host: HOST_PARAM },
      },
      run: (args, exec) => manager.door(args, exec),
    }),
    makeTool({
      name: 'cloud_host_auth',
      description:
        '管理云主机管理插件的 ClawsGO 凭据（一次性本机导入）。action=import 从本机 ClawsGO 桌面端本地存储或只含 token 的本机文件导入 token；'
        + '导入前先调用只读 getTeams 验证并接受 set-auth-token 轮转；过期 token 不会被当作成功导入。'
        + 'action=refresh/heartbeat 立即用只读 getTeams 自动续期/同步；token 不经参数或结果返回，保存在 DSH credentials 记录中。'
        + 'action=status 只看是否已配置，action=clear 清除。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['status', 'import', 'clear', 'refresh', 'heartbeat'], description: '默认 status；refresh/heartbeat 立即做一次只读续期。' },
          source: { type: 'string', enum: ['clawsgo', 'file'], description: 'import 的来源；省略时若有 path 用 file，否则 clawsgo。' },
          path: { type: 'string', description: 'source=file 时，本机只含 token 的文本文件路径。不要把 token 本身放进参数。' },
        },
      },
      run: (args, exec) => manager.auth(args, exec),
    }),
  ];
}

export async function apply(ctx, rawConfig = {}) {
  const manager = new CloudHostManager({ ctx, config: rawConfig || {} });
  const definitions = buildTools(manager);
  for (const definition of definitions) {
    ctx.effect(() => ctx.tools.register(definition), `dsh-cloud-host-manager: ${definition.name}`);
  }
  if (rawConfig?.smokeAnnounce === true) {
    console.log(`[dsh-cloud-host-manager] registered ${definitions.map((d) => d.name).join(', ')}`);
  }

  // Sliding-token keepalive. The desktop app only gets a new token from a
  // successful API response's set-auth-token header; a periodic read-only call
  // keeps that sliding refresh going without user-triggered cloud_host_* calls.
  if (manager.config.autoRefresh && manager.config.tokenHeartbeatMs > 0) {
    let stopped = false;
    let running = false;
    let controller = null;
    const tick = () => {
      if (stopped || running) return;
      running = true;
      controller = new AbortController();
      void manager.heartbeat({ signal: controller.signal }).finally(() => {
        running = false;
        controller = null;
      });
    };
    ctx.effect(() => {
      const initialTimer = setTimeout(tick, Math.max(0, manager.config.tokenHeartbeatInitialDelayMs));
      const intervalTimer = setInterval(tick, manager.config.tokenHeartbeatMs);
      initialTimer.unref?.();
      intervalTimer.unref?.();
      return () => {
        stopped = true;
        clearTimeout(initialTimer);
        clearInterval(intervalTimer);
        try { controller?.abort(); } catch { /* ignore */ }
      };
    }, 'dsh-cloud-host-manager: token heartbeat');
  }
}

export { CloudHostManager };
