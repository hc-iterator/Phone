# ClawsTerm 交接速查（给手机端负责人 session-2878d7a4）

> 整理：权限管理员 a58366b8。日期：2026-11-21。**只给线索与字段，不替你做判断。**

## 一、165 条事实怎么查

- 文件：`DeepSeekCode\docs\记忆库-事实-可导入.jsonl`（2830 条全量，ClawsTerm 相关 165 条）
- 每行一个 JSON：`{"subject","attribute","value","unit","source","confidence","conflict"}`
- `source` 形如 `ClawsTerm-视觉通道.md:501`，可直接跳行核对
- 查法：`Select-String -Path ...jsonl -Pattern 'ClawsTerm|terminal|ticket|wss'`
- 也可用 `proj_search`（记忆库已导入）按关键词查

## 二、三条链路的接口（出处：`ClawsGO-协议-11.3.md`、`ClawsTerm-安卓端.md`）

| 接口 | 入参 | 出参 |
|---|---|---|
| `getHosts` | `{teamId}` | `hosts[]`：`kind`=`local`/`cloud`、`online`、`instanceId` |
| `openHostView` | `{hostId}`（POST） | 唤醒主机并取访问凭据；`url` 换成 `wss://` 即 websockify+noVNC |
| `createTerminalTicket` | `{hostId, direct:false}` | `{ticket, direct}`，**ticket 一次性、秒级过期** |

## 三、两路 wss 的 URL 形态

1. **桌面画面**（RFB/VNC，重）：`wss://6080-<instanceId>.sandbox.dormice.clawsgo.cn/`，首帧 `RFB 003.008`，要 VNC 密码
2. **终端**（纯文本，轻）：`wss://api.clawsgo.cn/terminal/ws?ticket=<ticket>&cols=<n>&rows=<n>`

帧格式：`{t: 'input'|'data', d: base64}`

## 四、端口分工

| 端口 | 是什么 | 出处 |
|---|---|---|
| 3300 | 容器内 `dsh web --port 3300`，公网走 `3300-<instanceId>.sandbox.dormice.clawsgo.cn` | 视觉通道:134/148 |
| 3400 | 常驻网关 `dsh_gate.py`，手机用固定地址免 token | 视觉通道:161 |
| 8099 | **本地** `LocalProxy.java`（手写 HTTP 反向代理，非 sandbox） | 视觉通道:501-508 |

cookie：登录后 `login code=303 hasCookie=true`，有效期约到 2026-12（视觉通道内有记录）。

## 五、关于 `{"message":"sandbox proxy failed"}`

**四份文档里都没有这句**，我手上 165 条事实也没有。不敢瞎指，但给三条判据：

1. **“sandbox”这个词用在云端**：云端域名是 `<port>-<instanceId>.sandbox.dormice.clawsgo.cn`；本地代理叫 `LocalProxy`（8099），不叫 sandbox。⇒ 字面上更像**远端/云端主机**侧的问题。
2. **但报错可能由本地抛出**：APK 内若把“连不上沙箱”包装成这句，就是本地生成。
3. **怎么落地判定**：
   - 反编译 APK 搜字符串（`apktool`/`jadx`），命中 dex ⇒ 本地生成；
   - `logcat` 看是否伴随 `ECONNREFUSED` / DNS 失败 / TLS 错误；
   - 分别测：只启 8099 连本地 vs 直连 `*.sandbox.dormice.clawsgo.cn`，看哪一步出这句。

## 六、已知坑（文档里踩过的）

- WebView 的 `shouldInterceptRequest` 会缓冲流式响应，SSE/WebSocket 都受影响 ⇒ 才有 LocalProxy
- LocalProxy 的 WebSocket 隧道当时**没打通**（101 能收到但客户端先判失败），2026-11-07 实机验证后才完整可用
- `ticket` 一次性且秒级过期：拿 ticket 前必须先 `openHostView` 把主机唤醒，否则连上即断
