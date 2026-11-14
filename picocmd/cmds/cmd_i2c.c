/* Picocmd —— i2c 模块（总线扫描 + 寄存器读 + 寄存器写）
 *
 *   i2c scan                          扫 0x08..0x77，列出有应答的地址
 *   i2c read <addr> <reg> <len>       先写 1 字节寄存器号，再读 len 字节（hexdump）
 *   i2c write <addr> <reg> <bytes…>   写 1 字节寄存器号 + 若干字节（最多 16）
 *
 * 地址/寄存器/字节一律按**十六进制**读（"50" 与 "0x50" 都是 0x50）；
 * 只有 read 的 len 是"个数"，按十进制/0x/0b 都行（走 cmd_parse_u32）。
 *
 * ⚠ 硬件部分只做到"编译通过"：总线速率、上拉、时钟延展这些都要等真板子。
 *   引脚在 board/board.h（I2C0 = GP4/GP5），上板第一件事是核对没被别的功能占用。
 */
#include <stdint.h>
#include <stdio.h>

#include "pico/stdlib.h"
#include "hardware/i2c.h"
#include "hardware/gpio.h"

#include "cmd_registry.h"
#include "cmd_wdt.h"   /* 扫描 112 个地址是长任务，循环里显式喂狗（固件约束②） */
#include "board.h"

#define I2C_MAX_READ   32   /* 一次最多读 32 字节（控制台一行也就 16 字节） */
#define I2C_MAX_WRITE  16   /* 一次最多写 16 字节 */

#if BOARD_I2C_INDEX != 0
#error "本文件按 I2C0 写（i2c0 实例）；改板级 I2C 实例时这里要一起改"
#endif

static bool s_inited;

static void i2c_ensure_init(void) {
    if (s_inited) return;
    i2c_init(i2c0, BOARD_I2C_BAUD_HZ);
    gpio_set_function(BOARD_I2C_SDA_PIN, GPIO_FUNC_I2C);
    gpio_set_function(BOARD_I2C_SCL_PIN, GPIO_FUNC_I2C);
    gpio_pull_up(BOARD_I2C_SDA_PIN);   /* 内部上拉很弱，只当兜底 */
    gpio_pull_up(BOARD_I2C_SCL_PIN);
    s_inited = true;
}

/* ── i2c scan ──────────────────────────────────────────────────────── */
static int cmd_i2c_scan(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    i2c_ensure_init();

    int found = 0;
    char line[96];
    size_t len = 0;
    line[0] = '\0';

    if (out != NULL) out("扫描 I2C0（GP4/GP5）0x08..0x77 …");

    for (uint32_t a = 0x08u; a <= 0x77u; a++) {
        /* 112 次探测，每次都可能要等总线超时 ⇒ 每探一个地址就喂一次狗 */
        mod_wdt_feed();
        /* 只发地址、0 字节数据：设备回 ACK 就说明在 */
        uint8_t dummy = 0;
        if (i2c_write_blocking(i2c0, (uint8_t)a, &dummy, 0, false) < 0) continue;

        found++;
        if (len + 7 >= sizeof(line)) {
            if (out != NULL) out(line);
            len = 0;
            line[0] = '\0';
        }
        const int w = snprintf(line + len, sizeof(line) - len, "%s0x%02lX",
                               (len == 0) ? "" : " ", (unsigned long)a);
        if (w > 0) len += (size_t)w;
    }

    if (len > 0 && out != NULL) out(line);
    cmd_out_printf(out, "扫完：找到 %d 个设备", found);
    return CMD_OK;
}

/* ── i2c read <addr> <reg> <len> ───────────────────────────────────── */
static int cmd_i2c_read(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    uint32_t addr = 0;
    uint32_t reg = 0;
    uint32_t want = 0;

    if (cmd_parse_hex_u32(argv[0], &addr) != CMD_OK) return CMD_ERR_USAGE;
    if (cmd_parse_hex_u32(argv[1], &reg) != CMD_OK) return CMD_ERR_USAGE;
    if (cmd_parse_u32(argv[2], &want) != CMD_OK) return CMD_ERR_USAGE;
    if (want == 0 || want > I2C_MAX_READ) return CMD_ERR_USAGE;

    i2c_ensure_init();

    const uint8_t reg_byte = (uint8_t)reg;
    /* nostop=true：写完寄存器号不放开总线，紧接着读 */
    if (i2c_write_blocking(i2c0, (uint8_t)addr, &reg_byte, 1, true) < 0) {
        cmd_out_printf(out, "无应答：addr=0x%02lX reg=0x%02lX（查接线/地址/上拉）",
                       (unsigned long)addr, (unsigned long)reg);
        return CMD_OK;
    }

    uint8_t buf[I2C_MAX_READ];
    const int got = i2c_read_blocking(i2c0, (uint8_t)addr, buf, (size_t)want, false);
    if (got < 0) {
        cmd_out_printf(out, "读失败：addr=0x%02lX（设备在，但读被 NAK）", (unsigned long)addr);
        return CMD_OK;
    }

    cmd_out_printf(out, "i2c read addr=0x%02lX reg=0x%02lX len=%lu（实收 %d）",
                   (unsigned long)addr, (unsigned long)reg, (unsigned long)want, got);
    for (uint32_t off = 0; off < want; off += 16u) {
        char line[80];
        (void)cmd_hexdump_line(line, sizeof(line), off, buf + off, (size_t)(want - off));
        if (out != NULL) out(line);
    }
    return CMD_OK;
}

/* ── i2c write <addr> <reg> <bytes…> ──────────────────────────────── */
static int cmd_i2c_write(int argc, char *argv[], cmd_out_fn out) {
    uint32_t addr = 0;
    uint32_t reg = 0;

    if (cmd_parse_hex_u32(argv[0], &addr) != CMD_OK) return CMD_ERR_USAGE;
    if (cmd_parse_hex_u32(argv[1], &reg) != CMD_OK) return CMD_ERR_USAGE;

    uint8_t buf[1 + I2C_MAX_WRITE];
    buf[0] = (uint8_t)reg;
    const int nbytes = cmd_i2c_parse_bytes(argv + 2, argc - 2, buf + 1, I2C_MAX_WRITE);
    if (nbytes < 0) return CMD_ERR_USAGE;

    i2c_ensure_init();

    const int total = 1 + nbytes;
    const int written = i2c_write_blocking(i2c0, (uint8_t)addr, buf, (size_t)total, false);
    if (written < 0) {
        cmd_out_printf(out, "无应答：addr=0x%02lX（写了 %d 字节）",
                       (unsigned long)addr, total);
        return CMD_OK;
    }
    cmd_out_printf(out, "i2c write addr=0x%02lX reg=0x%02lX 字节=%d 完成",
                   (unsigned long)addr, (unsigned long)reg, nbytes);
    return CMD_OK;
}

/* ── 注册表内容 ────────────────────────────────────────────────────── */
static const cmd_arg_list k_args_none = { NULL, 0, 0, 0 };

/* 地址/寄存器/长度的类型从一开始就交给注册表校验，handler 里只做业务 */
static const cmd_arg_spec k_read_spec[3] = {
    { CMD_ARG_HEX, 0x08, 0x77, NULL },
    { CMD_ARG_HEX, 0x00, 0xFF, NULL },
    { CMD_ARG_INT, 1, I2C_MAX_READ, NULL },
};
static const cmd_arg_list k_args_read = { k_read_spec, 3, 3, 3 };

/* 可变参数：前两项是固定的地址/寄存器，后面的字节沿用第三项的类型（HEX 0x00..0xFF） */
static const cmd_arg_spec k_write_spec[3] = {
    { CMD_ARG_HEX, 0x08, 0x77, NULL },
    { CMD_ARG_HEX, 0x00, 0xFF, NULL },
    { CMD_ARG_HEX, 0x00, 0xFF, NULL },
};
static const cmd_arg_list k_args_write = { k_write_spec, 3, 3, 2 + I2C_MAX_WRITE };

static const cmd_entry s_i2c_cmds[] = {
    { "i2c scan",  NULL, "扫 I2C0 总线（GP4/GP5），列出有应答的 7 位地址", cmd_i2c_scan,  &k_args_none  },
    { "i2c read",  NULL, "i2c read <addr> <reg> <len>：读寄存器并 hexdump", cmd_i2c_read,  &k_args_read  },
    { "i2c write", NULL, "i2c write <addr> <reg> <bytes…>：写寄存器（最多 16 字节）", cmd_i2c_write, &k_args_write },
};

int mod_i2c_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_i2c_cmds) / sizeof(s_i2c_cmds[0]); i++) {
        if (cmd_register(&s_i2c_cmds[i])) n++;
    }
    return n;
}
