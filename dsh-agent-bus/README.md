# dsh-agent-bus

## 2026-12-19 口径：问话 / 派活合并，发完即回，回话触发通知

- **一个接口 `cmd_send`**：问话与派活都用它；已删除 `await` / `expectsReply` 两个开关（不再是两种调用方式）。
- **发完立即返回**：`awaitReplies()`、`WAIT_PHASES_MS=[180000,600000]` 与旧的定时等回话全部删除。（2026-12-25 起的自动续派定时器是另一套：只在 turn/end 后按绑定任务排期，见下节。）
- **回话触发**（全部立即把 `【Agent 消息·reply】` 作为异步消息通知发起者，发起者 idle 也照样送达）：
  - worker 调 `returnOK()` → 回「回话·OK」；
  - worker 调 `returnQuestion({ message })`（也接受 `text`）→ 回「回话·question」+ 消息；
  - worker 啥都没调、直接输出 → 该轮 `assistant/message` 的文本也算回话。
- 每次 `cmd_send` 给某个 worker 开一条回话链；回话一次即收尾（`returnOK` 后再输出不会重复通知）。
- **前台等 1 分钟是界面 / 发起侧自己的等待，不属于本插件**；插件侧没有阻塞，也没有后台等待。
- 旧的 `cmd_reply` 保留兼容；`agent_send` / `agent_broadcast` 行为不变。

自测：`node --test v13.test.mjs` → `RESULT: 16/16 passed`。

## 2026-12-25 自动续派（保活）

- worker 的 `turn/end` 到来时，读 task-manage 的 `tasks.json`（只读）：
  - 只认 `boundSession === worker`（缺省退回 `roles.worker`），不再按 `members` 一锅端；
  - 终止态不续派：`lifecycle` 为 `cancelled`/`closed`、`paused === true`、三阶段全 `completed`；
  - 只有「刚结束一轮」的 worker 才会排期（不给从没跑过的老卡凭空续派）。
- 排期：turn/end 后 `settleMs=5s` → 到点若 `agent.status` 不是 running 就唤醒；否则等空下来。
  失败/无进展退避 `15s → 30s → 60s → 120s → 300s`；连续 `maxAttempts=5` 次无进展 → 停止并通知 PM 一次。
  进度快照 = `round + 三阶段状态 + updatedAt`，变了就清零重来。
- **等 PM 答复**：worker 调 `returnQuestion` 成功送达后写 `awaiting[worker]` → 自动续派永久阻塞（不设超时、不计无进展上限）；
  收到任何入站消息（`cmd_send`/`agent_send` 成功送达，或新的 `user/message` 事件）即解除。
  `returnOK` 和直接输出不算等待，照常续派。
- 兜底每 `pollMs=15s` 对账一次（只处理已到期记录）+ 看是否有漏挂的会话 watcher；状态落盘
  `%DSH_HOME%/dsh-agent-bus/continuation.json`（跨重启保留 awaiting/退避计数）。
- 配置：`continuation: { enabled:true, settleMs, pollMs, backoffMs, maxAttempts, busyRecheckMs }`；
  默认全开。旧 task-manage 的 keepAlive 定时器已同步退役，避免两套同时唤醒。

自测：`node --test test/continuation.test.mjs` → `RESULT: 9/9 passed`（纯逻辑 + 真 apply() 短定时器闭环）。

## 轮末 ack（report_ack）

用户口径：**停手就唤醒，直到 ack 才不再唤醒。**

- 「停手」= 回合结束；不管这轮是否发过 `agent_send` / `cmd_reply`，**只要没调 `report_ack`** 就继续唤醒；
- 唤醒只发一句固定提示：`【系统】请调用 report_ack（零参数），不要解释、不要重做工作。`
- 间隔 ≥20 秒；同一 session 每分钟最多 1 次；上限 `maxAckRetries`（默认 **10**）到顶才 giveUp，
  Manager 侧只留一条短台账：`session X 未 ack（10 次）`；
- 1 小时内已 giveUp 过的不再纠缠；
- 全局开关 `ackEnforce` **默认 false**（只记账、不唤醒）。

自测：`node test/ack.test.mjs` → `RESULT: 47/47 passed`。
- **起点约束**：只有**管理员**（Manager / 权限管理员）用 `agent_send` / `cmd_send` 找过它，才会为该 session 记 `pendingAck`；
  Worker 之间互发、子代理通知一律不记账 ⇒ **管理员没找过的 session 永不唤醒**（`shouldTrackAck`，fail-closed）。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-agent-bus"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-agent-bus` 一次装好 junction 与挂载行。
