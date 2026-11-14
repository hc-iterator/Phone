/*
 * ClawsGO 保活固件（RP2350B Plus W / RM2=CYW43439）
 *
 * 目的：让云端那台主机的"画面通道"保持一条长连接，防止空闲被休眠/销毁。
 *
 * 流程：
 *   1. 连 WiFi
 *   2. HTTPS POST /api/openHostView  ->  拿到 wss://6080-xxx.sandbox.../ 和 password
 *   3. 用 TLS 连上该 wss 主机，做 WebSocket 握手（Level B：只挂连接，不跑 RFB）
 *   4. 之后定期 WS ping 保活；连接断开就重新执行 2~3
 *
 * Level C（完整 RFB，含 DES 认证）没有实现，接口留在 rfb_* 里。
 */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

#include "pico/stdlib.h"
#include "pico/cyw43_arch.h"
#include "lwip/altcp.h"
#include "lwip/altcp_tls.h"
#include "mbedtls/ssl.h"
#include "mbedtls/debug.h"

static void tls_dbg(void *ctx, int level, const char *file, int line, const char *str) {
  printf("[tlsdbg] %s", str);
}
#include "lwip/dns.h"
#include "pico/bootrom.h"
#include "hardware/watchdog.h"

#include "config.h"

#define API_HOST "api.clawsgo.cn"
#define API_PATH "/api/openHostView"

static char g_wss_authority[128];   // 例如 6080-xxxx.sandbox.dormice.clawsgo.cn
static char g_wss_password[64];

/* ---------- 串口后门 ----------
 *   B = 自己进 BOOTSEL
 *   R = 自己复位
 *   X = 拉低 GPIO42，把对面那块 RP2040 复位（RUN 互联）
 *   S = 开始跑保活逻辑
 * 接线：本板 GPIO42 -> RP2040 的 RUN；RP2040 GPIO26 -> 本板 RUN
 */
#define OTHER_RUN_PIN 42

static bool g_use_tls = true;   /* false = 纯 TCP 探测 */
static int g_fail_count = 0;
static bool g_mode_ws = false;  /* false = A 方案（定时打接口）；true = 挂 WS 长连接 */
static const char *g_host = API_HOST;   /* 探测目标主机（E 键可换成 example.com） */

static void other_reset_pulse(void) {
  printf("[backdoor] 复位对板（GPIO%d）\n", OTHER_RUN_PIN);
  gpio_set_dir(OTHER_RUN_PIN, GPIO_OUT);
  gpio_put(OTHER_RUN_PIN, 0);
  sleep_ms(150);
  gpio_put(OTHER_RUN_PIN, 1);
  printf("[backdoor] 对板已释放\n");
}

/* 返回 'S' 表示请求启动 */
static int handle_cmd(int c) {
  if (c == 'B' || c == 'b') {
    printf("[backdoor] BOOTSEL\n"); stdio_flush(); sleep_ms(50); reset_usb_boot(0, 0);
  } else if (c == 'R' || c == 'r') {
    printf("[backdoor] reset\n"); stdio_flush(); sleep_ms(50); watchdog_reboot(0, 0, 0);
  } else if (c == 'X' || c == 'x') {
    other_reset_pulse();
  } else if (c == 'E' || c == 'e') {
    g_host = "example.com";
    printf("[probe] 目标改成 example.com\n");
  } else if (c == 'V' || c == 'v') {
    g_host = "6080-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn";
    g_mode_ws = true;
    printf("[probe] 目标 6080 主机 + TLS + WS\n");  } else if (c == 'W' || c == 'w') {
    g_host = "6080-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn";
    g_use_tls = false;
    printf("[probe] 目标 6080 主机 + 纯 TCP\n");  } else if (c == 'T' || c == 't') {
    g_use_tls = false;
    printf("[probe] 改用纯 TCP\n");
  } else if (c == 'S' || c == 's') {
    return 'S';
  } else if (c == '?') {
    printf("命令: S=运行  B=BOOTSEL  R=复位自己  X=复位对板\n");
  }
  return 0;
}

static void poll_backdoor(void) {
  int c = getchar_timeout_us(0);
  if (c == PICO_ERROR_TIMEOUT) return;
  (void)handle_cmd(c);   /* 运行中只处理后门，忽略 S */
}

/* ---------- 小工具 ---------- */

static bool json_string(const char *json, const char *key, char *out, size_t cap) {
  char pat[48];
  snprintf(pat, sizeof pat, "\"%s\":\"", key);
  const char *p = strstr(json, pat);
  if (!p) return false;
  p += strlen(pat);
  size_t i = 0;
  while (*p && *p != '"' && i + 1 < cap) out[i++] = *p++;
  out[i] = 0;
  return i > 0;
}

static void ws_mask(uint8_t *payload, size_t len, const uint8_t key[4]) {
  for (size_t i = 0; i < len; i++) payload[i] ^= key[i & 3];
}

/* 发一个 WebSocket 帧（客户端必须带掩码） */
static bool ws_send_frame(struct altcp_pcb *pcb, uint8_t opcode, const uint8_t *data, size_t len) {
  uint8_t hdr[14];
  size_t n = 0;
  hdr[n++] = 0x80 | opcode;

  uint8_t mask[4];
  for (int i = 0; i < 4; i++) mask[i] = (uint8_t)(rand() & 0xff);

  if (len < 126) {
    hdr[n++] = 0x80 | (uint8_t)len;
  } else if (len < 65536) {
    hdr[n++] = 0x80 | 126;
    hdr[n++] = (uint8_t)(len >> 8);
    hdr[n++] = (uint8_t)(len & 0xff);
  } else {
    return false;
  }
  memcpy(hdr + n, mask, 4);
  n += 4;

  uint8_t *buf = malloc(len ? len : 1);
  if (!buf) return false;
  if (len) {
    memcpy(buf, data, len);
    ws_mask(buf, len, mask);
  }

  err_t e1 = altcp_write(pcb, hdr, n, TCP_WRITE_FLAG_COPY);
  err_t e2 = len ? altcp_write(pcb, buf, len, TCP_WRITE_FLAG_COPY) : ERR_OK;
  altcp_output(pcb);
  free(buf);
  return e1 == ERR_OK && e2 == ERR_OK;
}

/* ---------- 状态机 ---------- */

typedef enum {
  ST_WIFI = 0,
  ST_POST_HOSTVIEW,
  ST_WS_CONNECT,
  ST_WS_IDLE,
  ST_BACKOFF,
} state_t;

static state_t g_state = ST_WIFI;
static struct altcp_pcb *g_pcb = NULL;
static struct altcp_tls_config *g_tls = NULL;
static uint32_t g_deadline = 0;
static bool g_ws_ready = false;

/* 一次性的 HTTPS 请求：POST openHostView，把响应塞进 g_resp */
static char g_resp[4096];
static size_t g_resp_len = 0;

static err_t on_recv(void *arg, struct altcp_pcb *pcb, struct pbuf *p, err_t err) {
  if (!p) {
    /* 对端已关闭：此时 pcb 已失效，不能再次 altcp_close */
    if (g_pcb == pcb) { g_pcb = NULL; g_ws_ready = false; }
    if (g_state == ST_WS_IDLE) { g_state = ST_BACKOFF; g_deadline = to_ms_since_boot(get_absolute_time()) + 3000; }
    return ERR_OK;
  }
  if (err != ERR_OK) { pbuf_free(p); return err; }

  for (struct pbuf *q = p; q; q = q->next) {
    size_t room = sizeof(g_resp) - 1 - g_resp_len;
    size_t take = q->len < room ? q->len : room;
    memcpy(g_resp + g_resp_len, q->payload, take);
    g_resp_len += take;
  }
  g_resp[g_resp_len] = 0;
  printf("[recv] %d bytes\n", p->tot_len);

  /* HTTP 响应头结束、或 WebSocket 101 到达 */
  if (g_state == ST_POST_HOSTVIEW && strstr(g_resp, "\r\n\r\n")) {
    g_state = ST_BACKOFF;   /* 由主循环解析并推进 */
    /* 先把这一包还回去并释放，再关闭连接，最后立刻返回，
       绝不能对已关闭的 pcb 再调用 altcp_recved / altcp_close */
    altcp_recved(pcb, p->tot_len);
    pbuf_free(p);
    altcp_close(pcb);
    if (g_pcb == pcb) g_pcb = NULL;
    printf("[tls] 已关闭第一条连接，释放内存\n");
    return ERR_OK;
  } else if (g_state == ST_WS_CONNECT && strstr(g_resp, "101")) {
    g_ws_ready = true;
    g_state = ST_WS_IDLE;
  }

  altcp_recved(pcb, p->tot_len);
  pbuf_free(p);
  return ERR_OK;
}

static err_t on_connected(void *arg, struct altcp_pcb *pcb, err_t err) {
  printf("[tcp] connected err=%d state=%d\n", err, (int)g_state);
  if (err != ERR_OK) { g_state = ST_BACKOFF; g_deadline = to_ms_since_boot(get_absolute_time()) + 3000; return err; }

  char req[512];
  if (g_state == ST_POST_HOSTVIEW) {
    char body[128];
    int blen = snprintf(body, sizeof body, "{\"data\":{\"hostId\":\"%s\"}}", CLAWS_HOST);
    int n = snprintf(req, sizeof req,
      "POST %s HTTP/1.1\r\nHost: %s\r\nAuthorization: Bearer %s\r\nx-team-id: %s\r\n"
      "Content-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
      API_PATH, API_HOST, CLAWS_TOKEN, CLAWS_TEAM, blen, body);
    altcp_write(pcb, req, n, TCP_WRITE_FLAG_COPY);
    altcp_output(pcb);
  } else if (g_state == ST_WS_CONNECT) {
    /* WebSocket 握手（固定 key，够用） */
    int n = snprintf(req, sizeof req,
      "GET / HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      g_wss_authority);
    altcp_write(pcb, req, n, TCP_WRITE_FLAG_COPY);
    altcp_output(pcb);
  }
  return ERR_OK;
}

static void on_err(void *arg, err_t err) {
  printf("[tcp] error %d\n", err);
  g_pcb = NULL; g_ws_ready = false;
  g_state = ST_BACKOFF;
  g_deadline = to_ms_since_boot(get_absolute_time()) + 3000;
}

/* DNS 回调：解析完成后再发起 TCP/TLS 连接 */
static void on_dns(const char *name, const ip_addr_t *ip, void *arg) {
  printf("[dns] %s -> %s\n", name, ip ? ipaddr_ntoa(ip) : "NULL");
  struct altcp_pcb *pcb = (struct altcp_pcb *)arg;
  if (!ip) {
    printf("[dns] %s 解析失败\n", name);
    altcp_abort(pcb);
    g_pcb = NULL;
    g_state = ST_BACKOFF;
    g_deadline = to_ms_since_boot(get_absolute_time()) + 5000;
    return;
  }
  cyw43_arch_lwip_begin();
  if (g_use_tls) {
    mbedtls_ssl_context *ssl = (mbedtls_ssl_context *)altcp_tls_context(pcb);
    if (ssl) {
      mbedtls_ssl_set_hostname(ssl, name);
      mbedtls_ssl_conf_dbg((mbedtls_ssl_config *)ssl->conf, tls_dbg, NULL);
      mbedtls_debug_set_threshold(0);   /* 平时不打日志 */
      printf("[tls] SNI=%s\n", name);
    } else {
      printf("[tls] 拿不到 ssl ctx\n");
    }
  }
  err_t ce = altcp_connect(pcb, ip, 443, on_connected);
  printf("[connect] ret=%d\n", ce);
  cyw43_arch_lwip_end();
}

static void tls_start(const char *host, uint16_t port, state_t st) {
  (void)port;
  g_resp_len = 0; g_resp[0] = 0;
  g_state = st;

  printf("[tls] start %s\n", host);
  struct altcp_pcb *pcb;
  if (g_use_tls) {
    static altcp_allocator_t tls_alloc;
    tls_alloc.alloc = altcp_tls_alloc;
    tls_alloc.arg = g_tls;
    pcb = altcp_new(&tls_alloc);
  } else {
    pcb = altcp_new(NULL);
  }
  if (!pcb) { g_state = ST_BACKOFF; return; }
  g_pcb = pcb;
  altcp_arg(pcb, NULL);
  altcp_recv(pcb, on_recv);
  altcp_err(pcb, on_err);

  ip_addr_t addr;
  cyw43_arch_lwip_begin();
  err_t e = dns_gethostbyname(host, &addr, on_dns, pcb);
  if (e == ERR_OK) {
    altcp_connect(pcb, &addr, 443, on_connected);   // 已是 IP
  }
  cyw43_arch_lwip_end();
  if (e != ERR_OK && e != ERR_INPROGRESS) {
    printf("[dns] %s 查询失败 (%d)\n", host, e);
    altcp_abort(pcb);
    g_pcb = NULL;
    g_state = ST_BACKOFF;
  }
}

/* ---------- 主流程 ---------- */

static bool wifi_up(void) {
  if (cyw43_arch_wifi_connect_timeout_ms(WIFI_SSID, WIFI_PASSWORD, CYW43_AUTH_WPA2_AES_PSK, 20000) == 0) {
    printf("[wifi] connected, ip=%s\n", ip4addr_ntoa(netif_ip4_addr(netif_default)));
    return true;
  }
  printf("[wifi] connect failed\n");
  return false;
}

int main(void) {
  stdio_init_all();
  for (int i = 0; i < 60 && !stdio_usb_connected(); i++) sleep_ms(100);
  sleep_ms(300);
  printf("\n=== ClawsGO keepalive (Level B) ===\n");

  /* 对面那块的 RUN 先放开（高电平），避免一上电就把对方按住 */
  gpio_init(OTHER_RUN_PIN);
  gpio_set_dir(OTHER_RUN_PIN, GPIO_OUT);
  gpio_put(OTHER_RUN_PIN, 1);

  printf("命令: S=运行  B=BOOTSEL  R=复位自己  X=复位对板(拉低 GPIO%d)  ?=帮助\n", OTHER_RUN_PIN);
  printf("等待命令（10 秒内无命令则自动开始）...\n");
  {
    uint32_t t0 = to_ms_since_boot(get_absolute_time());
    bool started = false;
    while (!started) {
      int c = getchar_timeout_us(0);
      if (c != PICO_ERROR_TIMEOUT && handle_cmd(c) == 'S') started = true;
      else if (to_ms_since_boot(get_absolute_time()) - t0 > 10000) started = true;
      if (!started) sleep_ms(20);
    }
    printf("[run] 开始保活\n");
  }

  if (cyw43_arch_init()) { printf("[wifi] cyw43 init failed\n"); return 1; }
  cyw43_arch_enable_sta_mode();

  g_tls = altcp_tls_create_config_client(NULL, 0);   // 不校验证书（简化；可后续换成内置 CA）
  if (!g_tls) { printf("[tls] config failed\n"); return 1; }

  g_state = ST_WIFI;

  for (;;) {
    uint32_t now = to_ms_since_boot(get_absolute_time());
    if (g_fail_count >= 8) {
      printf("[wifi] 连续失败 %d 次，重连\\n", g_fail_count);
      g_fail_count = 0;
      cyw43_arch_wifi_connect_timeout_ms(WIFI_SSID, WIFI_PASSWORD, CYW43_AUTH_WPA2_AES_PSK, 20000);
    }

    switch (g_state) {
      case ST_WIFI:
        if (wifi_up()) { g_state = ST_POST_HOSTVIEW; }
        else { sleep_ms(5000); }
        break;

      case ST_POST_HOSTVIEW:
        tls_start(g_host, 443, ST_POST_HOSTVIEW);
        g_deadline = now + 15000;
        while (g_state == ST_POST_HOSTVIEW && to_ms_since_boot(get_absolute_time()) < g_deadline) {
          cyw43_arch_poll(); poll_backdoor(); sleep_ms(10);
        }
        if (g_resp_len > 0 && strstr(g_resp, "\"url\"")) {
          char url[256] = {0};
          if (json_string(g_resp, "url", url, sizeof url) &&
              json_string(g_resp, "password", g_wss_password, sizeof g_wss_password)) {
            /* wss://HOST/  -> 取 HOST */
            char *h = strstr(url, "://");
            h = h ? h + 3 : url;
            size_t i = 0;
            while (h[i] && h[i] != '/' && i + 1 < sizeof g_wss_authority) { g_wss_authority[i] = h[i]; i++; }
            g_wss_authority[i] = 0;
            printf("[openHostView] %s\n", g_wss_authority);
            g_fail_count = 0;
            if (g_mode_ws) {
              g_state = ST_WS_CONNECT;
            } else {
              /* A 方案：只定时打这一次接口，不挂长连接 */
              g_state = ST_BACKOFF;
              g_deadline = to_ms_since_boot(get_absolute_time()) + KEEPALIVE_INTERVAL_MS;
            }
          } else {
            printf("[openHostView] 解析失败\n");
            g_fail_count++;
            g_state = ST_BACKOFF;
          }
        } else {
          printf("[openHostView] 无响应\n");
          g_fail_count++;
          g_state = ST_BACKOFF;
        }
        break;

      case ST_WS_CONNECT:
        tls_start(g_wss_authority, 443, ST_WS_CONNECT);
        g_deadline = now + 15000;
        while (g_state == ST_WS_CONNECT && to_ms_since_boot(get_absolute_time()) < g_deadline) {
          cyw43_arch_poll(); poll_backdoor(); sleep_ms(10);
        }
        if (!g_ws_ready) { printf("[ws] 握手失败\n"); g_state = ST_BACKOFF; }
        else printf("[ws] 已连接（Level B 挂起）\n");
        break;

      case ST_WS_IDLE: {
        static uint32_t last_ping = 0;
        if (!g_pcb) { g_state = ST_BACKOFF; break; }
        if (now - last_ping > WS_PING_INTERVAL_MS) {
          last_ping = now;
          ws_send_frame(g_pcb, 0x9, NULL, 0);   // ping
        }
        cyw43_arch_poll(); poll_backdoor();
        sleep_ms(20);
        break;
      }

      case ST_BACKOFF:
        cyw43_arch_poll(); poll_backdoor();
        if (now >= g_deadline) { g_state = ST_POST_HOSTVIEW; }
        sleep_ms(20);
        break;
    }
  }
}
























