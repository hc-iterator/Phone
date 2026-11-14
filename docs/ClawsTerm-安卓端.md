# ClawsTerm —— 安卓端（设计 + 构建）

> 目标：**手机用蜂窝网络**就能连上 ClawsGO 免费云主机并打开其中的 DSH，**不依赖电脑**、不买公网机。
> 现状：工程与构建脚本已写；等工具链就绪后打包。

## 一、为什么必须"手机自己干"

云主机**没有公网 IP**，所有进出都被服务商转发。能用的通道只有两条（都在之前的逆向里核实过）：

| 通道 | 入口 | 说明 |
|---|---|---|
| 桌面画面 | `openHostView` → `wss://6080-<instanceId>.sandbox.dormice.clawsgo.cn/` | RFB + VNC 密码，画面重、老手机卡 |
| 终端 | `createTerminalTicket` → `wss://api.clawsgo.cn/terminal/ws?ticket=…` | 纯文本、轻；我们在这条上做隧道 |

所以 **APK 自己连这条终端通道**，把容器里的 `127.0.0.1:3080` 搬到手机本地，用 WebView 显示 DSH —— 视觉上是原生界面，带宽却只有网页本身。

## 二、启动流程（App 内自动完成）

1. `POST /api/getHosts {teamId}` —— 看云主机是否在线；
2. `POST /api/openHostView {hostId}` —— 唤醒主机并取访问凭据；
3. `POST /api/createTerminalTicket {hostId, direct:false}` —— 拿一次性 ticket；
4. 连 `/terminal/ws`，帧格式 `{t:'input',d:base64}` / `{t:'data',d:base64}`；
5. 通过终端执行：`stty -echo raw; node /tmp/t.js`（TCP⇄base64 助手），
   再 `nohup dsh web --port 3081 --no-open > /tmp/dsh3081.log`，
   用 `grep -oE 'token=[A-Za-z0-9_-]+'` 把 token 抓回来；
6. App 内 `ServerSocket` 监听 `127.0.0.1:8080`，把 HTTP 请求经隧道转发到容器 3081；
7. WebView 打开 `http://127.0.0.1:8080/?token=…`。

## 三、工程与构建

- 源码：`tools/android/app/src/com/claws/term/MainActivity.java`（单文件，无第三方库）
- 清单：`tools/android/app/AndroidManifest.xml`（`minSdk 27`，`targetSdk 28`，`usesCleartextTraffic=true`）
- 构建：`tools/android/build-apk.ps1` —— **不用 Gradle/Android Studio**：
  `aapt2 → javac → d8 → zipalign → apksigner`，产物 `tools/android/ClawsTerm.apk`
- 工具链：便携 JDK17 + Android cmdline-tools，全部落在 `tools/android/`，不污染系统

## 四、已知限制 / 待办

1. **只代理 HTTP**：DSH 的 WebSocket 长连接还没代理，界面能加载，流式输出可能不完整；
2. token 硬编码在 APK 里，**过期需重打**；
3. `/tmp/t.js` 助手目前复用电脑端写的文件；正式版应把助手源码 base64 内嵌进 APK，首次启动写进容器；
4. 老机（米 6）上要实测：TLS 握手、大页面渲染、内存占用。

## 五、构建结果（2026-11-01）

- 产物：`tools/android/ClawsTerm.apk`，**16 KB**，已用 debug keystore 签名
  （SHA-256 `96ef1b30…5b3`，DN `CN=Android Debug`）
- 包内已写入真实 `clawsgo_token`（77 字符）；`minSdk 27 / targetSdk 28`
- 构建链路全部落在 `tools/android/`：`jdk/jdk-17.0.13+11`、`sdk/platforms/android-28`、
  `sdk/build-tools/33.0.2`；系统未安装任何东西
- 已通过微信发送给用户（第一版，待真机验证）

### 构建踩过的坑（复现时要避开）

1. `sdkmanager` 在 JDK17 下**解析不了仓库**（`Failed to find package`）⇒ 改为直接下官方 ZIP：
   `platform-28_r06.zip`、`build-tools_r33.0.2-windows.zip`，解压到 `sdk/` 对应目录；
2. `d8.bat` 内部带 `-Djava.ext.dirs`，JDK17 不支持 ⇒ 直接 `java -cp lib/d8.jar com.android.tools.r8.D8`；
3. `javac` 的 `@argfile` 会把 `\` 当转义符 ⇒ 要么用正斜杠，要么干脆不用 argfile；
4. PowerShell 里 `$x = Get-ChildItem ... | %{ $_.FullName }` 只有一个结果时是**标量字符串**，
   `+=` 会**拼接**而不是追加 ⇒ 必须 `@(...)` 强制数组。
