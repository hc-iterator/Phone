// config.h —— 需要你改的就这几行
#pragma once

// WiFi（2.4GHz；RM2/CYW43439 不支持 5GHz）
#define WIFI_SSID "GOWE-2.4G"
#define WIFI_PASSWORD "sunhaochen0709"

// ClawsGO 凭据（从电脑 %APPDATA%\ClawsGO 的 leveldb 里取，形如 xxx.yyy）
#define CLAWS_TOKEN "2dNssrkxBkaXHgqxNgSDIHvXcxzSMyYo.akA4eQ72dTqNjM2kC/parjvm3P6F/rS64jgilcXJop0="

// teamId / hostId（云端那台主机的 host.id）
#define CLAWS_TEAM "c51cdcb3-082d-48d8-b1fa-e7b674191cdc"
#define CLAWS_HOST "c51cdcb3-082d-48d8-b1fa-e7b674191cdc"

// 保活节奏
#define KEEPALIVE_INTERVAL_MS 30000   // 多久重新确认一次活性
#define WS_PING_INTERVAL_MS 30000     // 长连接心跳



