# picoguard —— 电脑端守护服务（云主机 → Pico → 强行重启电脑 这条链路的 PC 侧）

一句话：**电脑每隔 1 秒向 Pico 发一次心跳；关机/注销/睡眠前先告诉 Pico「我要走了」（`BYE`），
开机/唤醒后告诉它「我回来了」（`HELLO`）。** Pico 那侧据此判断电脑是真活着还是已经死机，
再决定要不要去按重启那条路径。

本目录是这条链路的**电脑这一侧**。板子不在手上，所以全部用例都跑在"假串口对端"上（TCP 回环 +
文件回环），真串口只有接线后才能验——见文末「待板子验证」。

---

## 目录结构

```
tools/picoguard/
  src/
    Program.cs        入口：装配、生命周期、退出码落地
    Options.cs        命令行参数 + 帮助
    Log.cs            滚动日志（单文件 ≤ 上限，超了滚成 log.1.txt）
    Native.cs         P/Invoke：进程/线程优先级、timeBeginPeriod、窗口消息
    SessionWatcher.cs 隐藏顶层窗口 + 消息循环，订阅关机/睡眠；控制台 Ctrl+C 也管
    Transport.cs      ILineTransport 及三个实现：真串口 / 测试 TCP / 测试回环文件
    GuardCore.cs      状态机：连接 → 心跳 → ACK → 离线判定 → 退避重连
  fake_pico.mjs       假 Pico（Node，TCP 服务端；可模拟正常/掉线/不回 ACK）
  build.ps1           用系统自带 csc.exe 编译（不需要 dotnet SDK、不需要联网）
  run-tests.ps1       一条命令跑完 6 个用例，输出 PASS/FAIL 与汇总
  bin/picoguard.exe   产物（build.ps1 生成，不入库）
```

## 编译与测试

```powershell
cd DeepSeekCode\tools\picoguard
powershell -ExecutionPolicy Bypass -File .\build.ps1      # 只编译
powershell -ExecutionPolicy Bypass -File .\run-tests.ps1  # 编译 + 跑全部用例
```

`run-tests.ps1` 退出码：`0` 全过，`1` 有失败。每个用例的产物（日志、transcript）留在
`%TEMP%\picoguard-test-<编号>\`，失败时脚本会把它打印出来。

## 跑起来

```powershell
# 自动按 USB VID 2E8A 找 Pico 串口（推荐）
.\bin\picoguard.exe

# 指定串口
.\bin\picoguard.exe --com COM5 --baud 115200

# 调参
.\bin\picoguard.exe --interval 1000 --log-dir D:\logs\picoguard --log-max-bytes 2097152
.\bin\picoguard.exe --help
```

开机自启（可选）：把上面命令行丢进"任务计划程序"，触发器选「计算机启动时」，
账号用 SYSTEM 或你的账号均可；`REALTIME` 优先级只在管理员权限下才拿得到（见下）。

## 协议（每行一条，`\n` 结尾，纯文本）

| 方向 | 帧 | 说明 |
|---|---|---|
| 电脑 → Pico | `HELLO boot=picoguard pid=1234 interval_ms=1000` | 连上就发；恢复（唤醒）后发 `HELLO reason=resume ...` |
| 电脑 → Pico | `HB <seq>` | 心跳，每 `--interval` 毫秒一条，seq 从 1 递增 |
| 电脑 → Pico | `BYE reason=shutdown\|sleep\|bye\|duration` | 关机/注销/睡眠/进程退出前发，**发完不再发心跳** |
| Pico → 电脑 | `ACK [seq]` | 收到即认为对端在线；seq 可选，不校验也行 |

未知帧只记 DEBUG 日志，不影响状态机。

## 行为细节

- **心跳**：用 `Stopwatch` 计时而不是累加 `Sleep`，所以间隔不会随时间漂移；实测 1000ms 间隔的
  抖动在 ±10ms 内。
- **在线判定**：收到 `ACK` 立刻置「在线」；连续 `3 × interval` 没等到 `ACK` 就置「离线」并告警
  （`PICO 离线（xxxx ms 未收到 ACK）`）。
- **关机/注销**：`WM_QUERYENDSESSION` 里先发 `BYE` 再回 `TRUE` 放行关机；`WM_ENDSESSION` 补一次。
- **睡眠/恢复**：`PBT_APMSUSPEND` → 发 `BYE` 并把心跳挂起；`PBT_APMRESUMEAUTOMATIC/SUSPEND`
  → 重新发 `HELLO` 并恢复心跳。
- **控制台**：`Ctrl+C` / 关窗口 / 注销 / 关机都会走同一条 `BYE` 路径。
- **优先级**：进程要 `REALTIME_PRIORITY_CLASS`，心跳线程要 `THREAD_PRIORITY_TIME_CRITICAL`；
  没有管理员权限时 `REALTIME` 会被系统拒绝（错误码 5），程序**自动降级**为 `HIGH` 并如实写进日志，
  不会静默假装成功。另调 `timeBeginPeriod(1)` 把定时器精度从 15.6ms 提到 1ms，退出时归还。
- **断线重连**：退避 1s → 2s → 5s → 10s → 之后一直 10s，连上就重置。
- **日志**：`%TEMP%\picoguard\log.txt`（默认），单文件上限 2MB，超了滚成 `log.1.txt`（只留一份历史）。
  `--verbose` 会额外把 DEBUG 写进文件（平时只写 INFO 及以上）。

## 测试覆盖（6 个用例，全部脚本化）

| # | 用例 | 断言要点 |
|---|---|---|
| 01 | 正常心跳 + ACK + 启动 HELLO | 退出正常；首帧是 `HELLO`；HB ≥3 且 seq 递增；间隔 ≈1000ms（±350ms）；退出前最后一帧是 `BYE`；日志有「PICO 在线」、`timeBeginPeriod(1)` 成功、进程/线程优先级记录 |
| 02 | 对端掉线后自动重连 | 假 Pico 执行了掉线；重连 ≥2 次；重连后再发一次 `HELLO`；日志有「传输断开」「等待 1000 ms 后重连」；HB 继续 |
| 03 | 关机前发 BYE 且之后不再心跳 | 收到 shutdown 事件后 6s 内退出（duration 是 8s，证明是事件路径而非超时）；`BYE reason=shutdown` 存在；**BYE 之后收到的帧数 = 0** |
| 04 | 连不上时按 1/2/5s 退避 | 用不存在的 `COM200` 制造快速失败；失败 ≥4 次；相邻失败间隔 ≈1000/2000/5000ms（±400ms） |
| 05 | 日志滚动不超上限 | `--log-max-bytes 2048` + 100ms 心跳刷量；`log.1.txt` 存在且非空；`log.txt` ≤ 2048 字节 |
| 06 | 文件回环传输（备用通道） | 没有 TCP 时用一对回环文件；能连上、进入「PICO 在线」、确实写出 `HELLO` 与 `HB` |

> 用例 03 的"BYE 之后不再发心跳"是从 Pico 侧看的：假 Pico 记录收到 `BYE` 之后收到的所有帧，
> 断言其数量为 0。这条链路里 Pico 才是受害者，所以从它那边断言最直接。

## 三个踩过的坑（写下来免得重犯）

1. **`HWND_MESSAGE` 消息窗收不到广播**。`WM_QUERYENDSESSION` / `WM_POWERBROADCAST` 是广播消息，
   消息专用窗口收不到，必须建一个 0×0 的**不可见顶层窗口**（`WS_POPUP`，不显示）。
2. **销毁最后一个窗口不会让 `GetMessage` 返回 0**，必须显式 `PostQuitMessage(0)`。
   少了这一句，消息线程会一直挂着，进程退不干净（实测多等 2 秒，`join` 超时）。
3. **`Start-Process -RedirectStandardOutput` 之后拿不到 `ExitCode`**（本机 PW7 实测恒为空）。
   所以测试里"是否正常退出"改由程序自己写进日志的 `exit_code=0` 判定，构建脚本则用
   `csc` 输出里的 `error CS` 兜底。

## 已知限制

- **真串口没验过**：`--transport serial` / 默认 `auto` 的收发、DTR、USB 拔插断链都只有代码和静态审查，
  没有在板子上跑过。`System.IO.Ports` 这一段用的是 `DataReceived` 累积缓冲再按 `\n` 分帧，
  避免 `ReadLine` 超时丢半包。
- **`REALTIME` 需要管理员**：非管理员会降到 `HIGH`，日志里写的是真实结果。
- **没做 Windows 服务化**：目前是控制台程序 + 计划任务。做成 SCM 服务要处理 `WM_ENDSESSION`
  在 Session 0 的可见性差异，等有板子、能真关机验的时候再做更稳。
- 关机时 `BYE` 只等一次写成功（`SendTimeout` 2s），**不保证**一定送达：如果 USB 已经先掉了，
  就只能记一条「BYE 未能发出」。这是有意为之——不能因为等板子而拖住关机。

## 待板子验证（接线后照这张单子走）

1. `--com` 指定真实串口，看 Pico 侧能否稳定收到 1s 心跳（连续 10 分钟统计间隔）；
2. 真的关机 / 注销 / 睡眠 / 唤醒 各一次，确认 `BYE` 与 `HELLO` 都到了，且关机不被拖慢；
3. 运行中拔掉 USB，确认走「传输断开 → 退避重连」而不是卡死；
4. 非管理员与管理员各跑一次，确认日志里的优先级是 `REALTIME` 还是降级后的 `HIGH`；
5. Pico 侧回 `ACK` 的时机与丢包策略定下来后，再校准「3 × interval 判离线」这个阈值。
