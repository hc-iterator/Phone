/* Picocmd —— bp 模块：两条腿的断点
 *
 *   bp sw <addr>          在 RAM 里下软件断点（存原指令 → 写 BKPT #0）
 *   bp sw clear <addr>    恢复原指令
 *   bp hw <addr>          用 FPB 比较器下硬件断点（写 FP_COMPn + FP_CTRL）
 *   bp hw clear           清掉全部硬件断点
 *
 * 为什么两条腿（设计文档第四节）：
 *   · RAM 可以随便改 ⇒ 软件断点（BKPT 指令）；
 *   · Flash / XIP 改不了（写了不生效，还可能拖死取指）⇒ 只能用 FPB 硬件比较器。
 *
 * ⚠️ 验证状态：**只做了编译验证 + 代码审查，没有上板实测**。
 *    两个待上板确认的点（设计文档已列为"待上板验证"）：
 *      1. FPB 比较器是否覆盖 SRAM 地址（0x20000000）——按 ARM 文档只覆盖
 *         Code 区（0x00000000–0x1FFFFFFF），所以 `bp hw` 打在 SRAM 上很可能无效；
 *      2. RP2350 的安全/非安全分区下 PPB 的 FPB 是否可直接写。
 *
 * 软件断点的四个细节（设计文档第 78-82 行，一条都不能省）：
 *   ① 别改"当前正在执行"的那条指令 —— 由使用者保证（命令是人敲的，不是自动布点）；
 *   ② 写完要 __DSB() + __ISB() 刷流水；
 *   ③ 命中后 PC 已越过 BKPT，处理函数要把 PC-2 再返回（本文件只负责"布点/撤点"，
 *      命中处理属于以后接调试器那一轮）；
 *   ④ 恢复原指令后再继续；要每次停就"恢复→单步→再写回"。
 */
#include <stdbool.h>
#include <stdint.h>

#include "pico/stdlib.h"
#include "hardware/sync.h"

#include "cmd_registry.h"

/* ── 软件断点：最多 8 个，静态表，无 malloc ─────────────────────────── */
#define SW_BP_MAX 8

/* ARM 的 BKPT 编码（Thumb-2 16 位）：0xBE00 | imm8，这里用 imm8=0 */
#define BKPT_INSN 0xBE00u

typedef struct {
    uint32_t addr;      /* 断点地址（半字对齐） */
    uint16_t original;  /* 原指令，恢复时写回 */
    bool     used;
} sw_bp_t;

static sw_bp_t s_sw_bp[SW_BP_MAX];

/* ── 硬件断点：FPB（Flash Patch and Breakpoint）寄存器 ──────────────
 * PPB 上的固定地址（ARMv8-M 也一样）：
 *   FP_CTRL   0xE0002000   bit0=ENABLE, bit1=KEY(写 1 才允许改)
 *   FP_COMPn  0xE0002008 + 4n   bit0=ENABLE，其余位=指令地址
 * 比较器个数：FP_CTRL[7:4] = NUM_CODE（RP2350 通常是 8）。
 */
#define FPB_CTRL_ADDR 0xE0002000u
#define FPB_COMP_ADDR 0xE0002008u
#define FPB_MAX_COMP  8

#define FPB_CTRL      (*(volatile uint32_t *)(uintptr_t)FPB_CTRL_ADDR)
#define FPB_COMP(i)   (*(volatile uint32_t *)(uintptr_t)(FPB_COMP_ADDR + 4u * (uint32_t)(i)))

/* 只用来刷流水，不读写内存 */
static inline void bp_fence(void) {
    __asm volatile("dsb 0xF" ::: "memory");
    __asm volatile("isb 0xF" ::: "memory");
}

/* ── bp sw <addr> ─────────────────────────────────────────────────── */
static int cmd_bp_sw_set(int argc, char *argv[], cmd_out_fn out) {
    if (argc != 1) return CMD_ERR_USAGE;

    uint32_t addr;
    if (cmd_parse_u32(argv[0], &addr) != CMD_OK) {
        cmd_out_printf(out, "地址格式不对：\"%s\"", argv[0]);
        return CMD_ERR_USAGE;
    }
    if ((addr & 1u) != 0u) {
        cmd_out_printf(out, "地址必须半字对齐（0x…0 / 0x…2 / 0x…4…），收到 0x%08lX",
                       (unsigned long)addr);
        return CMD_ERR_USAGE;
    }

    int slot = -1;
    for (int i = 0; i < SW_BP_MAX; i++) {
        if (s_sw_bp[i].used && s_sw_bp[i].addr == addr) {
            cmd_out_printf(out, "0x%08lX 已经有软件断点了（先用 bp sw clear 撤）",
                           (unsigned long)addr);
            return CMD_OK;
        }
        if (!s_sw_bp[i].used && slot < 0) slot = i;
    }
    if (slot < 0) {
        cmd_out_printf(out, "软件断点槽位满了（最多 %d 个），先 clear 几个", SW_BP_MAX);
        return CMD_ERR_USAGE;
    }

    const uint16_t original = *(volatile const uint16_t *)(uintptr_t)addr;
    s_sw_bp[slot].addr = addr;
    s_sw_bp[slot].original = original;
    s_sw_bp[slot].used = true;

    const uint32_t save = save_and_disable_interrupts();
    *(volatile uint16_t *)(uintptr_t)addr = (uint16_t)BKPT_INSN;
    bp_fence();
    restore_interrupts(save);

    cmd_out_printf(out, "软件断点：0x%08lX 原指令 0x%04X → BKPT", (unsigned long)addr, original);
    return CMD_OK;
}

/* ── bp sw clear <addr> ───────────────────────────────────────────── */
static int cmd_bp_sw_clear(int argc, char *argv[], cmd_out_fn out) {
    if (argc != 1) return CMD_ERR_USAGE;

    uint32_t addr;
    if (cmd_parse_u32(argv[0], &addr) != CMD_OK) {
        cmd_out_printf(out, "地址格式不对：\"%s\"", argv[0]);
        return CMD_ERR_USAGE;
    }

    for (int i = 0; i < SW_BP_MAX; i++) {
        if (!s_sw_bp[i].used || s_sw_bp[i].addr != addr) continue;

        const uint32_t save = save_and_disable_interrupts();
        *(volatile uint16_t *)(uintptr_t)addr = s_sw_bp[i].original;
        bp_fence();
        restore_interrupts(save);

        cmd_out_printf(out, "软件断点已撤：0x%08lX 恢复为 0x%04X",
                       (unsigned long)addr, s_sw_bp[i].original);
        s_sw_bp[i].used = false;
        s_sw_bp[i].addr = 0;
        s_sw_bp[i].original = 0;
        return CMD_OK;
    }

    cmd_out_printf(out, "0x%08lX 上没有登记过的软件断点", (unsigned long)addr);
    return CMD_ERR_USAGE;
}

/* ── bp hw <addr> ─────────────────────────────────────────────────── */
static int cmd_bp_hw_set(int argc, char *argv[], cmd_out_fn out) {
    if (argc != 1) return CMD_ERR_USAGE;

    uint32_t addr;
    if (cmd_parse_u32(argv[0], &addr) != CMD_OK) {
        cmd_out_printf(out, "地址格式不对：\"%s\"", argv[0]);
        return CMD_ERR_USAGE;
    }

    /* 先找空闲比较器：FP_COMPn 的 bit0 = ENABLE，0 表示空闲 */
    int slot = -1;
    for (int i = 0; i < FPB_MAX_COMP; i++) {
        const uint32_t value = FPB_COMP(i);
        if ((value & 1u) == 0u) { slot = i; break; }
        const uint32_t existing = value & ~1u;
        if (existing == (addr & ~1u)) {
            cmd_out_printf(out, "0x%08lX 已经有硬件断点（FP_COMP%d）", (unsigned long)addr, i);
            return CMD_OK;
        }
    }
    if (slot < 0) {
        cmd_out_printf(out, "硬件比较器用完了（最多 %d 个），先 bp hw clear", FPB_MAX_COMP);
        return CMD_ERR_USAGE;
    }

    /* 写比较器之前必须先给 FP_CTRL 的 KEY 位（bit1）写 1，否则写不进去 */
    FPB_CTRL = 0x2u;                              /* KEY=1, ENABLE=0 */
    FPB_COMP(slot) = (addr & ~1u) | 0x1u;         /* 地址 + 使能位 */
    FPB_CTRL = 0x3u;                              /* KEY=1, ENABLE=1 */
    bp_fence();

    cmd_out_printf(out, "硬件断点：0x%08lX → FP_COMP%d（FPB 已使能）", (unsigned long)addr, slot);
    if (addr >= 0x20000000u && addr < 0x30000000u) {
        cmd_out_printf(out, "注意：0x%08lX 在 SRAM，FPB 按 ARM 文档只覆盖 Code 区，可能不生效（待上板验）",
                       (unsigned long)addr);
    }
    return CMD_OK;
}

/* ── bp hw clear ──────────────────────────────────────────────────── */
static int cmd_bp_hw_clear(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;

    FPB_CTRL = 0x2u;                    /* 先关 ENABLE，再动比较器 */
    for (int i = 0; i < FPB_MAX_COMP; i++) FPB_COMP(i) = 0u;
    FPB_CTRL = 0x0u;                    /* KEY 也归零：以后要写得重新置 1 */
    bp_fence();

    cmd_out_printf(out, "硬件断点已全部清除（%d 个比较器归零）", FPB_MAX_COMP);
    return CMD_OK;
}

static const cmd_entry s_bp_entries[] = {
    { "bp sw",       NULL, "bp sw <addr>           RAM 软件断点（写 BKPT，存原指令）", cmd_bp_sw_set   },
    { "bp sw clear", NULL, "bp sw clear <addr>     撤掉软件断点，恢复原指令",           cmd_bp_sw_clear },
    { "bp hw",       NULL, "bp hw <addr>           FPB 硬件断点（Flash 也能用）",        cmd_bp_hw_set   },
    { "bp hw clear", NULL, "bp hw clear            清掉全部硬件断点",                    cmd_bp_hw_clear },
};

int mod_bp_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_bp_entries) / sizeof(s_bp_entries[0]); i++) {
        if (cmd_register(&s_bp_entries[i])) n++;
    }
    return n;
}
