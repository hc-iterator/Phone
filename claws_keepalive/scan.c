// scan.c —— 只扫描并打印周围 WiFi（用回调式 API，SDK 2.3 适用）
#include <stdio.h>
#include <string.h>

#include "pico/stdlib.h"
#include "pico/cyw43_arch.h"

static int g_count = 0;

static int scan_cb(void *env, const cyw43_ev_scan_result_t *res) {
  if (res) {
    printf("SSID %-32s rssi=%d ch=%d auth=%d\n",
           res->ssid, res->rssi, res->channel, res->auth_mode);
    g_count++;
  }
  return 0;
}

int main(void) {
  stdio_init_all();
  sleep_ms(2000);
  printf("\n=== WIFI SCAN ===\n");

  if (cyw43_arch_init()) {
    printf("cyw43 init failed\n");
    return 1;
  }
  cyw43_arch_enable_sta_mode();

  cyw43_wifi_scan_options_t opts;
  memset(&opts, 0, sizeof opts);
  int err = cyw43_wifi_scan(&cyw43_state, &opts, NULL, scan_cb);
  printf("scan start err=%d\n", err);

  for (int i = 0; i < 40; i++) {
    sleep_ms(500);
    if (!cyw43_wifi_scan_active(&cyw43_state)) break;
  }
  printf("=== END (%d) ===\n", g_count);

  for (;;) tight_loop_contents();
}
