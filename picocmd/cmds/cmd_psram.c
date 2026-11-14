/* Picocmd —— psram 模块：信息 + 连续读写测试
 *
 *   psram info                         容量 / 时钟 / 窗口
 *   psram test <seq|rand|burst> [MB]   分块 1K / 4K / 64K 各跑一遍，报 MB/s 与错误
 *
 * ⚠️ 验证状态：**只做了编译验证 + 主机侧图案逻辑测试，没有上板实测**。
 *    本机这块板（waveshare_rp2350_pizero）的板头没有定义 PICO_PSRAM_SIZE_BYTES，
 *    所以运行时 psram_is_available() 会是 false —— 命令会明确告诉你"这块板没配 PSRAM"，
 *    而不是瞎读一片未映射的地址（那会进 HardFault）。
 *
 * 依据（SDK 2.3.0，不是猜的）：
 *   · hardware/psram.h：psram_is_available() / psram_get_size() / psram_check_address()
 *   · PSRAM 内存窗口 = 0x11000000（pico_psram_region.template.ld: `PSRAM ORIGIN = 0x11000000`）
 *   · 时钟 = clk_sys / divisor；divisor 就写在 QMI m[1].timing 的 CLKDIV 字段
 *     （psram.c: psram_configure_params 里 divisor = ceil(clk_sys / max_psram_freq)）
 *
 * 纪律：上电**不自动跑**。只有人从串口敲了 psram test 才动，符合设计文档第五节的"武装制"。
 */
#include <stdint.h>
#include <string.h>

#include "pico/stdlib.h"
#include "pico/time.h"
#include "hardware/clocks.h"
#include "hardware/psram.h"
#include "hardware/structs/qmi.h"

#include "cmd_pat.h"
#include "cmd_registry.h"
#include "cmd_wdt.h"   /* 32MB×3 是长任务，每块显式喂狗（固件约束②） */

/* PSRAM 的内存映射窗口基址（CS1）；SDK 链接脚本用的就是这个数 */
#define PSRAM_WINDOW_BASE 0x11000000u

#define PSRAM_TEST_DEFAULT_MB   32u
#define PSRAM_TEST_MAX_MB       512u
#define PSRAM_BLOCK_MAX         (64u * 1024u)   /* 最大块 = 64K，也是 s_buf 的大小 */
#define PSRAM_READ_SLICE        4096u           /* 回读按 4K 一片比，省下一块 64K 缓冲 */
#define PSRAM_BYTES_PER_MB      (1024u * 1024u)

/* 写图案用的大缓冲（64K，放 BSS；RP2350 有 520K SRAM，够用） */
static uint8_t s_buf[PSRAM_BLOCK_MAX];
static uint8_t s_read[PSRAM_READ_SLICE];

/* PSRAM 现在的时钟：clk_sys / divisor，divisor 从 QMI m[1] 的 CLKDIV 反推 */
static uint32_t psram_clock_hz(void) {
    const uint32_t clk = clock_get_hz(clk_sys);
    const uint32_t div = (qmi_hw->m[1].timing & QMI_M1_TIMING_CLKDIV_BITS) >> QMI_M1_TIMING_CLKDIV_LSB;
    if (div == 0) return 0;              /* 还没配置过 CS1 */
    return clk / div;
}

/* ── psram info ────────────────────────────────────────────────────── */
static int cmd_psram_info(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;

    cmd_out_printf(out, "窗口   0x%08lX（CS1 映射区，16 MB 窗口）", (unsigned long)PSRAM_WINDOW_BASE);
    cmd_out_printf(out, "主频   clk_sys %lu kHz",
                   (unsigned long)(clock_get_hz(clk_sys) / 1000u));

    if (!psram_is_available()) {
        cmd_out_printf(out, "状态   未检测到 PSRAM（本板板头没有定义 PICO_PSRAM_SIZE_BYTES）");
        cmd_out_printf(out, "       要测 8MB 板请换带 PSRAM 的板头/加 -DPICO_PSRAM_SIZE_BYTES 与 CS 脚");
        return CMD_OK;
    }

    const size_t size = psram_get_size();
    const uint32_t clock = psram_clock_hz();
    cmd_out_printf(out, "状态   已初始化");
    cmd_out_printf(out, "容量   %lu 字节（约 %lu MB）",
                   (unsigned long)size, (unsigned long)(size / PSRAM_BYTES_PER_MB));
    if (clock > 0) {
        cmd_out_printf(out, "时钟   PSRAM %lu kHz（clk_sys / QMI CLKDIV）", (unsigned long)(clock / 1000u));
    } else {
        cmd_out_printf(out, "时钟   读不到 QMI 分频（CS1 可能还没配置）");
    }
    return CMD_OK;
}

/* ── 一块的写 + 读回校验；全部按"绝对偏移"生成图案 ──────────────────── */
typedef struct {
    uint64_t write_us;
    uint64_t read_us;
    size_t   errors;
    uint32_t first_bad;
} psram_round_t;

static void psram_round(uint32_t mapped, uint32_t block, uint32_t pattern_offset,
                        cmd_pat_kind kind, psram_round_t *result) {
    volatile uint8_t *psram = (volatile uint8_t *)(uintptr_t)(PSRAM_WINDOW_BASE + mapped);

    /* ① 写：先在 SRAM 里按图案铺好，再整块 memcpy 进 PSRAM（一次搬完，不夹校验） */
    cmd_pat_fill(s_buf, block, pattern_offset, kind);
    const uint64_t t0 = time_us_64();
    memcpy((void *)psram, s_buf, block);
    const uint64_t t1 = time_us_64();
    __asm volatile("dsb 0xF" ::: "memory");

    /* ② 读回 + 校验：按 4K 一片比，省掉第二块 64K 缓冲 */
    uint32_t first_bad = 0;
    size_t errors = 0;
    const uint64_t t2 = time_us_64();
    for (uint32_t off = 0; off < block; off += PSRAM_READ_SLICE) {
        const uint32_t slice = (block - off > PSRAM_READ_SLICE) ? PSRAM_READ_SLICE : (block - off);
        memcpy(s_read, (const void *)(psram + off), slice);
        const size_t bad = cmd_pat_verify(s_read, slice, pattern_offset + off, kind, &first_bad);
        if (bad > 0 && errors == 0) {
            result->first_bad = PSRAM_WINDOW_BASE + mapped + off
                + (first_bad - (pattern_offset + off));   /* 首个坏字节的绝对地址 */
        }
        errors += bad;
    }
    const uint64_t t3 = time_us_64();

    result->write_us = t1 - t0;
    result->read_us = t3 - t2;
    result->errors = errors;
}

/* 一块大小的 MB/s，整数运算（避免浮点拖进 printf） */
static unsigned long mbps(uint64_t bytes, uint64_t us) {
    if (us == 0) return 0;
    return (unsigned long)((bytes * 1000000ull) / us / PSRAM_BYTES_PER_MB);
}

/* ── psram test <pattern> [MB] ─────────────────────────────────────── */
static int cmd_psram_test(int argc, char *argv[], cmd_out_fn out) {
    if (argc < 1 || argc > 2) return CMD_ERR_USAGE;

    cmd_pat_kind kind;
    if (cmd_pat_parse(argv[0], &kind) != 0) {
        cmd_out_printf(out, "图案只能是 seq / rand / burst，收到 \"%s\"", argv[0]);
        return CMD_ERR_USAGE;
    }

    uint32_t mb = PSRAM_TEST_DEFAULT_MB;
    if (argc == 2 && (cmd_parse_u32(argv[1], &mb) != CMD_OK || mb == 0)) {
        cmd_out_printf(out, "MB 必须是正整数，收到 \"%s\"", argv[1]);
        return CMD_ERR_USAGE;
    }
    if (mb > PSRAM_TEST_MAX_MB) {
        cmd_out_printf(out, "MB 上限 %lu，按上限跑", (unsigned long)PSRAM_TEST_MAX_MB);
        mb = PSRAM_TEST_MAX_MB;
    }

    if (!psram_is_available()) {
        cmd_out_printf(out, "没有可用 PSRAM：本板未配置（PICO_PSRAM_SIZE_BYTES 未定义）");
        cmd_out_printf(out, "换带 PSRAM 的板再跑；现在硬读 0x%08lX 会进 HardFault",
                       (unsigned long)PSRAM_WINDOW_BASE);
        return CMD_ERR_USAGE;
    }

    const size_t size = psram_get_size();
    const uint32_t total = mb * PSRAM_BYTES_PER_MB;
    cmd_out_printf(out, "PSRAM 连续读写：图案 %s，共 %lu MB，容量 %lu 字节",
                   cmd_pat_name(kind), (unsigned long)mb, (unsigned long)size);

    static const uint32_t blocks[] = { 1024u, 4096u, 64u * 1024u };
    for (size_t b = 0; b < sizeof(blocks) / sizeof(blocks[0]); b++) {
        const uint32_t block = blocks[b];
        uint64_t written = 0;
        uint64_t write_us = 0;
        uint64_t read_us = 0;
        size_t errors = 0;
        uint32_t first_bad = 0;

        for (uint32_t offset = 0; offset < total; offset += block) {
            /* 超出容量就回卷：8MB 的板跑 32MB = 在窗口里绕 4 圈 */
            uint32_t mapped = (uint32_t)((size > 0) ? (offset % (uint32_t)size) : 0u);
            mapped &= ~(block - 1u);          /* 块对齐（不回卷时地址自然对齐） */

            psram_round_t r = { 0, 0, 0, 0 };
            psram_round(mapped, block, mapped, kind, &r);

            write_us += r.write_us;
            read_us += r.read_us;
            if (r.errors > 0 && errors == 0) first_bad = r.first_bad;
            errors += r.errors;
            written += block;

            mod_wdt_feed();                   /* 测试期间喂狗：别让长测试把板子看门狗咬死 */
        }

        cmd_out_printf(out, "  块 %5lu B：写 %lu MB/s，读+校验 %lu MB/s，错误 %lu 处",
                       (unsigned long)block,
                       mbps(written, write_us), mbps(written, read_us),
                       (unsigned long)errors);
        if (errors > 0) {
            cmd_out_printf(out, "           首个错误地址 0x%08lX", (unsigned long)first_bad);
        }
    }

    cmd_out_printf(out, "完成（本轮只验逻辑与编译，未上板实测）");
    return CMD_OK;
}

static const cmd_entry s_psram_entries[] = {
    { "psram info", NULL, "psram info                 容量 / 时钟 / 窗口", cmd_psram_info },
    { "psram test", NULL, "psram test <seq|rand|burst> [MB]  分块 1K/4K/64K 连续读写（默认 32 MB）", cmd_psram_test },
};

int mod_psram_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_psram_entries) / sizeof(s_psram_entries[0]); i++) {
        if (cmd_register(&s_psram_entries[i])) n++;
    }
    return n;
}
