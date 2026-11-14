# ClawsGO 协议逆向（基于 11.3，2026-10-31/11-01）

> 目标版本：ClawsGO Science **11.3**（安装包 `ClawsGO-1.1.3-x64.exe`，371 MB）
> 状态：**11.3 已被强制升级到 11.4 取代，原文件已被安装器清空**。
> 因此本文是 11.3 的**唯一留存记录**，11.4 需重新取证后再对比。

## 一、进程与配置

| 项 | 值 |
|---|---|
| 应用 | Electron，`%LOCALAPPDATA%\Programs\@clawsgodesktop\ClawsGO.exe` |
| 状态目录 | `%APPDATA%\ClawsGO\cn\`（localStorage 在 `Local Storage\leveldb`） |
| 设备配置 | `%USERPROFILE%\.clawsgo\device.cn.json` = `{apiUrl, deviceId, deviceToken, workspaceRoot}` |
| 本机实测 | apiUrl=`https://api.clawsgo.cn`，deviceId=`6e9267bf-…`，workspace=`C:\Users\Chen\ClawsGO` |
| 会话令牌 | localStorage 键 **`clawsgo_token`**，值**不是 JWT**，形如 `xxxxxxxx.yyyy=`（77 字符） |
| 域名 | `api.clawsgo.cn` / `app.clawsgo.cn` / `clawsgo.cn` → 实测解析 **39.105.229.85**；另观测到 **39.105.63.174** |
| 壳→daemon | Electron 壳 spawn `resources/node/node dist/index.mjs`，env 注入 `CLAWSGO_API_URL` / `CLAWSGO_DEVICE_TOKEN` / `CLAWSGO_WORKSPACE_ROOT` |

## 二、HTTP API

**形态**（来自 `api-*.js` 的 `je()` 封装）：

```
POST https://api.clawsgo.cn/api/<name>
headers: Authorization: Bearer <clawsgo_token>
         x-team-id: <teamId>            （可选）
         Content-Type: application/json
body:    {"data": { … }}
响应:     {"data": …, "error": null}     业务错误也常是 HTTP 200，错误在 error 字段
```

已实证可用的 RPC（**只读的三个已跑通**）：

| RPC | 参数 | 说明 |
|---|---|---|
| `getTeams` | `{}` | 返回 `teams[]`，每项有 `id`（=teamId）|
| `getDevices` | `{}` | 返回 `devices[]`，含 `lastSeenAt` |
| `getHosts` | `{teamId}` | 返回 `hosts[]`：`kind` = `local` / `cloud`、`online`、`instanceId` |
| `createHost` | `{kind:"cloud"\|"local", teamId}` | **创建云主机**（未执行，属写操作）|
| `deleteHost` | `{hostId, teamId}` | 删除（未执行）|
| `createTerminalTicket` | `{hostId, direct:false}` | 返回 `{ticket, direct}`，**ticket 一次性且秒级过期** |

本机账号实测：teamId = `c51cdcb3-082d-48d8-b1fa-e7b674191cdc`（同时是 cloud host 的 id），instanceId = `0fac9b35-57fc-4db6-85af-402bb29bb491`，`online=true`。

## 三、终端（PTY）WebSocket

连接（ticket **必须取到后立刻连**，隔几分钟就 `code=1008`）：

```
wss://api.clawsgo.cn/terminal/ws?ticket=<ticket>&cols=<n>&rows=<n>
```

**帧格式**（代码出处：`dist-app/assets/avatarImage-*.js`）：

```js
// 下行（服务端→客户端）
{t:'data', d:<base64>}        // PTY 输出
{t:'exit'} / {t:'detached', reason}

// 上行（客户端→服务端）
function lh(e){                // 按键/输入
  const bytes = new TextEncoder().encode(e);
  let s=''; for (const b of bytes) s += String.fromCharCode(b);
  return JSON.stringify({ t:'input', d: btoa(s) });
}
function uh(e,t){ return JSON.stringify({ t:'resize', cols:e, rows:t }); }
```

**踩过的坑**：`t:'data'` 只用于下行；上行必须是 `t:'input'`。发错类型服务端**不报错、也不响应**，只会静默。

## 四、设备保活 WebSocket（daemon）

```
URL: ws(s)://<apiUrl>/device/ws        头: Authorization: Bearer <deviceToken>，可选 x-team-id
上线: {type:'hello', v:3, apiOrigin, instance:<uuid>}
回执: {type:'hello_ack', pingMs?, links?}
心跳: 每 30s 发 {type:'presence'}
看门狗: 5s 一跳，看 socket.bytesRead 是否增长；静默 pingMs×3 判死
重连: 退避 [500,1000,2000,4000,8000,15000] ms（±30% 抖动）
拒登: {type:'reject', reason} → 退出码 40 通用 / 41 unknown_device / 42 version / 43 revoked / 44 superseded，且**不再重连**
分配: 服务端在 hello_ack/links 里下发 teamId 列表；daemon 对每个 team 各开一条带 x-team-id 的连接（空 tag=个人通道）
消息类型: hello/hello_ack/ready/presence/links/ping/turns/turn_stream/turn_exit/pty_data/pty_exit/pty_superseded/fs_data/fs_end/fs_event/fs_watch_exit/rpc/rpc_result/error
```

## 五、云主机本体（实测）

| 项 | 值 |
|---|---|
| 运行时 | **gVisor** 沙箱容器（`uname` = `4.19.0-gvisor`），hostname 形如 `e1acd81a3e5a` |
| CPU / 内存 | 2 核 / 4096 MB，**无 swap** |
| `/` | **50 G 临时盘**（重启清空）|
| **`/home/user`** | **9.8 G 长期盘**，已用 2.3 G，是 HOME ⇒ **一切持久产物都放这里** |
| 预装 | `node v24.18.0`（`/usr/local/bin/node`）、`git`（`/usr/bin/git`）；**无 `dsh`** |
| 注意 | 全局 `npm i -g` 落到 `/usr/local`（临时盘），重启即失 |

## 六、方法论教训

1. **先找证据再发请求**：三次失败全因为猜帧格式（裸文本 → `t:'data'`），而答案就在自己的前端包里。
2. **ticket 一次性且短命**：取票与连接必须在同一进程内、相隔数秒。
3. **`online=true` 需要旁证**：真正证明主机活着的是拿到 shell 提示符，而不是接口字段。
4. **写操作先审批**：本项目的写请求都经过专职「写操作审批员」子 Agent（结论/理由/条件三行）。

## 七、桌面（图形）通道 —— 2026-11-01 实测打通

**关键 RPC**（之前一直找不到，因为它不叫 ticket）：

```
POST /api/openHostView
body: {"data":{"hostId":"<hostId>"}}          hostId 与 teamId 相同：c51cdcb3-…
→ {"data":{"url":"https://6080-<instanceId>.sandbox.dormice.clawsgo.cn/",
           "password":"2c7ebeb7"}}
```

- `url` 换成 `wss://` 即是 **websockify + noVNC** 通道，首帧 `RFB 003.008`；
- 安全类型 **2 = VNC Authentication**（DES 挑战），密码就是返回的 `password`（8 位）；
- 端口 6080，域名按 `instanceId` 拼：`6080-<instanceId>.sandbox.dormice.clawsgo.cn`。

**自建客户端**：`tools/clawsgo/viewer/clawscreen.mjs`
读本地 `clawsgo_token` → 调 `openHostView` → 页面用 `@novnc/novnc` 连 wss 并带密码。
窗口 800×600，用 `resizeSession=true` 让远端改成该分辨率（不要用 `scaleViewport` 拉伸，长宽比会变形）。

**教训**：我在 `dist-app` 里搜 `desktop`/`rfb`/`ticket` 全是死路；真正的答案来自 **CDP 抓一次真实请求**（`--remote-debugging-port=9222` + 钩住 `WebSocket`/`Network`）。

## 八、端口隧道：把容器 3080 搬到本机（2026-11-01 打通）

目标：不买公网云机、不走 VNC，让本机浏览器直接开容器里的 DSH Web。

**做法**：复用 `/terminal/ws`（同一套帧格式），在其上跑一条多路复用 TCP 隧道。

```
浏览器 http://127.0.0.1:3083/?token=…
   → 本机转发器(tunnel-local.mjs, net.listen)
   → /terminal/ws  {t:'input'} / {t:'data'}  base64 分帧
   → 容器内助手(/tmp/t.js)  → 127.0.0.1:3081
```

帧（纯文本行，避开 PTY 二进制问题）：`o <id>` 开连接 / `d <id> <base64>` 数据 / `c <id>` 关闭。

**实测**：`HTTP 200  37654 B  title: DeepSeek Harness` —— 端到端贯通。

**两个坑**：

1. 本机 3080 被本地 DSH 占用 ⇒ 隧道要另开端口（本次用 3083）；
2. DSH Web 需要 `?token=`，而 token 只在启动时打印 ⇒ 在容器里用**另一个端口**再起一个实例拿 token，不影响正在用的那个：
   `nohup dsh web --port 3081 --no-open > /tmp/dsh3081.log 2>&1 &` 然后 `grep -o 'token=[A-Za-z0-9_-]*' /tmp/dsh3081.log`。

**注意**：PTY 通道不适合大流量（base64 膨胀 + 终端缓冲），网页首次加载 37 KB 可以，大量静态资源/WebSocket 长连接会慢。真要长期用，优先考虑把静态资源缓存到本机。
