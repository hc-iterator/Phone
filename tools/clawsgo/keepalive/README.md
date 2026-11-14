# ClawsGO 保活固件（RP2350B-Plus-W）

目的：让 ClawsGO 云端主机的"画面通道"保持一条长连接，避免空闲被休眠/销毁。

## 现在实现到哪一步

**Level B**：WiFi → `POST /api/openHostView` 拿 `wss://6080-xxx...` → 用 TLS 连上该主机做 **WebSocket 握手** → 之后每 30 秒发一次 WS ping 挂着。

**还没实现 Level C**：完整 RFB（版本协商 + VNC DES 认证 + SetEncodings + 帧请求）。
如果实测发现"只挂连接"不够，才需要补这一段——那时才值得移植 DES。

## 必须改的

`config.h`：

- `WIFI_SSID` / `WIFI_PASSWORD`（必须是 2.4GHz，RM2 不支持 5GHz）
- `CLAWS_TOKEN`：从电脑 `%APPDATA%\ClawsGO` 的 leveldb 里取，形如 `xxx.yyy`
- `CLAWS_TEAM` / `CLAWS_HOST`：云端主机的 `host.id`

## 编译

```bash
export PICO_SDK_PATH=~/pico/pico-sdk
mkdir build && cd build
cmake .. -DPICO_BOARD=pico2_w
make -j4
```

产物：`claws_keepalive.uf2`，拖到 BOOTSEL 盘即可。

## 已知风险

- `altcp_tls_create_config_client(NULL, 0)` **不校验证书**——能连上就行，但不能防中间人；
- `tls_start()` 里域名走的是 `ipaddr_aton`，真机上要换成 `altcp_tls` + DNS 解析（`dns_gethostbyname`），这一处需要在板子上调；
- 内存紧张时 4KB 的响应缓冲可能不够，必要时改大。

## 验证顺序（重要）

1. 先在电脑上跑脚本验 A（只 POST）和 B（挂 WS）哪种能保活；
2. B 有效 → 这份固件就够；
3. 只有 B 无效才做 C。
