# dsh-user-quote · 用户语言库

> 目的：让"用户说过这句话"变成**可以查证的事实**，而不是 Agent 的转述。

## 为什么需要它

Agent 转发、总结、复述用户的话时，都可能走样——这次的项目里就出现过"用户指令很清晰，执行出来却歪了"。这个库把举证方式改掉：

**Agent 不许复述。它只能问：你要倒数第几句？**

## 三个工具

| 工具 | 参数 | 作用 |
|---|---|---|
| `quote_ask` | `nthFromEnd`（必填）、`sessionId?` | 库自己去会话日志取"倒数第 N 条真人消息"，回**开头 20 个字** + 确认号 |
| `quote_confirm` | `confirmId` | 确认位置正确 → 再核一次日志 → 签发 **两位十六进制 token** |
| `quote_verify` | `token` | 任何 Agent 拿 token 来查 → 库**重新读日志**复核 → 确有其事 / 作废 |

## 全局语义（2026-11-19 用户补充）

**所有会话通用同一个 token 表，所有会话查出来的结果必须完全一致。**

- token 表是**全局单表**：`%DSH_HOME%\user-quote\tokens.json`，不在任何会话目录下；
- `quote_verify` 不看调用者是谁，只认 token 与原始日志 ⇒ 谁查都一样；
- 返回固定包含 `sessionId / seq / preview / issuedAt`，可直接对外举证；
- 代价：两位十六进制只有 256 个值，**全局高频签发会撞**，撞了以后签的那个为准（按时间循环）。旧值失效，不接受"以前查过"作为依据。

## 三条硬规矩

1. **只认真人**：只看 `user/message` 且 `data.source.kind === 'user'`；Agent 之间的转发（`agent-message`）不算。
2. **只发 20 字**：确认时只给前 20 字，够认位置，不够冒充全文。
3. **token 短且会循环**：两位十六进制（256 个一循环，按签发时间递增），旧的会被同值覆盖而失效。

## 数据

- 状态与台账：`%DSH_HOME%\user-quote\`（`tokens.json`、`pending.json`、`quote.log`）
- token 记录只存 **sha256 哈希 + 前 20 字 + 出处**，不存全文。

## 自测

```
node --check index.js
node selftest.mjs [sessionId]
```

覆盖：定位日志、只取真人消息、seq 升序、倒数字段正确、token 格式、256 循环、记录含哈希不含全文。

## 已知限制

- 只认**当前磁盘上的会话日志**；会话被清理后，旧 token 复核会失败（这是对的——证据没了就不该再作数）。
- 跨工作区取证需要传 `sessionId`，库会在所有 workspace 目录下找它。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-user-quote"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-user-quote` 一次装好 junction 与挂载行。
