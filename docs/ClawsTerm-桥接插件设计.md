# ClawsTerm 桥接插件 — 设计草案

目标：手机发来的消息（文字/图片）自动进入**同一个 DSH 会话**，并把该会话的回答同步到画面帧，
手机端只做「聊天界面 + 两个通道」。

## 关键 API（本机 inspect 实测，Host 服务）

| 能力 | 调用 |
|---|---|
| 取已存在的 Agent | `ctx.agents.get(sessionId)` |
| 向该会话投递消息 | `ctx.subagents.sendMessage(sender: Agent, targetId: SessionId, content: ContentBlock[], options)` |
| 新建/恢复 Agent | `ctx.agents.create(options)` / `ctx.agents.resume(options)` |
| 会话工作目录 | `ctx.workingDirectory.get(session)` |
| 文件上传落盘 | `ctx.fileUploads.uploadStream({ sessionId, data, name })` |
| 执行斜杠命令 | `ctx.commands.execute(agent, line, attachments, signal)` |
| 定时轮询 | `ctx.timer.interval(cb, ms)`（cordis-plugin-timer 已启用） |

## 插件职责（Host-only bundle）

1. `apply(ctx, config)` 里用 `ctx.timer.interval` 每 500ms 轮询 inbox 目录（config 可配）；
2. 发现新的 `msg-*.json`（手机上传）→ 解析 `{text, images:[path]}`；
3. `const agent = ctx.agents.get(config.sessionId)`；取不到就 `ctx.agents.create(...)` 新建并记住 id；
4. `ctx.subagents.sendMessage(agent, sessionId, [{ type: 'text', text }], { ... })`；
5. 同时监听该会话的助手输出（通过 Session log 事件），把最新文本写入 `/tmp/vmodem_in.bin`（picture 通道的载荷）；
6. 所有状态写 `~/.dsh/storages/<plugin>/state.json`，重启可续。

## 待确认

- `sendMessage` 的 `options` 必填字段（需查 Service 精确签名：`cordis_inspect_query` service=subagents）；
- 监听助手输出的正确事件名（`Event.listEvents` 里找 session/message 相关）；
- 容器里没有 plugin_manager，落地方式：把 bundle 目录拷进 `~/.dsh/profiles/web/node_modules/`，
  并在 `cordis.patch.yml` 增加一行（等价于 install_bundle 的效果）。

## 为什么不用 headless

`dsh --profile headless` 能一问一答，但容器缺 API key（凭据存储里无 `sk-`），
而网页版靠 ClawsGO 侧鉴权，无法复制到 headless。插件在网页会话进程内运行，天然复用其鉴权。

## 重要约束（inspect 实测）

`ctx.subagents.sendMessage(sender, targetId, content, options)` **只能发给 sender 的直接父级或直接可续子级**
（"direct parent or direct continuable child"）。也就是说**插件不能随便往任意会话塞消息**。

因此桥接插件应当**自己创建一个可续子 Agent**（用 `ctx.agents.create` / `ctx.subagents.startActivation`
的 `continuable` 模式），让"手机对话"固定落在**这个子会话**里：

- 连续对话：始终对同一个 childSessionId 投递，天然满足"一个会话里连续聊"；
- 回答回流：监听该子 Agent 的 `assistant/message` 事件（`SessionEventMap` 里已确认存在），
  取最后的 text block 写入画面帧载荷。

另：`SubagentPromptRequest { parentSessionId, childSessionId, mode:'continuable', delivery:'queue'|'steer' }`
是它的 Remote 形态，若插件需要跨进程也能用。

## 落地方案（已确认可行）

利用"直接父子"这一约束本身来达成目的：

1. `const roots = ctx.agents.roots()` 取当前工作区根会话（用户正在用的那个）；
2. `ctx.agents.createAgent(ctx, { sessionId: <新的 session-uuid>, parentAgent: roots[0], meta: { parentSession: roots[0].id } })`
   建一个**子 Agent**（不跑回合，只作为"合法发送者"存在）；
3. `ctx.subagents.sendMessage(child, roots[0].id, [{ type: 'text', text }], { signal })`
   → 消息进入用户**同一个会话**（连续对话，不换会话）；
4. 监听该会话的 `assistant/message` 事件（`SessionEventMap` 已确认），
   取最后 text block 写入画面帧载荷 `/tmp/vmodem_in.bin`；
5. 图片：`ctx.attachments.saveImage(...)` 得到 `ImageAttachmentRef`，作为 `{type:'image', attachment}` 一并投递。

状态文件：`~/.dsh/storages/clawsterm-bridge/state.json` 记录 childSessionId 与已处理消息，重启可续。

## 会话/工作区命令（v0.3 起）

手机对话框里直接输入命令即可，不需要额外界面：

| 命令 | 作用 |
|---|---|
| `/new` | 在默认工作区新建会话并切换 |
| `/ws <目录>` | 在指定目录（工作区）新建会话并切换 |
| `/list` | 列出会话，`*` 标记当前 |
| 其他文本 | 投递到当前会话（连续对话） |

实现要点：
- 会话用 `agentLoop.create(id, {}, { cwd })` 建，`cwd` 就是工作区；
- 每个会话配一个**信使子 Agent**（`agents.createAgent({ parentAgent: 会话Agent })`），
  由信使调用 `subagents.sendMessage(信使, 会话id, ...)`，满足"直接父子"的投递约束；
- 会话表与当前会话持久化到 `~/.dsh/storages/clawsterm-bridge/state.json`。
