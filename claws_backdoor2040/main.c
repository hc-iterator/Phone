/*
 * claws_backdoor2040 —— RP2040 侧：串口后门 + 复位对板
 *
 *   B = 自己进 BOOTSEL
 *   R = 自己复位
 *   X = 拉低 GPIO26，把对面那块 RP2350 复位（RUN 互联）
 *   S = 打印一次"活着"并继续等命令（这块不跑业务）
 *
 * 接线：RP2040 GPIO26 -> RP2350 的 RUN；RP2350 GPIO42 -> RP2040 的 RUN
 * 两块互相拉低对方的 RUN，任何一块活着都能把对方救回来。
 */
#include <stdio.h>
#include <string.h>

#include "pico/stdlib.h"
#include "pico/bootrom.h"
#include "hardware/watchdog.h"
#include "hardware/gpio.h"

#define OTHER_RUN_PIN 26

static void other_reset_pulse(void) {
  printf("[backdoor] 复位对板（GPIO%d）\n", OTHER_RUN_PIN);
  gpio_put(OTHER_RUN_PIN, 0);
  sleep_ms(150);
  gpio_put(OTHER_RUN_PIN, 1);
  printf("[backdoor] 对板已释放\n");
}

int main(void) {
  stdio_init_all();
  for (int i = 0; i < 60 && !stdio_usb_connected(); i++) sleep_ms(100);
  sleep_ms(200);

  gpio_init(OTHER_RUN_PIN);
  gpio_set_dir(OTHER_RUN_PIN, GPIO_OUT);
  gpio_put(OTHER_RUN_PIN, 1);

  printf("\n=== RP2040 backdoor ===\n");
  printf("命令: B=BOOTSEL  R=复位自己  X=复位对板(GPIO%d)  S=活着  ?=帮助\n", OTHER_RUN_PIN);

  for (;;) {
    int c = getchar_timeout_us(0);
    if (c == PICO_ERROR_TIMEOUT) { sleep_ms(20); continue; }
    switch (c) {
      case 'B': case 'b':
        printf("[backdoor] BOOTSEL\n"); stdio_flush(); sleep_ms(50); reset_usb_boot(0, 0);
        break;
      case 'R': case 'r':
        printf("[backdoor] reset\n"); stdio_flush(); sleep_ms(50); watchdog_reboot(0, 0, 0);
        break;
      case 'X': case 'x':
        other_reset_pulse();
        break;
      case 'S': case 's':
        printf("[alive] RP2040 在位\n");
        break;
      case '?':
        printf("命令: B=BOOTSEL  R=复位自己  X=复位对板  S=活着\n");
        break;
      default:
        break;
    }
  }
}
