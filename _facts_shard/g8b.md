# 分片 g8b
ClawsTerm手机端APK | 版本 | v0.33 | | ClawsTerm-视觉通道.md:3 | 高
画面通道 | 协议与端口 | VNC 6080，单向 | | ClawsTerm-视觉通道.md:13 | 高
画面通道 | 每帧数据量 | 3.07 | MB/帧 | ClawsTerm-视觉通道.md:14 | 高
上传通道 | 接口域名 | api.clawsgo.cn 文件接口 | | ClawsTerm-视觉通道.md:16 | 高
上传通道 | 吞吐 | 3.15 | MB/s | ClawsTerm-视觉通道.md:17 | 高
上传通道 | 吞吐 | 2.39 | MB/s | ClawsTerm-视觉通道.md:90 | 高 | 冲突
上传通道 | 实测样本 | 5 MB / 1.66 s | | ClawsTerm-视觉通道.md:39 | 高 | 冲突
上传通道 | 实测样本 | 5 MB / 2.19 s | | ClawsTerm-视觉通道.md:90 | 高 | 冲突
画面通道 | 编码 | RFB Raw，无损 | | ClawsTerm-视觉通道.md:24 | 高
像素 | 每像素承载字节数 | 3（R,G,B） | 字节 | ClawsTerm-视觉通道.md:25 | 高
灰度分级 | 误码率 | 0.012% | | ClawsTerm-视觉通道.md:26 | 高
灰度分级 | 测试档位 | 16/32/64/128，固定 7 格 | | ClawsTerm-视觉通道.md:38 | 高
全屏分辨率 | 值 | 1280×800 | | ClawsTerm-视觉通道.md:27 | 高
单帧容量 | 值 | 3,072,000 | 字节 | ClawsTerm-视觉通道.md:34 | 高
链路吞吐 | 值 | 4.5–5.2 | MB/s | ClawsTerm-视觉通道.md:33 | 高
链路吞吐 | 采样窗口 | 10–12 秒收 57–65 MB | | ClawsTerm-视觉通道.md:33 | 高
单帧耗时 | 值 | ≈5.2 | s | ClawsTerm-视觉通道.md:35 | 高
单帧耗时 | 3 帧实测 | 15.62 | s | ClawsTerm-视觉通道.md:35 | 高
像素误码 | 值 | 0（关闭光标渲染后） | | ClawsTerm-视觉通道.md:37 | 高
1 MB 文件传输 | 块命中 | 1024/1024 全好 | | ClawsTerm-视觉通道.md:36 | 高
x11vnc | 必须参数 | -cursor none | | ClawsTerm-视觉通道.md:46 | 高
帧格式 | 魔数偏移0 | CFRM | | ClawsTerm-视觉通道.md:54 | 高
帧格式 | seq 偏移4 | u32 | | ClawsTerm-视觉通道.md:55 | 高
帧格式 | totalLen 偏移8 | u32 | | ClawsTerm-视觉通道.md:56 | 高
帧格式 | blockSize 偏移12 | 1024 | 字节 | ClawsTerm-视觉通道.md:57 | 高
帧格式 | blockCount 偏移16 | u32 | | ClawsTerm-视觉通道.md:58 | 高
帧格式 | 块区偏移28 | data[1024] + crc32[4] | | ClawsTerm-视觉通道.md:59 | 高
帧格式 | tx6 差异 | 每块另带块号 | | ClawsTerm-视觉通道.md:59 | 高
上传接口 | 方法与路径 | POST https://api.clawsgo.cn/api/uploadConversationFile | | ClawsTerm-视觉通道.md:80 | 高
上传接口 | 认证头 | Authorization: Bearer <clawsgo_token> | | ClawsTerm-视觉通道.md:82 | 高
上传接口 | 团队头 | x-team-id: <teamId> | | ClawsTerm-视觉通道.md:83 | 高
上传接口 | 内容类型 | multipart/form-data | | ClawsTerm-视觉通道.md:84 | 高
上传接口 | 参数位置约束 | 必须在 query，文件放 body | | ClawsTerm-视觉通道.md:77 | 高
上传接口 | 成功响应 | {"data":{"file":{"name":"up.txt","path":"./up.txt"}},"error":null} | | ClawsTerm-视觉通道.md:88 | 高
上传接口 | 错误码 | INVALID_PARAM（参数放 multipart 时） | | ClawsTerm-视觉通道.md:91 | 高
上传接口 | 错误文本 | invalid relative path（dirPath 传 /home/user） | | ClawsTerm-视觉通道.md:109 | 高
服务端RFB像素格式 | 值 | BGRX | | ClawsTerm-视觉通道.md:96 | 高
端口代理 | URL 模板 | https://<端口>-<instanceId>.sandbox.dormice.clawsgo.cn/ | | ClawsTerm-视觉通道.md:125 | 高
端口代理 | 后端未监听时状态码 | 502 | | ClawsTerm-视觉通道.md:128 | 高
端口代理 | 服务起来后状态码 | 200 | | ClawsTerm-视觉通道.md:129 | 高
dsh web | 实测端口 | 3300 | | ClawsTerm-视觉通道.md:134 | 高
dsh web | --host 0.0.0.0 | 被拒绝（等同 RCE 暴露） | | ClawsTerm-视觉通道.md:140 | 高
容器 eth0 地址 | 实测值 | 172.18.0.239 | | ClawsTerm-视觉通道.md:141 | 高
公网URL | HTTP 状态 | 200 | | ClawsTerm-视觉通道.md:149 | 高
公网URL | 响应体大小 | 37,718 | B | ClawsTerm-视觉通道.md:149 | 高
公网URL | title | DeepSeek Harness | | ClawsTerm-视觉通道.md:150 | 高
dsh web token | 变化规律 | 每次重启都会变 | | ClawsTerm-视觉通道.md:152 | 高
token 抓取 | 命令 | grep -oE 'token=[A-Za-z0-9_-]{10,}' /tmp/dsh3300.log | | ClawsTerm-视觉通道.md:153 | 高
APK | 版本·原生UI加载 | v0.41 起 WebView 直接加载公网 URL | | ClawsTerm-视觉通道.md:155 | 高
dsh_gate 网关 | 端口 | 3400 | | ClawsTerm-视觉通道.md:161 | 高
dsh_gate 网关 | token 读取路径 | /tmp/dsh_token.txt | | ClawsTerm-视觉通道.md:169 | 高
dsh_gate 网关 | token 写入者 | dsh_supervisor.py | | ClawsTerm-视觉通道.md:169 | 高
dsh_gate 网关 | Host 改写目标 | 3300 域名 | | ClawsTerm-视觉通道.md:171 | 高
dsh_gate 网关 | Origin 改写目标 | https://3300-… | | ClawsTerm-视觉通道.md:172 | 高
dsh_gate 网关 | 只改 Host 不改 Origin | 403 forbidden | | ClawsTerm-视觉通道.md:184 | 高
dsh_gate 网关 | Host 不改写 | 403（cookie authority 绑 3300） | | ClawsTerm-视觉通道.md:185 | 高
/api/remote.mux | 升级结果 | HTTP 101 Switching Protocols | | ClawsTerm-视觉通道.md:180 | 高
dsh 鉴权 | cookie 名 | dsh-auth-<hash> | | ClawsTerm-视觉通道.md:189 | 高
dsh 鉴权 cookie | 有效期 | 到 2026-12 左右 | | ClawsTerm-视觉通道.md:192 | 高
dsh 鉴权 cookie | 跨进程重启 | 仍有效，HTTP 200 / 37,718 B | | ClawsTerm-视觉通道.md:191 | 高
App | 版本·cookie 策略实现 | v0.48 | | ClawsTerm-视觉通道.md:194 | 高
WiFi | SSID | GOWE-2.4G | | ClawsTerm-视觉通道.md:206 | 高
板卡 WiFi | IP | 192.168.8.66 | | ClawsTerm-视觉通道.md:206 | 高
板卡 WiFi | IP | 192.168.8.55 | | ClawsTerm-视觉通道.md:351 | 高 | 冲突
板卡 WiFi | IP | 192.168.8.55/66 | | ClawsTerm-视觉通道.md:265 | 中 | 冲突
WiFi 芯片 | 型号 | RM2/CYW43439，2.4GHz | | ClawsTerm-视觉通道.md:206 | 高
DNS | 解析结果 | api.clawsgo.cn → 39.105.229.85 | | ClawsTerm-视觉通道.md:207 | 高
纯TCP+HTTP | 实测日志 | [tcp] connected err=0 + [recv] 195 bytes | | ClawsTerm-视觉通道.md:208 | 高
T命令 | 作用 | 切到纯 TCP 模式 | | ClawsTerm-视觉通道.md:209 | 高
altcp TLS | 失败错误码 | -15 (ERR_CLSD) | | ClawsTerm-视觉通道.md:213 | 高
lwIP 堆 | 调整范围 | 8 KB → 32 KB | | ClawsTerm-视觉通道.md:216 | 高
lwIP 堆 | 调整后结果 | 无变化，仍 -15 | | ClawsTerm-视觉通道.md:247 | 高
ALTCP_MBEDTLS_AUTHMODE | 值 | MBEDTLS_SSL_VERIFY_NONE | | ClawsTerm-视觉通道.md:217 | 高
altcp_connect | 返回值 | ret=0（排队成功） | | ClawsTerm-视觉通道.md:250 | 高
SNI | 实测打印 | [tls] SNI=api.clawsgo.cn | | ClawsTerm-视觉通道.md:251 | 高
板级 SDK | 版本 | 2.3.0 | | ClawsTerm-视觉通道.md:225 | 高
SDK 2.3.0 | RP2350B-Plus-W 板级头 | 没有 | | ClawsTerm-视觉通道.md:225 | 高
板级头文件 | 采用文件 | waveshare_rp2350b_plus_w.h | | ClawsTerm-视觉通道.md:225 | 高
PICO_CYW43_SUPPORTED | CMake 级定义 | pico_board_cmake_set(PICO_CYW43_SUPPORTED, 1) | | ClawsTerm-视觉通道.md:226 | 高
PICO_CYW43_SUPPORTED | C 级定义 | #define PICO_CYW43_SUPPORTED 1 | | ClawsTerm-视觉通道.md:226 | 高
PICO_BOARD_HEADER_DIRS | 设置时机 | 必须在 include(pico_sdk_import.cmake) 之前 | | ClawsTerm-视觉通道.md:228 | 高
CYW43 引脚 REG_ON | 引脚号 | 36 | | ClawsTerm-视觉通道.md:227 | 高
CYW43 引脚 DATA | 引脚号 | 37 | | ClawsTerm-视觉通道.md:227 | 高
CYW43 引脚 CS | 引脚号 | 38 | | ClawsTerm-视觉通道.md:227 | 高
CYW43 引脚 CLK | 引脚号 | 39 | | ClawsTerm-视觉通道.md:227 | 高
RP2350B-Plus-W | 串口 | COM18 | | ClawsTerm-视觉通道.md:234 | 高
RP2040 | 串口 | COM19 | | ClawsTerm-视觉通道.md:235 | 高
RP2350B-Plus-W 后门 | X 命令作用 | 拉低 GPIO42 复位对板 | | ClawsTerm-视觉通道.md:234 | 高
RP2040 后门 | X 命令作用 | 拉低 GPIO26 复位对板 | | ClawsTerm-视觉通道.md:235 | 高
RP2040 后门 | S 命令返回 | [alive] RP2040 在位 | | ClawsTerm-视觉通道.md:237 | 高
TLS 1.2 到 api.clawsgo.cn | 结果 | 成功，handshake: done | | ClawsTerm-视觉通道.md:267 | 高
POST /api/openHostView | HTTP 状态 | 200 | | ClawsTerm-视觉通道.md:268 | 高
保活循环 | 周期 | 60 | 秒 | ClawsTerm-视觉通道.md:269 | 高 | 冲突
保活循环 | 周期 | 30 | 秒 | ClawsTerm-视觉通道.md:344 | 高 | 冲突
保活固件 | 自动开始延迟 | 上电后 10 秒无命令 | | ClawsTerm-视觉通道.md:270 | 高
TLS 握手根因 | 缺失宏 | MBEDTLS_KEY_EXCHANGE_ECDHE_RSA_ENABLED | | ClawsTerm-视觉通道.md:274 | 高
服务器 TLS1.2 套件 | 值 | ECDHE-RSA-AES128-GCM-SHA256 | | ClawsTerm-视觉通道.md:275 | 高
6080 域名 TLS | mbedTLS 错误码 | -19968 (-0x4E00 = MBEDTLS_ERR_ECP_VERIFY_FAILED) | | ClawsTerm-视觉通道.md:287 | 高
6080 域名 TLS | Server SignatureAlgorithm | 3 (ECDSA) | | ClawsTerm-视觉通道.md:286 | 高
6080 域名 TLS | Server HashAlgorithm | 6 (SHA-512) | | ClawsTerm-视觉通道.md:286 | 高
6080 域名 TLS | ECDH 曲线 | x25519 | | ClawsTerm-视觉通道.md:285 | 高
关闭 CURVE25519 后 | 结果 | 仍然 -15 | | ClawsTerm-视觉通道.md:315 | 高
mbedtls 调试 | 打开方式 | mbedtls_debug_set_threshold(4) | | ClawsTerm-视觉通道.md:318 | 高
保活固件 | 失败重连门限 | 连续失败 8 次自动重连 WiFi | | ClawsTerm-视觉通道.md:346 | 高
保活固件 | 源码位置 | DeepSeekCode\claws_keepalive\ 与 tools\clawsgo\keepalive\ | | ClawsTerm-视觉通道.md:342 | 高
保活成功判定 | 规则 | 收到 200 即成功并清零失败计数 | | ClawsTerm-视觉通道.md:346 | 高
保活实测 | recv 字节数 | 440 | 字节 | ClawsTerm-视觉通道.md:354 | 高
openHostView 返回 | 画面通道主机名 | 6080-0fac9b35-...sandbox.dormice.clawsgo.cn | | ClawsTerm-视觉通道.md:355 | 高
dsh 版本 | 值 | 0.2.1-rc.2 | | ClawsTerm-视觉通道.md:415 | 高
dsh-client-ui-* 插件数 | 值 | 57 | 个 | ClawsTerm-视觉通道.md:415 | 高
真机 WebView | 版本 | Chrome 80 | | ClawsTerm-视觉通道.md:538 | 高
DSH 前端 | 最低内核要求 | Chrome 84+（WeakRef） | | ClawsTerm-视觉通道.md:370 | 高
Android 11 模拟器 | WebView 版本 | 83 | | ClawsTerm-视觉通道.md:437 | 高
模拟器 | 镜像/ABI | SDK emulator + x86_64 镜像 + 手写 AVD | | ClawsTerm-视觉通道.md:429 | 高
replaceChildren | 缺失于 | Chrome 86+ | | ClawsTerm-视觉通道.md:444 | 高
WeakRef | 缺失于 | Chrome 84+（引擎特性） | | ClawsTerm-视觉通道.md:445 | 高
Promise.withResolvers | 缺失于 | Chrome 85+/119+ | | ClawsTerm-视觉通道.md:446 | 高
Intl.Segmenter | 缺失于 | Chrome 87+ | | ClawsTerm-视觉通道.md:448 | 高
String.replaceAll | 缺失于 | Chrome 85+ | | ClawsTerm-视觉通道.md:449 | 高
AbortSignal.any | 缺失于 | Chrome 116+ | | ClawsTerm-视觉通道.md:450 | 高
AbortSignal.prototype.throwIfAborted | 缺失于 | Chrome 100+ | | ClawsTerm-视觉通道.md:549 | 高
Array.prototype.toSorted | 缺失于 | Chrome 110+ | | ClawsTerm-视觉通道.md:550 | 高
esbuild 降级目标 | 值 | --target=chrome79 | | ClawsTerm-视觉通道.md:447 | 高
插件包 | 大小 | 10 | MB | ClawsTerm-视觉通道.md:447 | 高
APK 体积 | SKIP_NATIVE=1 前后 | 59 MB → 3 MB | | ClawsTerm-视觉通道.md:430 | 高
构建脚本 | 支持的开关 | GECKO_ABI（arm64/x86_64）与 SKIP_NATIVE=1 | | ClawsTerm-视觉通道.md:430 | 高
Uri.getPath 实测 | /plugins/??@deepseek-ai/xxx 取值 | /plugins/ | | ClawsTerm-视觉通道.md:455 | 高
Uri.getQuery 实测 | /plugins/??@deepseek-ai/xxx 取值 | ?@deepseek-ai/xxx（只有一个 ?） | | ClawsTerm-视觉通道.md:456 | 高
插件拦截条件 | 必须写法 | contains("@deepseek-ai/") | | ClawsTerm-视觉通道.md:457 | 高
插件加载 | 路数 | 3（combo1/combo2 preload + combo3 client.js） | | ClawsTerm-视觉通道.md:460 | 高
/plugins/?? 合并请求 | HTTP 状态 | 404 | | ClawsTerm-视觉通道.md:395 | 高
启动诊断 | 分层状态码 | home=303 asset=200 plugin=404 | | ClawsTerm-视觉通道.md:398 | 高
启动失败 | 未激活必需插件数 | 2 | 个 | ClawsTerm-视觉通道.md:404 | 高
启动诊断 | 等待服务的插件数 | 5 | 个 | ClawsTerm-视觉通道.md:405 | 高
web-runtime 插件 | 未激活原因 | Missing services: webServer | | ClawsTerm-视觉通道.md:408 | 高
本地代理 LocalProxy | 监听端口 | 8099 | | ClawsTerm-视觉通道.md:489 | 高
本地代理 | 加载地址 | http://127.0.0.1:8099/ | | ClawsTerm-视觉通道.md:490 | 高
本地代理 | 版本 | v0.73 | | ClawsTerm-视觉通道.md:496 | 高
本地代理登录 | 实测日志 | login code=303 hasCookie=true | | ClawsTerm-视觉通道.md:520 | 高
POST body 未转发 | 后果 | 所有 API 返回 400 | | ClawsTerm-视觉通道.md:551 | 高
WebSocket 握手 | 错误 cookie 后果 | 401 Unauthorized | | ClawsTerm-视觉通道.md:560 | 高
SSE 容器内 curl | 结果 | content-type: text/event-stream，收到 ': connected' 与 data: | | ClawsTerm-视觉通道.md:482 | 高
CDP 调试 | adb forward 命令 | adb forward tcp:9222 localabstract:webview_devtools_remote_<pid> | | ClawsTerm-视觉通道.md:565 | 高
CDP 脚本 | 用途·console | cdp-console.mjs <port> <秒> 抓 console/异常 | | ClawsTerm-视觉通道.md:568 | 高
CDP 脚本 | 用途·net | cdp-net.mjs <port> <秒> 抓非 2xx 请求 | | ClawsTerm-视觉通道.md:569 | 高
CDP 脚本 | 用途·ws | cdp-ws.mjs <port> <秒> 抓 WebSocket 每帧 | | ClawsTerm-视觉通道.md:570 | 高
真机环境 | 机型/系统 | MI 6 / Android 9 | | ClawsTerm-视觉通道.md:538 | 高
截图目录清理 | 目录项数变化 | 93 → 53 | | ClawsTerm-视觉通道.md:424 | 高
报错截图删除 | 数量 | 40 | 张 | ClawsTerm-视觉通道.md:424 | 高
手稿照片删除 | 数量 | 34（保留 1 张） | 张 | ClawsTerm-视觉通道.md:425 | 高
plugin_manager | list_plugins 返回条目数 | 207 | 条 | ClawsTerm-视觉通道.md:111 | 高
headless profile | 缺失错误码 | MISSING_CREDENTIAL: llm-deepseek | | ClawsTerm-视觉通道.md:107 | 高
凭据存储路径 | 值 | ~/.dsh/llm-deepseek/files-v3.json | | ClawsTerm-视觉通道.md:107 | 高
安全审计 | 高危条数 | 2 | 条 | 安全审计-gui-2026-11-05.md:3 | 高
安全审计 | 中危条数 | 5 | 条 | 安全审计-gui-2026-11-05.md:3 | 高
安全审计 | 低危条数 | 13 | 条 | 安全审计-gui-2026-11-05.md:3 | 高
安全审计 | 存疑条数 | 6 | 条 | 安全审计-gui-2026-11-05.md:3 | 高
H1 注入点 | 文件:行 | DeepSeekCode/tools/gui/verify-action.ps1:96 | | 安全审计-gui-2026-11-05.md:11 | 高
H1 调用链 | 入口 | dsh-plugins/dsh-gui/index.js:232 | | 安全审计-gui-2026-11-05.md:11 | 高
H1 实测 | 返回 | ok:true, exitCode:0, verdict=unchanged | | 安全审计-gui-2026-11-05.md:12 | 高
H2 注入点 | 文件:行 | DeepSeekCode/tools/gui/launch-on-vd.ps1:44 与 :48 | | 安全审计-gui-2026-11-05.md:18 | 高
gui_* 工具总数 | 值 | 10 | 个 | 安全审计-gui-2026-11-05.md:103 | 高
M1 落盘 | 文件字节数 | 153016 | 字节 | 安全审计-gui-2026-11-05.md:28 | 高
M1 落盘 | PNG magic | 89 50 4E 47 | | 安全审计-gui-2026-11-05.md:28 | 高
M1 | 越权范围 | 任意路径写/覆盖/建目录，且在 DSH 文件沙箱之外 | | 安全审计-gui-2026-11-05.md:25 | 高
M4 阈值公式 | 值 | $effective = [Math]::Max($Threshold, $baseRatio * 3) | | 安全审计-gui-2026-11-05.md:47 | 高
M4 实测 | base 噪声 | 8.487% | | 安全审计-gui-2026-11-05.md:48 | 高
M4 实测 | 实际变化 ratio | 9.809% | | 安全审计-gui-2026-11-05.md:48 | 高
M4 实测 | 抬升后阈值 | 25.461% | | 安全审计-gui-2026-11-05.md:48 | 高
M4 | actionError 非空时退出码 | 0（仍 ok:true） | | 安全审计-gui-2026-11-05.md:47 | 高
M5 CDP 客户端超时 | 值 | 15 | s | 安全审计-gui-2026-11-05.md:54 | 高
gui_browser 端口探测 | port=3080 实测 | HTTP 404 from /json/list | | 安全审计-gui-2026-11-05.md:82 | 高
L1 非法句柄 | hwnd=0x1 实测 | exit 6，报「cloaked（值=-1）」 | | 安全审计-gui-2026-11-05.md:61 | 高
L1 超长句柄 | ToInt64('FFFFFFFFFFFFFFFFF',16) | 溢出 ⇒ exit 1 | | 安全审计-gui-2026-11-05.md:61 | 高
L2 负索引 | PowerShell 实测 | @('a','b','c')[-1] = 'c' | | 安全审计-gui-2026-11-05.md:62 | 高
L3 负数 maxNodes | -MaxNodes -1 实测 | 无输出、exit 0 | | 安全审计-gui-2026-11-05.md:63 | 高
L5 gui_zoom size | size=30000 后果 | 约 3.6 GB 的 Bitmap 分配尝试 | | 安全审计-gui-2026-11-05.md:65 | 高
L13 孙进程残留 | execFileSync(timeout:1500) 后 | pwsh -Command "Start-Sleep 25" 仍存活 | | 安全审计-gui-2026-11-05.md:109 | 高
L13 轮询间隔 | 值 | 400 | ms | 安全审计-gui-2026-11-05.md:73 | 高
hwnd 十六进制解析 | ToInt64('0x20A60',16) | 133728 | | 安全审计-gui-2026-11-05.md:93 | 高
gui_launch 多参数 | 2 个及以上参数实测 | A positional parameter cannot be found that accepts argument 'B' | | 安全审计-gui-2026-11-05.md:41 | 高
窗口枚举过滤 | 最小尺寸门限 | 小于 80×60 被过滤 | | 安全审计-gui-2026-11-05.md:97 | 高
gui_capture 非前台 | 退出码 | exit 4 | | 安全审计-gui-2026-11-05.md:94 | 高
gui_click 越界 | 退出码 | exit 2 | | 安全审计-gui-2026-11-05.md:95 | 高
gui_vdd -Serve | 总开关文件 | %TEMP%\picophone-vdd.enable | | 安全审计-gui-2026-11-05.md:96 | 高
OUTPUT_SCHEMA.exitCode | 类型 | ['number','null'] | | 安全审计-gui-2026-11-05.md:92 | 高
脱敏状态文件 | 字段集 | at/cursorX/cursorY/foreground/layout/imeConv/imeSent | | 安全审计-gui-2026-11-05.md:90 | 高
截图残留 | 数量 | 19 个 verify-*.png、9 个 dsh_gui | | 安全审计-gui-2026-11-05.md:91 | 高
复现环境 | DSH 版本 | 0.2.1-rc.2 | | 安全审计-gui-2026-11-05.md:103 | 高
复现环境 | 审计时唯一可见窗口 | hwnd=0x701D6（360 浏览器，960×1040） | | 安全审计-gui-2026-11-05.md:103 | 高
空窗口 JSON 解析 | 报错文本 | Unexpected end of JSON input | | 安全审计-gui-2026-11-05.md:71 | 高
桥接插件 | inbox 轮询周期 | 500 | ms | ClawsTerm-桥接插件设计.md:20 | 中
桥接插件 | 消息文件名模式 | msg-*.json | | ClawsTerm-桥接插件设计.md:21 | 中
桥接插件 | 消息字段 | {text, images:[path]} | | ClawsTerm-桥接插件设计.md:21 | 中
桥接插件 | 画面帧载荷路径 | /tmp/vmodem_in.bin | | ClawsTerm-桥接插件设计.md:24 | 中
桥接插件 | 状态文件路径 | ~/.dsh/storages/<plugin>/state.json | | ClawsTerm-桥接插件设计.md:25 | 中
桥接插件 | 实际状态文件 | ~/.dsh/storages/clawsterm-bridge/state.json | | ClawsTerm-桥接插件设计.md:67 | 高
sendMessage 约束 | 规则 | 只能发给 sender 的直接父级或直接可续子级 | | ClawsTerm-桥接插件设计.md:41 | 高
SubagentPromptRequest | 字段 | parentSessionId, childSessionId, mode:'continuable', delivery 取值 queue 或 steer | | ClawsTerm-桥接插件设计.md:51 | 高
会话事件名 | 值 | assistant/message（SessionEventMap 已确认存在） | | ClawsTerm-桥接插件设计.md:48 | 高
ctx.timer.interval | 来源插件 | cordis-plugin-timer（已启用） | | ClawsTerm-桥接插件设计.md:16 | 高
会话命令 /new | 作用 | 在默认工作区新建会话并切换 | | ClawsTerm-桥接插件设计.md:75 | 中
会话命令 /ws | 参数 | <目录>，新建会话并切换 | | ClawsTerm-桥接插件设计.md:76 | 中
会话命令 /list | 作用 | 列出会话，* 标记当前 | | ClawsTerm-桥接插件设计.md:77 | 中
会话命令 | 引入版本 | v0.3 | | ClawsTerm-桥接插件设计.md:69 | 中
会话创建 API | 调用形态 | agentLoop.create(id, {}, { cwd }) | | ClawsTerm-桥接插件设计.md:81 | 高
容器环境 | plugin_manager | 没有 | | ClawsTerm-桥接插件设计.md:31 | 高
容器落地路径 | 值 | ~/.dsh/profiles/web/node_modules/ + cordis.patch.yml | | ClawsTerm-桥接插件设计.md:31 | 中
文档历史精简 | 提交数变化 | 148 → 33 | 个提交 | 文档化迁移报告.md:4 | 高
历史精简日期 | 值 | 2026-10-05 | | 文档化迁移报告.md:4 | 高
备份分支 | 名称 | pre-cleanup-1005 | | 文档化迁移报告.md:5 | 高
迁移基线 | 主仓库提交 | a8d2373 | | 文档化迁移报告.md:12 | 高
迁移执行者 | 空间/分支 | _agents/doctidy ／ agent/doctidy | | 文档化迁移报告.md:10 | 高
第1趟措辞 | 改动行数 | 44 | 行 | 文档化迁移报告.md:24 | 高
第1趟措辞 | 术语计数 | 70 → 22 | | 文档化迁移报告.md:24 | 高
第2趟改名 | git mv 文件数 | 13 | 个 | 文档化迁移报告.md:25 | 高
第2趟改名 | 引用改动行数 | 346 | 行 | 文档化迁移报告.md:25 | 高
末次提交 diff | 统计 | 30 files changed, 345 insertions(+), 717 deletions(-) | | 文档化迁移报告.md:27 | 高
docs/ 目录 | 文档数 | 20 份（原 7 + 迁入 13） | | 文档化迁移报告.md:31 | 高
判据⑤ | 验收线与实测 | 0 / 0（扫描 802 个文本文件） | | 文档化迁移报告.md:70 | 高
判据② | 实测术语数 | 17 | 处 | 文档化迁移报告.md:71 | 高
判据② | 分布 | 历史.md(3)/当前状态.md(12)/工作守则.md(1)/模型选择.md(1) | | 文档化迁移报告.md:71 | 高
判据⑥ | 上限 | 25 | | 文档化迁移报告.md:72 | 高
判据① | 实测旧名残留 | 28 | 行 | 文档化迁移报告.md:73 | 高
判据③ | 验收线 | 2 | | 文档化迁移报告.md:74 | 高
判据③ | 实测断链 | 25 = 2 真实 + 23 记录块 | | 文档化迁移报告.md:74 | 高
记录块行区间 | 值 | 477–541 | | 文档化迁移报告.md:84 | 高
术语基线 | 实测值 | 70 / 457 行（cf6decd、a8d2373 一致） | | 文档化迁移报告.md:116 | 高
术语基线 | 旧测值 | 57 / 380（737cff8 时测） | | 文档化迁移报告.md:115 | 高 | 冲突
第1轮报告 | 归档路径 | debug_logs/AUDIT-文档化-第1轮.txt | | 文档化迁移报告.md:130 | 高
第1轮报告若留存 | 判据冲击 | §③ 25 → 103、§② 17 → 36 | | 文档化迁移报告.md:128 | 高
§⑥ 严格检查命中 | 位置 | docs/当前状态.md:529 | | 文档化迁移报告.md:89 | 高
提交链 1 | 哈希 | 15f175c | | 文档化迁移报告.md:21 | 高
提交链 2 | 哈希 | 38f5fcd | | 文档化迁移报告.md:22 | 高
提交链 3 | 哈希 | 0f5bf77 | | 文档化迁移报告.md:23 | 高
提交链 4 | 哈希 | 85c8ec4 | | 文档化迁移报告.md:24 | 高
提交链 5 | 哈希 | 9466af8 | | 文档化迁移报告.md:25 | 高
假阳性修复 | 提交哈希 | d5d6e33 | | 文档化迁移报告.md:119 | 高
