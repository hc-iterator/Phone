/* Picocmd —— sys 模块（**第一个注册**，且不依赖任何外设）
 *
 * 为什么它排第一（设计文档第五节）：这一组是老后门的等价物，
 *   B / R / ? 是"板子还能被救回来"的唯一保证，任何别的模块出错都不许牵连它。
 *
 * 本文件里的命令：
 *   sys info     (S)  主频 / 内存 / 运行时长 / 已注册命令数
 *   sys bootsel  (B)  进 BOOTSEL（U 盘模式）
 *   sys reset    (R)  软复位
 *   sys xreset   (X)  给对板一个复位脉冲（只有 RP2040 版注册）
 *
 * 注：help（?）已搬到 core/cmd_help.c —— 它不碰硬件，放 core 里才能上主机测试。
 */
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>

#include "pico/stdlib.h"
#include "pico/bootrom.h"
#include "hardware/clocks.h"
#include "hardware/regs/addressmap.h"   /* SRAM_BASE */
#include "hardware/watchdog.h"

#include "cmd_registry.h"
#include "board.h"

/* 链接脚本给的边界（SDK 自己的 newlib_interface.c 也用这两个符号）：
 *   __bss_end__   = 静态数据结束处 ≈ 已用 RAM 的上界
 *   __StackLimit  = RAM 末端（栈/堆可用区的上限）
 */
extern char __bss_end__;
extern char __StackLimit;

static void out_fmt(cmd_out_fn out, const char *fmt, ...) __attribute__((format(printf, 2, 3)));

static void out_fmt(cmd_out_fn out, const char *fmt, ...) {
    char buf[96];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    if (out != NULL) out(buf);
}

/* ── sys info ──────────────────────────────────────────────────────── */
static int cmd_sys_info(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;

    if (out == NULL) return CMD_OK;

    out(board_desc());

    uint32_t khz = (uint32_t)(clock_get_hz(clk_sys) / 1000u);
    out_fmt(out, "主频   %lu kHz", (unsigned long)khz);

    uint32_t used = (uint32_t)((uintptr_t)&__bss_end__ - (uintptr_t)SRAM_BASE);
    uint32_t rest = (uint32_t)((uintptr_t)&__StackLimit - (uintptr_t)&__bss_end__);
    out_fmt(out, "内存   静态已用 %lu B / 余 %lu B（堆+栈共用）",
            (unsigned long)used, (unsigned long)rest);

    uint64_t us = time_us_64();
    out_fmt(out, "运行   %lu.%03lu s",
            (unsigned long)(us / 1000000ULL),
            (unsigned long)((us / 1000ULL) % 1000ULL));

    out_fmt(out, "命令   已注册 %d / %d", cmd_count(), CMD_MAX_COUNT);
    return CMD_OK;
}

/* ── sys bootsel（B） ──────────────────────────────────────────────── */
static int cmd_sys_bootsel(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    if (out != NULL) out("进 BOOTSEL：稍后以 U 盘模式重启，可重新烧写");
    fflush(stdout);
    sleep_ms(50);
    reset_usb_boot(0, 0);       /* 不返回 */
    return CMD_OK;
}

/* ── sys reset（R） ────────────────────────────────────────────────── */
static int cmd_sys_reset(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    if (out != NULL) out("复位：重新启动（不进 BOOTSEL）");
    fflush(stdout);
    sleep_ms(50);
    watchdog_reboot(0, 0, 0);   /* 不返回 */
    return CMD_OK;
}

/* ── sys xreset（X，只有 RP2040 版注册） ───────────────────────────── */
static int cmd_sys_xreset(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    if (out != NULL) out("复位对板：拉低对板 RUN 线再释放");
    fflush(stdout);
    board_xreset();
    if (out != NULL) out("对板已释放");
    return CMD_OK;
}

/* ── 注册表内容 ────────────────────────────────────────────────────── */
static const cmd_entry s_sys_cmds[] = {
    { "sys info",    "S", "主频 / 内存 / 运行时长 / 已注册命令数", cmd_sys_info    },
    { "sys bootsel", "B", "进 BOOTSEL（U 盘模式，用于重新烧写）",  cmd_sys_bootsel },
    { "sys reset",   "R", "软复位，不碰 BOOTSEL",                  cmd_sys_reset   },
    /* help（?）不在这里注册：它只依赖注册表、不碰硬件，
     * 已搬到 core/cmd_help.c，好在 PC 上做主机测试（main 里调 mod_help_init）。 */
};

/* RP2040 版专有的对板复位（设计文档：2040 版有 X，2350 版没有） */
static const cmd_entry s_xreset_cmd =
    { "sys xreset", "X", "给对板一个复位脉冲（拉低对板 RUN 线）", cmd_sys_xreset };

int mod_sys_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_sys_cmds) / sizeof(s_sys_cmds[0]); i++) {
        if (cmd_register(&s_sys_cmds[i])) n++;
    }
    if (board_has_xreset()) {
        if (cmd_register(&s_xreset_cmd)) n++;
    }
    return n;
}
