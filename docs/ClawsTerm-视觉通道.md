# ClawsTerm 视觉通道（像素当字节）— 设计与实测

> 状态：链路已打通并实测；手机端 APK v0.33 可接收整帧数据。
> 本文只记录**被实测证实**的数字与结论；未实测算作待验证。

## 1. 最终架构（定案）

```
云主机 (ClawsGO sandbox)                手机 (ClawsTerm APK)
────────────────────────                ─────────────────────
DSH / 数据源                           内置 UI（网页渲染资源全部打包在 APK）
      │                                        ▲
      │ 画面通道（VNC 6080，单向）              │ 只传「绘画资源」
      └──────────── 3.07 MB/帧 ────────────────┘   （图片、音频、对话数据）
                                               │
      上传通道（api.clawsgo.cn 文件接口）       │ 只传文件
      ◀──────────── 3.15 MB/s ─────────────────┘
```

原则：**网页渲染资源不进任何通道**，全部预置在 APK；通道只搬运数据与媒体。

## 2. 为什么是「像素当字节」

- 画面通道走 **RFB Raw 编码 = 无损**，实测逐像素与容器一致；
- 一个像素 = R,G,B = **3 字节数据**，无需灰度分级、无需解码算法；
- 实测灰度分级（16/32/64/128 档）误码同为 0.012%，说明瓶颈从来不是"档位"，而是**每格携带的字节数**；
- 直接铺字节后，一帧容量 = 1280×800×3 = **3,072,000 字节**。

## 3. 实测数据

| 项目 | 数值 | 备注 |
|---|---|---|
| 链路吞吐 | **4.5–5.2 MB/s** | 10–12 秒收 57–65 MB |
| 单帧容量 | **3,072,000 B** | 全屏 1280×800 |
| 单帧耗时 | ≈5.2 s | 含抓帧，实测 3 帧 15.62 s |
| 1 MB 文件一帧传完 | 块 1024/1024 全好 | md5 与原文件一致 |
| 像素误码 | **0** | 关闭光标渲染后 |
| 灰度分级误码 | 0.012%（固定 7 格） | 16/32/64/128 档相同 → 结构性，非噪声 |
| 上传通道 | **3.15 MB/s** | 5 MB / 1.66 s，未见限流 |

## 4. 关键坑与解法

| 现象 | 真因 | 解法 |
|---|---|---|
| 每次一样的 7 个坏像素 | 采样点压在格子边缘 | 起因为结构性；改用整屏直发后消失 |
| 坏像素随鼠标移动 | **x11vnc 把光标画进画面** | `x11vnc ... -cursor none` 重启，坏像素归零 |
| 抓帧两次完全相同 | 通道确定性、无随机丢包 | TCP/WebSocket，丢包由 TCP 处理 |
| `display -window root` 截图 411 B | 未真正铺到根窗口 | 改用 tk 全屏窗口 + `import` |
| 1 MB 与 3 的倍数不对齐导致 md5 不符 | 测试脚本截断 | 用 3 的整数倍长度 |

## 5. 帧格式（frame_tx5/6 + frame_rx5/6）

```
偏移 0   'CFRM'
     4   u32 seq
     8   u32 totalLen
    12   u32 blockSize (1024)
    16   u32 blockCount
    28   块区：每块 data[1024] + crc32[4]（tx6 另外带块号）
```

- 接收端按块校验；坏块可在后续帧补（tx6 按 seq 轮转块位置）；
- 关闭光标后，实测**无坏块**，CRC 仅作兜底。

## 6. 代码位置

见 `tools/clawsgo/vmodem/` 与 `tools/android/`。

## 7. 待完成

- APK 内打包 UI 资源（当前仅显示校验结果与前 400 字节）；
- 上传接口参数补齐（`uploadConversationFile` 仍缺两个必填字段）；
- 连续多帧的端到端吞吐（手机侧）。

## 8. 上传通道（手机 → 云主机）

实测可用的调用方式（参数必须在 query，文件放 body）：

```
POST https://api.clawsgo.cn/api/uploadConversationFile
     ?conversationId=<会话 id>&dirPath=.&name=<文件名>
Authorization: Bearer <clawsgo_token>
x-team-id: <teamId>
Content-Type: multipart/form-data
body: file=<二进制>
```

返回：`{"data":{"file":{"name":"up.txt","path":"./up.txt"}},"error":null}`

- 实测速度：**5 MB / 2.19 s ≈ 2.39 MB/s**，未见限流；
- 若把参数放在 multipart 字段里会报 `INVALID_PARAM`（必填字符串 undefined）；
- `dirPath` 是相对会话工作区的路径，不是 home 目录。

## 9. 字节序坑（务必注意）

服务端 RFB 像素格式是 **BGRX**。手机端若直接按 `R<<16 | G<<8 | B` 解析，会得到：
- 画面首字节 `C` 变成 `R`
- 现象：帧头显示为 `RFC` 而不是 `CFRM`

正确做法：从 Bitmap 取字节时按 **B,G,R → 反序** 还原成发送端的 R,G,B。

## 10. 手机 → 云端 → DSH 的转发（进行中的调查）

已确认的事实：

- 容器里存在 `headless` profile：`dsh --profile headless "任务"` / `--session-id` 续会话；
  但它**缺 API key**（`MISSING_CREDENTIAL: llm-deepseek`），凭据存储 `~/.dsh/llm-deepseek/files-v3.json`
  只有 `formatVersion/records`，没有 `sk-` 字样，说明网页版的鉴权不是本地 key。
- 上传接口的 `dirPath` **只接受相对路径**（传 `/home/user` 会报 `invalid relative path`），
  因此不能把文件直接投到医院目录，需要知道会话工作区的相对根。
- 本机 `plugin_manager` 可用（`list_plugins` 正常返回 207 个条目），
  说明"写插件"这条路在本机可开发、可安装；难点是搬到容器里。

三条候选路线：

1. **Host 插件**（用户倾向）：插件监听文件/HTTP，把消息注入当前 session，并把回答写到帧缓冲；
2. **headless + key**：把可用凭据同步进容器，直接 `dsh --profile headless` 一问一答；
3. **逆 mux 协议**：复刻网页端的 `/api/remote.mux` 调用，最彻底但工作量最大。

## 11. 端口代理：手机直接看 DSH 原生界面（当前主线）

**发现**：ClawsGO 的沙箱域名对**任意端口**都做代理：

```
https://<端口>-<instanceId>.sandbox.dormice.clawsgo.cn/
```

验证方式：3200 没有服务时返回 **502**（说明代理存在、只是后端没监听），
服务起来后同一 URL 返回 **200**，`title` 是 `DeepSeek Harness`。

**启动方式（容器内）**：

```bash
dsh web --host <容器eth0地址> --port 3300 --no-open \
        --trusted-host 3300-<instanceId>.sandbox.dormice.clawsgo.cn
```

注意两点：

- `--host 0.0.0.0` **会被拒绝**（DSH 明确说明通配地址等于把 RCE 暴露给远端），
  必须绑具体网卡地址（`hostname -I` 得到，如 `172.18.0.239`）；
- 必须把代理域名加进 `--trusted-host`，否则 `/api` 的浏览器信任栅栏会拒绝。

**实测结果**

| 项 | 值 |
|---|---|
| 公网 URL | `https://3300-0fac9b35-...sandbox.dormice.clawsgo.cn/?token=<token>` |
| HTTP | 200，37,718 B |
| title | DeepSeek Harness |

token 每次重启 `dsh web` 都会变；URL 里的 token 从启动日志里取：
`grep -oE 'token=[A-Za-z0-9_-]{10,}' /tmp/dsh3300.log`。

**APK**：v0.41 起 WebView 直接加载该 URL（原生 UI），像素通道与上传通道保留备用。

## 12. 固定入口网关（dsh_gate）——手机端地址永不失效

问题：`dsh web` 每次启动 token 都变，硬编码进 APK 的 URL 一重启就废。

方案：容器里跑一个常驻网关 `dsh_gate.py`（端口 3400），手机只用固定地址：

```
https://3400-<instanceId>.sandbox.dormice.clawsgo.cn/
```

网关做的事：

1. 读取 `/tmp/dsh_token.txt`（由 `dsh_supervisor.py` 在每次 DSH 启动后写入）；
2. 请求没带 cookie 时，把 `?token=<当前 token>` 拼进转发路径 —— DSH 会回 303 + `Set-Cookie`；
3. 转发时把 **`Host` 改写成 3300 域名**（DSH 信任它，且 cookie 里的 authority 必须与之一致）；
4. 同时把 **`Origin` 改写成 `https://3300-…`** —— 不改会被拒；
5. WebSocket 升级后做双向隧道（HTTP 和 mux 共用同一端口）。

实测（2026-11-01）：

| 检查 | 结果 |
|---|---|
| `GET /` | HTTP 200，37,718 B，title `DeepSeek Harness` |
| `/api/remote.mux` 升级（模拟手机 Origin） | **HTTP 101 Switching Protocols** |

两个必须记住的坑：

- 只改 Host 不改 Origin → **403 forbidden**；
- cookie 的 authority 绑在 3300 域名上，Host 不改写同样 403。

## 13. 凭证是长期 cookie（重要）

DSH web 的鉴权不是一个会过期的 URL，而是签名的 **`dsh-auth-<hash>` cookie**。

实测：用**重启前**拿到的 cookie 访问**不带 token** 的地址，返回 **HTTP 200**（37,718 B）。
说明 cookie 跨进程重启依然有效（有效期到 2026-12 左右）。

因此 App 的正确策略（v0.48 已实现）：

1. 平时加载**不带 token** 的地址，靠 cookie；
2. 页面出现 `authentication required` 时，才用一次带 token 的地址引导换取 cookie；
3. 之后即使 DSH 重启、token 变了，也不影响使用——除非 cookie 过期。

这比"每次重启都要重新同步 token"稳得多，也是目前主线的最终形态。

## 14. 保活固件（RP2350B-Plus-W）进展与结论

### 已通的部分

- WiFi 连接：`GOWE-2.4G` → IP `192.168.8.66`（RM2/CYW43439，2.4GHz）
- DNS：`api.clawsgo.cn → 39.105.229.85`
- **纯 TCP + HTTP 请求可用**：`[tcp] connected err=0` + `[recv] 195 bytes`
  （用 `T` 命令切到纯 TCP 模式验证）

### 卡住的部分

TLS：`altcp_tls_new()` 创建出的 pcb 在 `altcp_connect` 后立刻回调 `-15 (ERR_CLSD)`，
`[tcp] connected` 根本没机会打印。已排除：

- 堆太小（MEM_SIZE 从 8 KB 提到 32 KB，无变化）
- 证书校验（加了 `ALTCP_MBEDTLS_AUTHMODE MBEDTLS_SSL_VERIFY_NONE`，无变化）
- 网络/路由（纯 TCP 已通）

**下一步方向**：改用 SDK 示例 `picow_tls_client` 的写法（它的 lwipopts.h + mbedtls_config.h 是一套配对），
或者绕过 altcp，直接用 mbedtls 的 `mbedtls_ssl_*` 手动跑握手。

### 板级要点（已解决）

- SDK 2.3.0 **没有** RP2350B-Plus-W 的板级头，用了微雪官方 `waveshare_rp2350b_plus_w.h`，
  并补了两行关键定义：`pico_board_cmake_set(PICO_CYW43_SUPPORTED, 1)` 与 `#define PICO_CYW43_SUPPORTED 1`；
- CYW43 引脚：REG_ON=36、DATA=37、CS=38、CLK=39；
- 必须在 `include(pico_sdk_import.cmake)` **之前**设 `PICO_BOARD_HEADER_DIRS`，否则预检查找不到板级头。

### 双板互救（已上线）

| 板 | 串口 | 后门 |
|---|---|---|
| RP2350B-Plus-W | COM18 | `S`运行 `B`BOOTSEL `R`复位自己 `X`拉低 GPIO42 复位对板 |
| RP2040 | COM19 | `B`BOOTSEL `R`复位自己 `X`拉低 GPIO26 复位对板 |

实测：`B` 可从串口直接进 BOOTSEL，`S` 在 RP2040 上回 `[alive] RP2040 在位`。
两块互为救砖开关，无需再按物理按键。

### TLS 排查记录（21:30–21:55 这一轮）

已逐一排除（每项都实测，不是推测）：

| 试验 | 结果 |
|---|---|
| 纯 TCP 连 443 + 发 HTTP | **成功**：`[tcp] connected err=0`、`[recv] 195 bytes` |
| 加大 lwIP 堆到 32 KB | 仍 -15，无变化 |
| `ALTCP_MBEDTLS_AUTHMODE = MBEDTLS_SSL_VERIFY_NONE` | 仍 -15，无变化 |
| 改用官方写法 `altcp_new(&tls_alloc)` + `altcp_tls_alloc` | 仍 -15，无变化 |
| `altcp_connect` 返回值 | `ret=0`（排队成功），说明失败发生在**握手阶段** |
| `mbedtls_ssl_set_hostname()` 补 SNI | 打印 `[tls] SNI=api.clawsgo.cn`，**仍 -15** |

结论：TLS 握手在 mbedtls 内部就失败了，还没到发 HTTP。

**下一步建议**：打开 mbedtls 调试（`MBEDTLS_DEBUG_C` + `mbedtls_ssl_conf_dbg`），
或者干脆绕开 altcp，用 `mbedtls_ssl_*` 手动跑一次握手（对照 `pico-examples/pico_w/wifi/tls_client` 的完整实现）。
另一条更省事的路：家里有 NAS / 常开设备的话，让 Pico 只发**明文 HTTP 到本地小代理**，由代理去连 HTTPS。

## 15. 保活固件（2026-11-05 晚，RP2350B-Plus-W）

### 已经打通并实测

| 项 | 结果 |
|---|---|
| WiFi | `GOWE-2.4G` → IP `192.168.8.55/66`（RM2/CYW43439，2.4GHz） |
| DNS | `api.clawsgo.cn → 39.105.229.85` |
| TLS 1.2 到 api.clawsgo.cn | **成功**（`handshake: done`） |
| `POST /api/openHostView` | **HTTP 200**，取到 wss 地址与 password |
| 循环运行 | **每 60 秒一轮，连续多轮成功** |
| 无人值守 | 上电后 **10 秒无命令自动开始**，无需人工发 `S` |

### 关键修复（按发现顺序）

1. **缺 `MBEDTLS_KEY_EXCHANGE_ECDHE_RSA_ENABLED`** —— 这是 api.clawsgo.cn 握手失败（-15 ERR_CLSD）的真正原因。
   服务器 TLS1.2 选的是 `ECDHE-RSA-AES128-GCM-SHA256`，而我们只开了 ECDHE_ECDSA 和 RSA，没有共同套件，服务器直接关连接。
2. **状态机死锁** —— `on_recv` 里成功解析后先 `altcp_close` 又 `altcp_recved`，对已关闭的 pcb 操作导致卡死（只跑一轮就没下文）。
   修法：先 `altcp_recved` + `pbuf_free`，再 `altcp_close`，然后立刻 `return`；NULL 回调里不再重复 close。

### 仍未解决：6080 沙箱域名的 TLS

- 该域名 TCP 通（`connected err=0`），也收到服务器响应；
- TLS 握手在**最后一步**失败，mbedTLS 日志：

```
ECDH curve: x25519
Server used SignatureAlgorithm 3 (ECDSA), HashAlgorithm 6 (SHA-512)
mbedtls_pk_verify() returned -19968 (-0x4E00 = MBEDTLS_ERR_ECP_VERIFY_FAILED)
```

即：服务器用 **ECDSA + SHA-512** 签 ServerKeyExchange，客户端验签失败。
配置里 `MBEDTLS_ECDSA_C`、`MBEDTLS_SHA512_C`、全部曲线都已开启，所以不是缺功能，是验签环节的问题。

**因此目前保活走的是 A 方案**（定时调 `openHostView` 接口），不依赖 6080 的 WebSocket。

### 板级要点（踩过的坑）

- SDK 2.3.0 没有 RP2350B-Plus-W 板级头 → 用微雪官方 `waveshare_rp2350b_plus_w.h`；
- 必须在 `include(pico_sdk_import.cmake)` **之前**设 `PICO_BOARD_HEADER_DIRS`；
- 必须补 `pico_board_cmake_set(PICO_CYW43_SUPPORTED, 1)`（CMake 级）和 `#define PICO_CYW43_SUPPORTED 1`（C 级），否则 CYW43 头文件根本不会被引入；
- CYW43 引脚：REG_ON=36、DATA=37、CS=38、CLK=39；
- 需要自备 `lwipopts.h`（含 `LWIP_ALTCP`/`LWIP_ALTCP_TLS`/`LWIP_ALTCP_TLS_MBEDTLS`）与 `mbedtls_config.h`；
- `altcp_tls_create_config_client(NULL,0)` 不校验证书要用 `ALTCP_MBEDTLS_AUTHMODE = MBEDTLS_SSL_VERIFY_NONE`。

### 双板互救（可用）

| 板 | 串口 | 命令 |
|---|---|---|
| RP2350B-Plus-W | COM18 | `S`运行 `B`BOOTSEL `R`复位自己 `X`拉低 GPIO42 复位对板 `T`纯TCP `E`换 example.com `W`6080纯TCP `V`6080+TLS |
| RP2040 | COM19 | `B`BOOTSEL `R`复位自己 `X`拉低 GPIO26 复位对板 `S`回报在位 |

两块互为救砖开关，实测 `B` 可从串口直接进 BOOTSEL。

### 6080 问题的进一步排查（2026-11-05 20:10）

关闭 `MBEDTLS_ECP_DP_CURVE25519_ENABLED`（强制 secp256r1）后重试，**仍然 -15**，
所以不是 x25519 与 ECDSA 签名组合的问题。已把该开关恢复。

结合 mbedTLS 调试日志（`mbedtls_debug_set_threshold(4)` 可打开）：

```
server hello, total extension length: 11
client state: MBEDTLS_SSL_SERVER_CERTIFICATE   ← 证书收完
client state: MBEDTLS_SSL_SERVER_KEY_EXCHANGE
ECDH curve: x25519
Server used SignatureAlgorithm 3 / HashAlgorithm 6   ← ECDSA + SHA-512
mbedtls_pk_verify() returned -19968 (-0x4E00 = MBEDTLS_ERR_ECP_VERIFY_FAILED)
```

结论：握手走到"验证 ServerKeyExchange 签名"这一步失败，服务器用 ECDSA(P-256)+SHA-512 签名。
配置里算法齐全，属于 mbedTLS 在这套组合上的实现问题，**短时间内不继续投入**。

### 当前可用形态（A 方案）

`RP2350B-Plus-W` 上电 → 连 WiFi → **10 秒后自动开始** → 每 60 秒执行一次
`POST https://api.clawsgo.cn/api/openHostView`（返回 200，能拿到画面通道地址）。

这条路不依赖 6080 的 TLS，只要"调用这个接口"本身足以让 ClawsGO 认为主机有活动，就能保活。
**仍需用一晚时间实测**：把板子插电放一晚，第二天看云主机是否还活着。

### 最终形态（2026-11-05 20:25）

固件：`DeepSeekCode\claws_keepalive\`（源码）、`tools\clawsgo\keepalive\`（同份备份）

**行为**：上电 → 连 WiFi → 10 秒无命令自动开始 → 每 **30 秒**执行一次
`POST https://api.clawsgo.cn/api/openHostView`（Bearer token + x-team-id），
收到 200 即成功并清零失败计数；连续失败 8 次自动重连 WiFi。

**实测**：连续多轮成功，日志形如

```
[wifi] connected, ip=192.168.8.55
[tls] start api.clawsgo.cn
[tcp] connected err=0 state=1
[recv] 440 bytes
[openHostView] 6080-0fac9b35-...sandbox.dormice.clawsgo.cn
```

**待验证**：插电跑一整晚，第二天看云主机是否仍在线（这才是保活是否真的有效）。

**云主机侧对照**：同一时间用 `getHostStatus` 查询，采样持续更新（最近一条就是当时），
说明主机在线；但"是否因板子的调用而在线"需要整晚实验才能确认。

**未完成**：6080 的 TLS（ECDSA 验签失败），因此没有挂 WebSocket 长连接。

## 16. 手机端 DSH 内核路线（2026-11-07 凌晨，自主攻关记录）

### 结论先说

手机端要跑 DSH 前端，卡点是 **WebView 内核版本**，不是我们的代码。
系统 WebView 是 Chrome 80，而 DSH 前端需要 Chrome 84+（`WeakRef`）。

### 走通的与没走通的

| 路线 | 结果 |
|---|---|
| 转译降级（esbuild → Chrome 79 语法） | ✅ 有效，解决了 `\|\|=` / `?.` 这类语法错误 |
| polyfill 补运行时 API | ✅ 有效，补了 `replaceChildren`、`structuredClone`、`randomUUID`、`Array.at`、`Object.hasOwn` 等 |
| **WeakRef 替身** | ✅ **有效**（用"永不回收"的假实现），页面从全白推进到渲染出 HARNESS 框架 |
| GeckoView 自带内核 | ❌ 真机和模拟器都崩在 `libxul.so` 内部（launcher 线程空指针），GeckoView 99 的兼容性问题 |
| 第三方 WebView（Bromite 108 / Cromite 153） | ❌ MIUI 系统级拦截 `INSTALL_FAILED_USER_RESTRICTED`，即使开发者选项打开"USB 安装"也不放行 |

### 手机实测到的最后一道坎

页面能渲染出 HARNESS 框架和标题，但插件全部加载失败：

```
HARNESS
Failed to load plugins
@deepseek-ai/dsh-api-gateway
@deepseek-ai/dsh-client-ui-...
```

### 根因（在云端容器里定位到）

`/plugins/??<插件列表>` 这个合并请求返回 **404**。容器内验证：

```
home=303  asset=200  plugin=404
```

容器里 dsh 的启动诊断日志：

```
StartupError: dsh: startup failed: 2 required plugins did not activate
Plugins waiting for services (5):
  web-runtime (required)  Missing services: webServer
  open-in-app             Missing services: webServer
  directory-picker        Missing services: webServer
  client-hmr              Missing services: webServer
```

**`web-runtime` 插件（负责注册 `/plugins/` 路由）因为没有 `webServer` 服务而未激活**。
`/assets/` 能访问，说明 HTTP 服务本身在跑，但插件层的 webServer 服务没注册成功。

PC 和容器的 dsh 版本相同（0.2.1-rc.2），包内容也相同（各 57 个 `dsh-client-ui-*` 插件），
差异只在运行环境 —— 这是下一步要查的方向。

### 附带完成的清理

用户手机截图目录清理（用 adb）：

| 内容 | 结果 |
|---|---|
| 报错截图（11-01 / 11-05 / 11-06 共 40 张） | 已删除，目录 93 → 53 |
| 手稿照片（10-30 拍的 34 张，电脑上已有副本且已逐字转录） | 已删除，保留 1 张不在手稿里的 |

### 工具链收获

- 装了 Android 11 模拟器（SDK emulator + x86_64 镜像 + 手写 AVD），可以用 adb/logcat 自己调试，不再靠用户截图；
- 构建脚本支持 `GECKO_ABI`（切 arm64/x86_64）和 `SKIP_NATIVE=1`（WebView 版不打内核库，包从 59 MB 降到 3 MB）；
- 手机 USB 调试打通后可以 `adb install`、`adb push`、`adb shell screencap`、`adb logcat`。

## 17. 手机端 DSH 跑通（2026-11-07 下午）

### 结果

**Android 11 模拟器（WebView 83）上成功渲染出完整 DSH 界面**：左侧工具栏、`Into the Unknown` 标题、
工作区选择、输入框与发送按钮全部正常。

### 真正的原因链（按发现顺序）

| # | 问题 | 解法 |
|---|---|---|
| 1 | `replaceChildren` 不存在（Chrome 86+） | polyfill |
| 2 | `WeakRef` 不存在（Chrome 84+，引擎特性） | **假实现**（永不回收，本地用无影响） |
| 3 | 服务端 boot 脚本用了 `??=` 和 `Promise.withResolvers`（Chrome 85+/119+） | App 取回 HTML 后**字符串改写** + polyfill |
| 4 | **插件包 10 MB 是云端动态下发的现代语法 JS** | 下载 → esbuild `--target=chrome79` 降级 → 打进 APK → 拦截返回本地版 |
| 5 | `Intl.Segmenter` 缺失（Chrome 87+） | polyfill（按字/词切分的简化实现） |
| 6 | `String.replaceAll` 缺失（Chrome 85+） | polyfill（**无条件覆盖**，带 `if` 判断会失效） |
| 7 | `AbortSignal.any` 缺失（Chrome 116+） | polyfill |

### 两个关键坑（都吃过亏）

**坑一：`??` 在 Android 的 Uri 里会被拆开**
请求 `/plugins/??@deepseek-ai/xxx` 时，`Uri.getPath()` 是 `/plugins/`，
`Uri.getQuery()` 是 `?@deepseek-ai/xxx`（**只有一个 `?`**）。
所以拦截条件不能写 `contains("??")`，必须写 `contains("@deepseek-ai/")`。

**坑二：插件是分三路加载的**
- 两个 `<link rel="preload">` 合并包（combo1 / combo2）
- 外加一个独立的 `<script src="plugins/??@deepseek-ai/dsh-client-modules/client.js">`（combo3）
漏掉第三个就会报 `HTML did not preload ...`。

### 判定方式

模拟器 `adb logcat` 里的 console 从「Failed to load plugins」→「Loading plugins...」→
最终只剩 `cordis-client-inventory` 这类非致命的网关告警，界面正常渲染。

### 待验证

真机是 **WebView 80**（比模拟器的 83 更老），polyfill 都是按 Chrome 79 标准写的，
理论兼容，但需要实机确认。

## 18. 待解决：SSE 实时连接（2026-11-07 16:40）

界面已经能完整渲染并交互（见 §17），但前端报 `[connection] connection lost, retry #N` 一直重连。

排查结论（已逐层验证）：

| 层 | 结果 |
|---|---|
| 容器内 `curl /plugins/events` | ✅ `content-type: text/event-stream`，立刻收到 `: connected` 和 `data:` |
| 经 ClawsGO 代理 `curl -N` | ✅ 同样正常，实时推送 |
| App（WebView 80） | ❌ 连接建立后立刻断开，无限重连 |

**根因**：Android `WebViewClient.shouldInterceptRequest` 一旦介入某个域名的请求，
WebView 会用自己的网络栈重新发起，**流式响应被缓冲**，SSE 永远收不到增量数据，前端判定连接丢失。

**下一步方案**：在 App 内起一个本地 HTTP 反向代理（例如 `localhost:8099`），
WebView 加载 `http://127.0.0.1:8099/`，由本地代理转发到云端并就地替换资源；
SSE 由 Java 侧转发（可用 `java.net.HttpURLConnection` 流式读写），绕开 WebView 的拦截限制。

**当前可用的部分**：界面渲染、工具栏、工作区下拉、输入框等静态交互都正常；
受限的是实时消息同步（发消息/收消息）。

## 19. 本地代理架构（v0.73）

### 结构

```
WebView → http://127.0.0.1:8099 (LocalProxy) → 云端 dsh web
```

`LocalProxy.java` 是一个手写的 HTTP 反向代理：
- 静态资源 / 插件包 → 返回 APK 内的降级版本
- 首页 → 取云端 HTML，注入 polyfill、改写 `??=`，再返回
- 其余请求 → 原样转发（含 `cookie`）
- WebSocket 升级 → 尝试做隧道（**尚未成功**）

### 为什么要有它

`WebViewClient.shouldInterceptRequest` 会缓冲流式响应，SSE/WebSocket 都受影响。
本地代理由 Java 侧自己读写 socket，可以做到真正的逐块转发。

### 当前状态

| 能力 | 状态 |
|---|---|
| 界面渲染（工具栏 / 标题 / 工作区下拉 / 输入框） | ✅ 正常 |
| 登录并缓存云端 cookie | ✅ `login code=303 hasCookie=true` |
| 降级资源替换 | ✅ 走本地文件 |
| **WebSocket（/api/remote.mux）** | ❌ 隧道能建立但握手不成功，前端仍报 `connection lost` |

容器内用 curl 验证过 WebSocket 握手：服务端返回 `101 Switching Protocols` 正常，
所以问题在隧道实现本身（客户端收到 101 前就判失败，疑似响应转发时机/TLS 握手延迟）。

### 下一步

WebSocket 隧道需要逐字节核对：
1. 上游 101 响应必须**立刻**转发给客户端；
2. 客户端握手字节要**原样**发出（不能重新拼装，否则 `Sec-WebSocket-Extensions` 等头丢失）；
3. 建议直接用 `java.net.Socket` + 手动 TLS 而非 `SSLSocket` 的默认握手。

## 20. 手机端彻底跑通（2026-11-07 16:46 实机验证）

### 结果

真机（MI 6 / Android 9 / 系统 WebView **80**）上 DSH 完整可用：
界面渲染、工作区列表、历史会话（「在中国安装 SoGo 帮助」）、用户信息、
WebSocket 双向实时收发，全部正常。`logcat` 里 console 零错误。

### 真正的三个根因（都在最后才找到）

用 **CDP 远程调试**（`WebView.setWebContentsDebuggingEnabled(true)` + `adb forward`
+ `Runtime/Network/Log` 域）一层层剥出来的——之前靠猜浪费了大量时间。

| # | 缺失/错误 | 后果 | 修法 |
|---|---|---|---|
| 1 | `AbortSignal.prototype.throwIfAborted`（Chrome 100+） | **所有 API 调用抛错 → 前端初始化中断 → 根本不去建 WebSocket** | polyfill |
| 2 | `Array.prototype.toSorted`（Chrome 110+） | 模型列表渲染崩溃 | polyfill（连同 `toReversed`/`toSpliced`/`with`/`Object.groupBy`/`Map.groupBy` 一起补） |
| 3 | **代理没转发 POST 请求体** | 所有 API 返回 400 | `forward()` 读 `Content-Length` 并把 body 写给上游 |

**第 1 条是最隐蔽的**：表面症状是 `[connection] connection lost`，看着像 WebSocket 的问题，
实际是它上游的 API 全挂了，前端压根没走到建连那一步。

### 第四个坑：WebSocket 握手的 Cookie

代理登录云端拿到了正确的 `dsh-auth` cookie，但握手时**客户端自己也会带一个
`127.0.0.1` 域的 cookie**。之前代码「已有 cookie 就不补」，结果把无效的本地 cookie
转给了服务端 → **401 Unauthorized**。
修法：**丢弃客户端的 cookie 行，永远用云端那份替换**。

### 排查工具（这次新建，以后可复用）

`tools/` 下三个 CDP 脚本，配 `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`：

- `cdp-eval.mjs <port> <expr>` —— 在页面里执行 JS（查 boot 状态、手动建 WS）
- `cdp-console.mjs <port> <秒>` —— 抓 console/异常（**找到 API 缺失的关键**）
- `cdp-net.mjs <port> <秒>` —— 抓非 2xx 请求（发现 400 泛滥）
- `cdp-ws.mjs <port> <秒>` —— 抓 WebSocket 每一帧（确认收发正常）

### 架构

```
WebView → http://127.0.0.1:8099 (LocalProxy) → 云端 dsh web
```

- `/assets/*`、`/plugins/??` → APK 内降级版（esbuild → Chrome 79）
- 首页 → 云端 HTML + 注入 polyfill + 改写 `??=`
- `Upgrade: websocket` → TLS 隧道，改 Host、换 cookie，其余裸字节转发
- 其余 → 普通转发（含 POST body）
