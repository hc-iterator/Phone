/*
 * pio_wrap_test —— 验证手稿 2026-10-23 的核心疑问：
 *   把 WRAP_TOP / WRAP_BOTTOM 设成"现状 > 上限"（TOP < BOTTOM）会怎样？
 *   卡死？跑飞？还是硬件静默忽略、顺序执行到 31 再回 0？
 *
 * 命令（保留后门三件）：
 *   B = 进 BOOTSEL
 *   R = 复位自己
 *   ? = 帮助
 *   1 = D1 正常配置（TOP=1,BOTTOM=0）跑已知程序，采集 PC 轨迹
 *   2 = D2 非法配置（TOP=0,BOTTOM=1）——本次核心实验
 *   3 = D3 跳过第 0 条（TOP=1,BOTTOM=1）
 *   4 = D4 循环体含 jmp x--，看 wrap 是否被"自改 PC"打断
 *
 * 判据（打印里直接给）：
 *   · ADDR 固定不动                  → 卡死
 *   · ADDR 在 0..31 递增后回 0        → 硬件忽略非法 wrap，顺序执行
 *   · ADDR 只在 0/1 之间跳            → 非法值被钳位成有效 wrap
 *
 * 安全：只碰 PIO0 SM0 与一个空闲引脚；不碰 PSRAM、不碰 DVI、不碰 RUN。
 */
#include <stdio.h>

#include "pico/stdlib.h"
#include "pico/bootrom.h"
#include "hardware/pio.h"
#include "hardware/gpio.h"
#include "hardware/watchdog.h"

#define TEST_PIN 20   /* 只用来让 set pins 有落脚点；不接任何东西 */

static PIO pio = pio0;
static const uint sm = 0;

/* 两条指令：(0) set pins,1  (1) set pins,0 —— 都是 1 周期，无分支 */
static const uint16_t PROG_TOGGLE[2] = { 0xE001, 0xE000 };
/* 四条指令：(0) set pins,1 (1) jmp x--,0 (2) set pins,0 (3) jmp x--,0 —— 循环体自带条件跳转 */
static const uint16_t PROG_JMPIN[4] = { 0xE001, 0x0040, 0xE000, 0x0040 };

/* EXECCTRL 位域（RP2040/RP2350 相同） */
#define WRAP_TOP_LSB    12u
#define WRAP_BOTTOM_LSB  7u

static void load_and_start(const uint16_t *prog, uint n, uint32_t execctrl) {
  pio_sm_set_enabled(pio, sm, false);
  for (uint i = 0; i < n; i++) pio->instr_mem[i] = prog[i];
  for (uint i = n; i < 32; i++) pio->instr_mem[i] = 0x0000; /* jmp 0，避免残留 */

  pio->sm[sm].clkdiv = (uint32_t)(1u << 16);       /* div = 1（不分频） */
  pio->sm[sm].execctrl = execctrl;
  /* 让 set pins 有引脚可写：把 TEST_PIN 设成 PIO 输出 */
  uint32_t pinctrl = (1u << 26)                     /* OUT_COUNT = 1 */
                   | ((uint32_t)TEST_PIN << 0)      /* OUT_BASE = TEST_PIN */
                   | ((uint32_t)TEST_PIN << 5);     /* SET_BASE = TEST_PIN */
  pio->sm[sm].pinctrl = pinctrl;
  pio->sm[sm].shiftctrl = 0;
  pio_sm_clear_fifos(pio, sm);
  pio_sm_set_enabled(pio, sm, true);
}

/* 忙等采样：不逐行 printf（printf 会阻塞 USB，实测主固件的 DVI 就是被它拖死的）。
   采样间隔 20 µs，150 MHz 下约 3000 条指令，足够分辨"停住"与"在跑"。 */
static void sample_pc(const char *tag, int n, int gap_us) {
  uint32_t ec = pio->sm[sm].execctrl;
  printf("[%s] EXECCTRL(回读)=0x%08x  TOP=%u BOTTOM=%u  EXEC_STALLED=%u\n", tag,
         (unsigned)ec,
         (unsigned)((ec >> WRAP_TOP_LSB) & 0x1F),
         (unsigned)((ec >> WRAP_BOTTOM_LSB) & 0x1F),
         (unsigned)((ec >> 31) & 1u));

  uint8_t hist[32] = {0};
  uint32_t seenMask = 0;
  for (int i = 0; i < n; i++) {
    uint32_t a = pio->sm[sm].addr & 0x1F;
    hist[a]++;
    seenMask |= (1u << a);
    busy_wait_us(gap_us);
  }
  /* 汇总：哪些地址出现过、各多少次 */
  printf("  采样 %d 次 @%dµs：", n, gap_us);
  for (uint32_t a = 0; a < 32; a++) {
    if (hist[a]) printf(" [%u]=%u", (unsigned)a, hist[a]);
  }
  printf("\n");
  printf("  EXEC_STALLED(采样后)=%u\n", (unsigned)((pio->sm[sm].execctrl >> 31) & 1u));

  printf("[%s] 判据：", tag);
  if (__builtin_popcount(seenMask) == 1) {
    uint32_t only = (uint32_t)__builtin_ctz(seenMask);
    printf("只出现地址 %u 且 EXEC_STALLED=%u ⇒ %s\n", (unsigned)only,
           (unsigned)((pio->sm[sm].execctrl >> 31) & 1u),
           ((pio->sm[sm].execctrl >> 31) & 1u) ? "**SM 停住（stalled）**" : "**PC 卡在该地址**");
  } else if (seenMask & (1u << 31)) {
    printf("出现过 31 ⇒ 硬件忽略非法 wrap、顺序执行到槽尾\n");
  } else {
    printf("在 %d 个地址间摆动（最大 %u）⇒ 非法值被钳位/回绕成有效窗口\n",
           __builtin_popcount(seenMask), (unsigned)(31 - __builtin_clz(seenMask)));
  }
}

static void dump_pc(const char *tag, int n, int gap_ms) {
  printf("[%s] EXECCTRL(回读)=0x%08x  TOP=%u BOTTOM=%u\n", tag,
         (unsigned)pio->sm[sm].execctrl,
         (unsigned)((pio->sm[sm].execctrl >> WRAP_TOP_LSB) & 0x1F),
         (unsigned)((pio->sm[sm].execctrl >> WRAP_BOTTOM_LSB) & 0x1F));
  uint32_t first = pio->sm[sm].addr;
  bool allSame = true;
  uint32_t maxSeen = first;
  for (int i = 0; i < n; i++) {
    uint32_t a = pio->sm[sm].addr;
    if (a != first) allSame = false;
    if (a > maxSeen) maxSeen = a;
    printf("  [%02d] ADDR=%u\n", i, (unsigned)a);
    sleep_ms(gap_ms);
  }
  printf("[%s] 判据：", tag);
  if (allSame) printf("PC 固定不动 ⇒ **卡死**（非法 wrap 让 SM 停在同一地址）\n");
  else if (maxSeen > 3) printf("PC 跑过 %u ⇒ **硬件忽略非法 wrap，顺序执行**（0..31 回绕）\n", (unsigned)maxSeen);
  else printf("PC 在小范围摆动（最大 %u）⇒ **非法值被钳位/回绕**成有效窗口\n", (unsigned)maxSeen);
}

static void cmd_help(void) {
  printf("命令：B=BOOTSEL  R=复位  ?=帮助\n");
  printf("      1=D1 正常 wrap(TOP=1,BOTTOM=0)\n");
  printf("      2=D2 非法 wrap(TOP=0,BOTTOM=1) ← 核心\n");
  printf("      3=D3 跳过槽0(TOP=1,BOTTOM=1)\n");
  printf("      4=D4 循环体含 jmp x--\n");
}

int main(void) {
  stdio_init_all();
  for (int i = 0; i < 80 && !stdio_usb_connected(); i++) sleep_ms(50);
  sleep_ms(150);

  gpio_init(TEST_PIN);
  gpio_set_function(TEST_PIN, GPIO_FUNC_PIO0);
  gpio_set_dir(TEST_PIN, GPIO_OUT);

  printf("\n=== pio_wrap_test (D 系列) ===\n");
  cmd_help();

  for (;;) {
    int c = getchar_timeout_us(0);
    if (c == PICO_ERROR_TIMEOUT) { sleep_ms(20); continue; }
    switch (c) {
      case 'B': case 'b':
        printf("BOOTSEL\n"); stdio_flush(); sleep_ms(50); reset_usb_boot(0, 0); break;
      case 'R': case 'r':
        printf("reset\n"); stdio_flush(); sleep_ms(50); watchdog_reboot(0, 0, 0); break;
      case '?':
        cmd_help(); break;
      case '1':
        printf("\n--- D1 正常配置 ---\n");
        load_and_start(PROG_TOGGLE, 2, (1u << WRAP_TOP_LSB) | (0u << WRAP_BOTTOM_LSB));
        sample_pc("D1", 500, 20);
        break;
      case '2':
        printf("\n--- D2 非法配置 TOP=0 < BOTTOM=1 ---\n");
        load_and_start(PROG_TOGGLE, 2, (0u << WRAP_TOP_LSB) | (1u << WRAP_BOTTOM_LSB));
        sample_pc("D2", 500, 20);
        break;
      case '3':
        printf("\n--- D3 跳过槽 0（TOP=1,BOTTOM=1）---\n");
        load_and_start(PROG_TOGGLE, 2, (1u << WRAP_TOP_LSB) | (1u << WRAP_BOTTOM_LSB));
        sample_pc("D3", 500, 20);
        break;
      case '4':
        printf("\n--- D4 循环体含 jmp x--（自改 PC）---\n");
        load_and_start(PROG_JMPIN, 4, (3u << WRAP_TOP_LSB) | (0u << WRAP_BOTTOM_LSB));
        sample_pc("D4", 500, 20);
        break;
      default:
        break;
    }
  }
}


