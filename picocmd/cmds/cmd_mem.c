/* Picocmd —— mem 模块：读 / 写内存
 *
 *   mem R <addr> [len]        十六进制 dump（默认 16 字节，最多 256）
 *   mem W <addr> <b0> [b1…]   逐字节写（每字节 0..255，也可 0xNN）
 *
 * ⚠️ 验证状态：**只做了编译验证 + 代码审查，没有上板实测**。
 *
 * 危险提醒（不是吓人）：读未映射的地址会进 HardFault；写 Flash(XIP) 区不会生效
 * 还可能拖死取指。这是调试器，命令是"人明确敲出来的"才执行——符合设计文档
 * 第五节的"武装制"：上电只听命令，不自动做事。
 */
#include <stdint.h>

#include "cmd_registry.h"
#include "cmd_wdt.h"   /* 长任务里显式喂狗（固件约束②） */

#define MEM_DEFAULT_LEN 16
#define MEM_MAX_LEN     256

/* 一次读一个字节。用 volatile 防止编译器把连续读优化掉/重排。 */
static uint8_t peek8(uint32_t addr) {
    return *(volatile const uint8_t *)(uintptr_t)addr;
}

static void poke8(uint32_t addr, uint8_t value) {
    *(volatile uint8_t *)(uintptr_t)addr = value;
}

/* mem R <addr> [len] */
static int cmd_mem_read(int argc, char *argv[], cmd_out_fn out) {
    if (argc < 1 || argc > 2) return CMD_ERR_USAGE;

    uint32_t addr;
    if (cmd_parse_u32(argv[0], &addr) != CMD_OK) {
        cmd_out_printf(out, "地址格式不对：\"%s\"（例：0x20000000）", argv[0]);
        return CMD_ERR_USAGE;
    }

    uint32_t len = MEM_DEFAULT_LEN;
    if (argc == 2 && (cmd_parse_u32(argv[1], &len) != CMD_OK || len == 0)) {
        cmd_out_printf(out, "长度必须是 1..%d 的正整数，收到 \"%s\"", MEM_MAX_LEN, argv[1]);
        return CMD_ERR_USAGE;
    }
    if (len > MEM_MAX_LEN) {
        cmd_out_printf(out, "长度上限 %d 字节，按上限读（要更多就分段读）", MEM_MAX_LEN);
        len = MEM_MAX_LEN;
    }

    char line[96];
    uint8_t buffer[16];
    for (uint32_t offset = 0; offset < len; offset += 16) {
        uint32_t chunk = (len - offset > 16) ? 16 : (len - offset);
        for (uint32_t i = 0; i < chunk; i++) buffer[i] = peek8(addr + offset + i);
        cmd_hexdump_line(line, sizeof(line), addr + offset, buffer, chunk);
        if (out != NULL) out(line);
        /* 长任务显式喂狗：这一段是循环，读 256 字节虽然很快，但坏总线/坏地址可能很慢 */
        mod_wdt_feed();
    }
    return CMD_OK;
}

/* mem W <addr> <b0> [b1…] */
static int cmd_mem_write(int argc, char *argv[], cmd_out_fn out) {
    if (argc < 2) return CMD_ERR_USAGE;
    if (argc - 1 > 64) {
        cmd_out_printf(out, "一次最多写 64 字节（收到 %d 个），请分几次", argc - 1);
        return CMD_ERR_USAGE;
    }

    uint32_t addr;
    if (cmd_parse_u32(argv[0], &addr) != CMD_OK) {
        cmd_out_printf(out, "地址格式不对：\"%s\"（例：0x20000000）", argv[0]);
        return CMD_ERR_USAGE;
    }

    uint8_t values[64];
    for (int i = 1; i < argc; i++) {
        uint32_t value;
        if (cmd_parse_u32(argv[i], &value) != CMD_OK || value > 0xFF) {
            cmd_out_printf(out, "第 %d 个字节不是 0..255：\"%s\"", i, argv[i]);
            return CMD_ERR_USAGE;   /* 一个不合法就整体不写，避免写半截 */
        }
        values[i - 1] = (uint8_t)value;
    }

    for (int i = 1; i < argc; i++) poke8(addr + (uint32_t)(i - 1), values[i - 1]);

    cmd_out_printf(out, "已写 %d 字节到 0x%08lX", argc - 1, (unsigned long)addr);

    /* 写完回读一遍：写没写进去，一眼能看出来（读不回来会进 HardFault，那是另一回事） */
    char line[96];
    uint8_t back[16];
    uint32_t count = (uint32_t)(argc - 1);
    for (uint32_t offset = 0; offset < count; offset += 16) {
        uint32_t chunk = (count - offset > 16) ? 16 : (count - offset);
        for (uint32_t i = 0; i < chunk; i++) back[i] = peek8(addr + offset + i);
        cmd_hexdump_line(line, sizeof(line), addr + offset, back, chunk);
        if (out != NULL) out(line);
    }
    return CMD_OK;
}

static const cmd_entry s_mem_entries[] = {
    { "mem R", NULL, "mem R <addr> [len]       十六进制 dump（默认 16 字节）", cmd_mem_read  },
    { "mem W", NULL, "mem W <addr> <b0> [b1…]  逐字节写（0..255 / 0xNN）",      cmd_mem_write },
};

int mod_mem_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_mem_entries) / sizeof(s_mem_entries[0]); i++) {
        if (cmd_register(&s_mem_entries[i])) n++;
    }
    return n;
}
