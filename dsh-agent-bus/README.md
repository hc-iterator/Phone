
## 轮末 ack（report_ack）

用户口径：**停手就唤醒，直到 ack 才不再唤醒。**

- 「停手」= 回合结束；不管这轮是否发过 `agent_send` / `cmd_reply`，**只要没调 `report_ack`** 就继续唤醒；
- 唤醒只发一句固定提示：`【系统】请调用 report_ack（零参数），不要解释、不要重做工作。`
- 间隔 ≥20 秒；同一 session 每分钟最多 1 次；上限 `maxAckRetries`（默认 **10**）到顶才 giveUp，
  Manager 侧只留一条短台账：`session X 未 ack（10 次）`；
- 1 小时内已 giveUp 过的不再纠缠；
- 全局开关 `ackEnforce` **默认 false**（只记账、不唤醒）。

自测：`node test/ack.test.mjs` → `RESULT: 28/28 passed`。
- **起点约束**：只有**管理员**（Manager / 权限管理员）用 `agent_send` / `cmd_send` 找过它，才会为该 session 记 `pendingAck`；
  Worker 之间互发、子代理通知一律不记账 ⇒ **管理员没找过的 session 永不唤醒**（`shouldTrackAck`，fail-closed）。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-agent-bus"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-agent-bus` 一次装好 junction 与挂载行。
