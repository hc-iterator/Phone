# 待办：重新逆向 ClawsGO 新版客户端 → 重做手机 APK

> 记录时间：2026-11-30 晚 · 状态：**未开始** · 优先级：高（用户"手机脱离电脑"诉求的唯一通路）

## 为什么作废

- ClawsGO **被官方强制更新**，客户端协议随之变化；
- 旧 APK 里**写死** `https://3400-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn`，该实例已不存在；
- 实测该地址 **502 Bad Gateway**（登录正常，账号与云主机都活着，当前主机名 `Win-6e92`）；
- 已确认报错 `{"message":"sandbox proxy failed"}` **来自远端**，不在 APK 内（dex + assets 双编码 0 命中）。

## 要做什么

1. **重新逆向新版 Windows 客户端**（Electron 产物）：
   - 找新的 `getHosts` / `openHostView` / `createTerminalTicket` 接口（签名、鉴权头、返回结构可能都变了）；
   - 找**实例寻址方式**：`<port>-<instanceId>.sandbox.<domain>` 的生成规则；
   - 记录 3300（dsh web）/ 3400（dsh_gate）在新版里是否仍是这两个端口。
2. **改 `MainActivity.java`**（`DeepSeekCode\tools\android\app\src\com\claws\term\`）：
   - 启动时先 `getHosts` → 取当前在线 host → `openHostView` 唤醒 → `createTerminalTicket` 拿 ticket；
   - 用 ticket 连 `/terminal/ws`，在 VM 内起 `dsh web --port 3081 --no-open`，抓 token；
   - 本地 `ServerSocket` 代理 → WebView 打开。
3. **失败提示分级**（不要再只吐 `sandbox proxy failed`）：VM 离线 / 唤醒失败 / ticket 失败 / DSH 起不来 / 代理连不上。
4. **重打包**：`tools\android\build-apk.ps1`，产出新 `ClawsTerm.apk`，保留旧包可回滚。

## 已有资产（别重做）

- `DeepSeekCode\docs\ClawsTerm-交接速查.md`：三链路入参出参、两路 wss、帧格式、端口分工（**注意：基于旧版，接口名可能已变**）
- `DeepSeekCode\docs\ClawsTerm-视觉通道.md`、`ClawsTerm-桥接插件设计.md`、`ClawsTerm-安卓端.md`、`ClawsGO-协议-11.3.md`
- 事实库 165 条 ClawsTerm 条目（带 source 行号，用 `proj_search` / jsonl 查）
- APK 源码与打包链：`DeepSeekCode\tools\android\`

## 验收

- 手机不连电脑、不连同一网络，冷启动 APK 能自己把停机的 VM 唤起并打开 DSH；
- 拔掉/停掉 VM 后再启动，仍能自愈；
- 界面不再出现无信息的 `sandbox proxy failed`。
