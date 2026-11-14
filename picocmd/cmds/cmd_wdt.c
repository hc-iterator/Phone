/* Picocmd —— sys watchdog 模块（RP2350 看门狗，寄存器级执行 + 纯逻辑决策）
 *
 * 固件约束（用户 2026-11-12 定，见设计文档"固件约束"一节）里与看门狗有关的两条：
 *   ② 默认 8 秒，主循环每轮喂；长任务显式喂；
 *   ③ `sys watchdog off` 必须**二次确认**（60 秒内再确认一次）才真关。
 * 决策（待确认状态机、是否空闲）在 core/fw_guard.c，是纯逻辑、主机可测；
 * 本文件只负责"真去写 watchdog_hw 寄存器"。
 *
 * 为什么直接写寄存器、不用 watchdog_enable()：
 *   1) 要能随时回读"还剩多少毫秒"，寄存器里的 CTRL.TIME 就是答案；
 *   2) 喂狗时机要自己掌握（主循环每轮），不希望 SDK 或别的库偷偷喂；
 *   3) watchdog_reboot 会用 scratch[4..7]，本文件**一个 scratch 都不碰**
 *      （项目实测数据.md 里记过：SDK 占 scratch[4..7]，自己只能用 [0..3]）。
 *
 * 时钟事实（照 SDK 源码核对过，别凭印象改）：
 *   · LOAD / CTRL.TIME 都是 24 位；
 *   · RP2350 的看门狗计数是 2 MHz（SDK 里 WATCHDOG_XFACTOR=2），RP2040 是 1 MHz；
 *   · 所以最长超时 = 0xFFFFFF / (tick/ms) ⇒ RP2350 约 8388 ms、RP2040 约 16777 ms。
 *     默认值 8 秒正好贴着 RP2350 的上限（16,000,000 tick < 16,777,215）。
 *
 * ⚠ 真机上开了看门狗而主循环卡住超过 8 秒，板子会复位（不是变砖：复位后看门狗默认是关的，
 *   本固件会重新起一个 8 秒的）。"开了忘喂"的压力测试留到有板子那天。
 */
#include <stdint.h>
#include <stdio.h>

#include "pico/stdlib.h"
#include "hardware/structs/watchdog.h"

#include "cmd_registry.h"
#include "cmd_wdt.h"
#include "fw_guard.h"

#if defined(PICO_RP2350) && PICO_RP2350
#define WDT_TICKS_PER_MS 2000u
#else
#define WDT_TICKS_PER_MS 1000u
#endif

/* 24 位 LOAD 能表示的最长毫秒数：RP2350 = 8388 ms，RP2040 = 16777 ms */
#define WDT_MAX_MS  (0xFFFFFFu / WDT_TICKS_PER_MS)
#define WDT_MAX_SEC ((int32_t)(WDT_MAX_MS / 1000u))

/* CTRL 里只置这三个位：
 *   ENABLE       —— 开
 *   PAUSE_DBG0   —— 调试器停住 CPU0 时暂停计数（不然一断点就复位）
 *   PAUSE_JTAG   —— JTAG 停住时暂停计数
 * （CPU1 的 DBG1 位在部分芯片头文件里名字不同，本工程单核，不用它。） */
#define WDT_CTRL_ON_BITS (WATCHDOG_CTRL_ENABLE_BITS | \
                          WATCHDOG_CTRL_PAUSE_DBG0_BITS | \
                          WATCHDOG_CTRL_PAUSE_JTAG_BITS)

static uint32_t s_load_ticks;    /* 上次装载的 tick 数，喂狗时原样写回 */
static uint32_t s_timeout_ms;    /* 当前超时（毫秒），给查询用 */

/* 当前秒数（只用于"二次确认 60 秒窗口"，不需要毫秒精度） */
static uint32_t now_s(void) {
    return (uint32_t)(time_us_64() / 1000000ULL);
}

/* 开：先清 ENABLE → 写 LOAD（写这个寄存器本身也完成一次喂狗）→ 再开 */
static void wdt_hw_start(uint32_t ms) {
    uint64_t ticks = (uint64_t)ms * WDT_TICKS_PER_MS;
    if (ticks > 0xFFFFFFULL) ticks = 0xFFFFFFULL;
    if (ticks == 0) ticks = WDT_TICKS_PER_MS;   /* 至少 1 ms，别写出 0 */

    watchdog_hw->ctrl = 0;
    s_load_ticks = (uint32_t)ticks;
    s_timeout_ms = ms;
    watchdog_hw->load = s_load_ticks;
    watchdog_hw->ctrl = WDT_CTRL_ON_BITS;
}

static void wdt_hw_stop(void) {
    watchdog_hw->ctrl = 0;
    s_load_ticks = 0;
    s_timeout_ms = 0;
}

static bool wdt_hw_enabled(void) {
    return (watchdog_hw->ctrl & WATCHDOG_CTRL_ENABLE_BITS) != 0;
}

static uint32_t wdt_hw_remaining_ms(void) {
    return (watchdog_hw->ctrl & WATCHDOG_CTRL_TIME_BITS) / WDT_TICKS_PER_MS;
}

/* 喂狗：重写 LOAD 就会把计数器装回去（与 SDK 的 watchdog_update 同一动作） */
static void wdt_hw_feed(void) {
    if (s_load_ticks != 0) {
        watchdog_hw->load = s_load_ticks;
    }
}

/* ── 框架接口：上电起、主循环喂 ─────────────────────────────────────── */
void mod_wdt_boot(void) {
    wdt_hw_start((uint32_t)FW_WDT_DEFAULT_SEC * 1000u);
}

void mod_wdt_feed(void) {
    wdt_hw_feed();
}

/* ── sys watchdog（不带参数 = 查询）─────────────────────────────────── */
static int cmd_wdt_query(int argc, char *argv[], cmd_out_fn out) {
    if (argc == 1) {
        /* 带了秒数：设置并开 */
        int32_t sec = 0;
        if (cmd_parse_i32(argv[0], &sec) != CMD_OK || sec < 1 || sec > WDT_MAX_SEC) {
            return CMD_ERR_USAGE;
        }
        wdt_hw_start((uint32_t)sec * 1000u);
        cmd_out_printf(out, "看门狗已开：%ld 秒（上限 %ld 秒，24 位 LOAD 决定的）",
                       (long)sec, (long)WDT_MAX_SEC);
        cmd_out_printf(out, "剩余 %lu ms", (unsigned long)wdt_hw_remaining_ms());
        return CMD_OK;
    }

    const bool on = wdt_hw_enabled();
    const int left = fw_wdt_off_pending_left(now_s());
    cmd_out_printf(out, "看门狗 %s，超时 %lu ms，剩余 %lu ms",
                   on ? "开着" : "已关",
                   (unsigned long)s_timeout_ms,
                   (unsigned long)(on ? wdt_hw_remaining_ms() : 0u));
    if (left >= 0) {
        cmd_out_printf(out, "有未完成的关闭意图：%d 秒内发 \"sys watchdog off confirm\" 才真关", left);
    }
    return CMD_OK;
}

/* ── sys watchdog on ───────────────────────────────────────────────── */
static int cmd_wdt_on(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    wdt_hw_start((uint32_t)FW_WDT_DEFAULT_SEC * 1000u);
    cmd_out_printf(out, "看门狗已开：默认 %d 秒（主循环每轮自动喂）", FW_WDT_DEFAULT_SEC);
    cmd_out_printf(out, "剩余 %lu ms", (unsigned long)wdt_hw_remaining_ms());
    return CMD_OK;
}

/* ── sys watchdog off（第一次：只登记意图，不关）────────────────────── */
static int cmd_wdt_off(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    if (!wdt_hw_enabled()) {
        if (out != NULL) out("看门狗本来就是关的");
        return CMD_OK;
    }
    fw_wdt_off_request(now_s());
    cmd_out_printf(out, "关看门狗要二次确认：%d 秒内再发一次 \"sys watchdog off confirm\" 才真关",
                   FW_WDT_OFF_WINDOW_S);
    cmd_out_printf(out, "（%d 秒内没确认，这个意图自动作废，看门狗照常开着）", FW_WDT_OFF_WINDOW_S);
    return CMD_OK;
}

/* ── sys watchdog off confirm（第二次：才真关）─────────────────────── */
static int cmd_wdt_off_confirm(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    if (!wdt_hw_enabled()) {
        if (out != NULL) out("看门狗本来就是关的");
        return CMD_OK;
    }
    if (!fw_wdt_off_confirm(now_s())) {
        if (out != NULL) {
            out("没有待确认的关闭意图（或已超过 60 秒作废）：先发 sys watchdog off");
        }
        return CMD_ERR_STATE;
    }
    wdt_hw_stop();
    if (out != NULL) out("看门狗已关（ENABLE=0）；重新打开：sys watchdog on");
    return CMD_OK;
}

/* ── sys wdt feed ──────────────────────────────────────────────────── */
static int cmd_wdt_feed_cmd(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    if (!wdt_hw_enabled()) {
        if (out != NULL) out("看门狗没开，喂了也没用（先 sys watchdog on）");
        return CMD_OK;
    }
    wdt_hw_feed();
    cmd_out_printf(out, "已喂狗，重装 %lu tick（约 %lu ms），现在剩余 %lu ms",
                   (unsigned long)s_load_ticks,
                   (unsigned long)(s_load_ticks / WDT_TICKS_PER_MS),
                   (unsigned long)wdt_hw_remaining_ms());
    return CMD_OK;
}

/* ── 注册表内容 ────────────────────────────────────────────────────── */
static const cmd_arg_list k_args_none = { NULL, 0, 0, 0 };

/* `sys watchdog` 0 个参数 = 查询；1 个参数 = 设置秒数。spec 一项即可覆盖后者。 */
static const cmd_arg_spec k_sec_spec[1] = { { CMD_ARG_INT, 1, WDT_MAX_SEC, NULL } };
static const cmd_arg_list k_args_query_or_sec = { k_sec_spec, 1, 0, 1 };

/* 名字层次靠"最长匹配"：off confirm(4 词) > off(3 词) > 查询/设置(2 词) > on(3 词) */
static const cmd_entry s_wdt_cmds[] = {
    { "sys watchdog on",          NULL, "开看门狗（默认 8 秒）",                       cmd_wdt_on,         &k_args_none },
    { "sys watchdog off",         NULL, "请求关看门狗（第一步：只登记意图）",            cmd_wdt_off,        &k_args_none },
    { "sys watchdog off confirm", NULL, "确认关看门狗（第二步：60 秒内才有效）",         cmd_wdt_off_confirm, &k_args_none },
    { "sys watchdog",             NULL, "不带参数=查询；带秒数(1~8)=设置并开",          cmd_wdt_query,      &k_args_query_or_sec },
    { "sys wdt feed",             NULL, "喂狗：重装计数，别让板子复位",                 cmd_wdt_feed_cmd,   &k_args_none },
};

int mod_wdt_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_wdt_cmds) / sizeof(s_wdt_cmds[0]); i++) {
        if (cmd_register(&s_wdt_cmds[i])) n++;
    }
    return n;
}
