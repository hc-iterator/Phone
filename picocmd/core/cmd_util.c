/* Picocmd —— 与硬件无关的小工具：数字解析 + hexdump 格式化
 *
 * 为什么单独拆出来：这两个函数是 mem / gpio / bp 三个命令模块的公共底座，
 * 而且**完全不需要硬件** ⇒ 可以在 PC 上（tests/host_test.c）直接测。
 * 这是本项目"没板子也要验"的落点：能测的逻辑一律拉到主机侧测。
 *
 * 全程不用 malloc、不用浮点、不依赖 pico-sdk。
 */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cmd_registry.h"

/* 解析一个 32 位数：支持十进制、0x 十六进制、0b 二进制。
 *   返回 CMD_OK 并写入 *out；格式不对 / 越界 / 空串一律 CMD_ERR_USAGE（不崩、不猜）。
 *   前导空白由切词器负责，这里不接受 "12 abc" 这种半截合法输入（strtoull 的 end 必须到结尾）。
 */
int cmd_parse_u32(const char *text, uint32_t *out) {
    if (text == NULL || out == NULL || text[0] == '\0') return CMD_ERR_USAGE;

    const char *p = text;
    int base = 10;

    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) {
        base = 16;
        p += 2;
    } else if (p[0] == '0' && (p[1] == 'b' || p[1] == 'B')) {
        base = 2;
        p += 2;
    }
    if (*p == '\0') return CMD_ERR_USAGE;   /* 只有前缀没有数字 */

    char *end = NULL;
    unsigned long long value = strtoull(p, &end, base);
    if (end == NULL || *end != '\0') return CMD_ERR_USAGE;
    if (value > 0xFFFFFFFFULL) return CMD_ERR_USAGE;

    *out = (uint32_t)value;
    return CMD_OK;
}

/* 追加一段格式化文本：buf 满了就安静地停（绝不越界），返回新的长度。 */
static size_t append(char *buf, size_t cap, size_t len, const char *fmt, ...) {
    if (len >= cap) return len;
    va_list ap;
    va_start(ap, fmt);
    int written = vsnprintf(buf + len, cap - len, fmt, ap);
    va_end(ap);
    if (written > 0) {
        len += (size_t)written;
        if (len >= cap) len = cap - 1;   /* 截断后仍保证以 '\0' 结尾 */
    }
    return len;
}

/* 格式化一行 hexdump：地址 + 最多 16 字节 + ASCII 列。
 *   "20000000  48 65 6C 6C 6F 00 00 00  00 00 00 00 00 00 00 00  |Hello...........|"
 *   count 超过 16 时只画前 16 个（调用方按 16 分块）。
 *   返回实际写进 buf 的字符数（不含结尾 '\0'）。
 */
size_t cmd_hexdump_line(char *buf, size_t cap, uint32_t addr,
                        const uint8_t *data, size_t count) {
    if (buf == NULL || cap == 0) return 0;
    buf[0] = '\0';
    if (data == NULL) count = 0;
    if (count > 16) count = 16;

    size_t len = 0;
    len = append(buf, cap, len, "%08lX  ", (unsigned long)addr);

    for (size_t i = 0; i < 16; i++) {
        if (i < count) {
            len = append(buf, cap, len, "%02X ", data[i]);
        } else {
            len = append(buf, cap, len, "   ");   /* 不足 16 个也占位，ASCII 列才对得齐 */
        }
        if (i == 7) len = append(buf, cap, len, " ");
    }

    len = append(buf, cap, len, " |");
    for (size_t i = 0; i < count; i++) {
        unsigned char c = data[i];
        len = append(buf, cap, len, "%c", (c >= 0x20 && c < 0x7F) ? (char)c : '.');
    }
    len = append(buf, cap, len, "|");

    if (len >= cap) len = cap - 1;
    buf[len] = '\0';
    return len;
}

/* 一行格式化输出（各 handler 共用的 printf 小门面）。
 * 缓冲 96 字节：够放一行 hexdump（71）和所有状态行；超长会被截断，不会越界。 */
void cmd_out_printf(cmd_out_fn out, const char *fmt, ...) {
    if (out == NULL || fmt == NULL) return;
    char buf[96];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    out(buf);
}

/* ══════════════════════════════════════════════════════════════════════
 * 第四轮新增：参数类型校验 + 设备侧纯逻辑
 *
 * 这一整段刻意不包含任何 pico-sdk 头文件 —— 它必须能在 PC 上（MSVC）编、
 * 能进 tests/host_test.c。凡是"能不能这样写、算得对不对"的问题，都在这里答完。
 * ══════════════════════════════════════════════════════════════════════ */

/* 内部：把一句原因写进 why（why 可以是 NULL） */
static void set_why(char *why, size_t cap, const char *fmt, ...) {
    if (why == NULL || cap == 0) return;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(why, cap, fmt, ap);
    va_end(ap);
}

/* 整词比较（大小写不敏感）："ON" 等于 "on"，但 "ONX" 不等 */
static bool word_is(const char *word, const char *ref) {
    if (word == NULL || ref == NULL) return false;
    const size_t n = strlen(ref);
    return strlen(word) == n && cmd_nicmp(word, ref, n) == 0;
}

/* 带符号整数：可选 +/-，随后十进制、0x 十六进制、0b 二进制 */
int cmd_parse_i32(const char *text, int32_t *out) {
    if (text == NULL || out == NULL) return CMD_ERR_USAGE;

    const char *p = text;
    bool neg = false;
    if (*p == '-') { neg = true; p++; }
    else if (*p == '+') { p++; }
    if (*p == '\0') return CMD_ERR_USAGE;

    int base = 10;
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) { base = 16; p += 2; }
    else if (p[0] == '0' && (p[1] == 'b' || p[1] == 'B')) { base = 2; p += 2; }
    if (*p == '\0') return CMD_ERR_USAGE;

    char *end = NULL;
    const unsigned long long value = strtoull(p, &end, base);
    if (end == NULL || *end != '\0') return CMD_ERR_USAGE;
    if (neg) {
        if (value > 2147483648ULL) return CMD_ERR_USAGE;   /* -2147483648 是下限 */
        *out = (int32_t)(-(long long)value);
    } else {
        if (value > 2147483647ULL) return CMD_ERR_USAGE;
        *out = (int32_t)value;
    }
    return CMD_OK;
}

/* 强制十六进制："0x50" 与 "50" 都等于 0x50（i2c 的地址/寄存器/字节用这个） */
int cmd_parse_hex_u32(const char *text, uint32_t *out) {
    if (text == NULL || out == NULL || text[0] == '\0') return CMD_ERR_USAGE;

    const char *p = text;
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) p += 2;
    if (*p == '\0') return CMD_ERR_USAGE;   /* 只有前缀没有数字 */

    char *end = NULL;
    const unsigned long long value = strtoull(p, &end, 16);
    if (end == NULL || *end != '\0') return CMD_ERR_USAGE;
    if (value > 0xFFFFFFFFULL) return CMD_ERR_USAGE;

    *out = (uint32_t)value;
    return CMD_OK;
}

/* 布尔：on/off/1/0/true/false/yes/no（外加 y/n），大小写不敏感 */
int cmd_parse_bool(const char *text, bool *out) {
    static const char *const k_true[]  = { "on", "1", "true", "yes", "y", NULL };
    static const char *const k_false[] = { "off", "0", "false", "no", "n", NULL };

    if (text == NULL || out == NULL) return CMD_ERR_USAGE;

    for (int i = 0; k_true[i] != NULL; i++) {
        if (word_is(text, k_true[i])) { *out = true; return CMD_OK; }
    }
    for (int i = 0; k_false[i] != NULL; i++) {
        if (word_is(text, k_false[i])) { *out = false; return CMD_OK; }
    }
    return CMD_ERR_USAGE;
}

/* 按 spec 校验一组参数。
 *   · 个数：min_args ≤ argc ≤ max_args；
 *   · 类型：逐项按 kind 解析，并检查 [min,max]（INT/HEX）或关键字表（ENUM）；
 *   · 可变参数命令（max_args > spec_len）尾巴沿用 spec 最后一项 —— i2c write 的字节表就是这样。
 * 失败时把原因写进 why（"第 2 个参数「zz」应为整数 0~255"），调用方直接打给用户。
 */
int cmd_check_args(int argc, char *argv[], const cmd_arg_list *list,
                   char *why, size_t why_cap) {
    if (why != NULL && why_cap > 0) why[0] = '\0';
    if (list == NULL) return CMD_OK;

    if (argc < list->min_args) {
        set_why(why, why_cap, "参数太少（至少要 %d 个）", list->min_args);
        return CMD_ERR_USAGE;
    }
    if (list->max_args >= 0 && argc > list->max_args) {
        set_why(why, why_cap, "参数太多（最多 %d 个）", list->max_args);
        return CMD_ERR_USAGE;
    }
    if (list->spec == NULL || list->spec_len <= 0) return CMD_OK;

    for (int i = 0; i < argc; i++) {
        const cmd_arg_spec *s = &list->spec[(i < list->spec_len) ? i : (list->spec_len - 1)];
        bool ok = false;

        switch (s->kind) {
        case CMD_ARG_INT: {
            int32_t v = 0;
            ok = (cmd_parse_i32(argv[i], &v) == CMD_OK) && (v >= s->min) && (v <= s->max);
            if (!ok) {
                set_why(why, why_cap, "第 %d 个参数「%s」应为整数 %ld~%ld",
                        i + 1, argv[i], (long)s->min, (long)s->max);
            }
            break;
        }
        case CMD_ARG_HEX: {
            uint32_t v = 0;
            ok = (cmd_parse_hex_u32(argv[i], &v) == CMD_OK)
                 && ((int64_t)v >= (int64_t)s->min) && ((int64_t)v <= (int64_t)s->max);
            if (!ok) {
                set_why(why, why_cap, "第 %d 个参数「%s」应为十六进制 0x%lX~0x%lX",
                        i + 1, argv[i], (unsigned long)s->min, (unsigned long)s->max);
            }
            break;
        }
        case CMD_ARG_BOOL: {
            bool v = false;
            ok = (cmd_parse_bool(argv[i], &v) == CMD_OK);
            if (!ok) {
                set_why(why, why_cap, "第 %d 个参数「%s」应为 on/off", i + 1, argv[i]);
            }
            break;
        }
        case CMD_ARG_ENUM: {
            if (s->words != NULL) {
                for (int k = 0; s->words[k] != NULL; k++) {
                    if (word_is(argv[i], s->words[k])) { ok = true; break; }
                }
            }
            if (!ok) {
                char joined[48];
                size_t len = 0;
                joined[0] = '\0';
                if (s->words != NULL) {
                    for (int k = 0; s->words[k] != NULL; k++) {
                        const int w = snprintf(joined + len, sizeof(joined) - len, "%s%s",
                                               (k == 0) ? "" : "|", s->words[k]);
                        if (w <= 0 || (size_t)w >= sizeof(joined) - len) break;
                        len += (size_t)w;
                    }
                }
                set_why(why, why_cap, "第 %d 个参数「%s」应为 %s", i + 1, argv[i], joined);
            }
            break;
        }
        default:
            ok = true;   /* 未知 kind 一律放过，别把命令卡死 */
            break;
        }

        if (!ok) return CMD_ERR_USAGE;
    }
    return CMD_OK;
}

/* ── 设备侧纯逻辑 ─────────────────────────────────────────────────── */

/* I2C 7 位地址的合法范围：0x08..0x77（0x00-0x07 与 0x78-0x7F 是保留地址） */
bool cmd_i2c_addr_ok(uint32_t addr) {
    return addr >= 0x08u && addr <= 0x77u;
}

/* 把一串词解析成字节表（只收十六进制，"10" = 0x10）。
 * 返回字节数；任何一项非法 / 超过 cap ⇒ -1（调用方据此报用法错误）。 */
int cmd_i2c_parse_bytes(char *argv[], int argc, uint8_t *buf, int cap) {
    if (buf == NULL || cap < 0 || argc < 0 || argc > cap) return -1;
    for (int i = 0; i < argc; i++) {
        uint32_t v = 0;
        if (cmd_parse_hex_u32(argv[i], &v) != CMD_OK) return -1;
        if (v > 0xFFu) return -1;
        buf[i] = (uint8_t)v;
    }
    return argc;
}

/* RP2350 的 ADC 通道 0..3（对应 GP26..GP29） */
bool cmd_adc_channel_ok(uint32_t ch) {
    return ch <= 3u;
}

/* 12 位原始值 → 毫伏，四舍五入。
 *   mv = raw * vref / 4096；先乘后加 2048 再除以 4096 就是四舍五入（不引入浮点）。 */
uint32_t cmd_adc_raw_to_mv(uint32_t raw, uint32_t vref_mv) {
    if (raw > 4095u) raw = 4095u;
    return (uint32_t)((((uint64_t)raw * (uint64_t)vref_mv) + 2048u) / 4096u);
}
