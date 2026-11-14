/* Picocmd —— 测试图案实现（纯逻辑，无硬件依赖）
 *
 * 见 cmd_pat.h 的说明：三种图案都是"绝对偏移 → 字节"的纯函数，
 * 所以填充与校验可以分开、可以任意分片，也就可以在 PC 上完整验证。
 */
#include "cmd_pat.h"

#include <string.h>

#include "cmd_registry.h"

int cmd_pat_parse(const char *name, cmd_pat_kind *out) {
    if (name == NULL || out == NULL) return -1;
    if (cmd_nicmp(name, "seq", 3) == 0 && name[3] == '\0') {
        *out = CMD_PAT_SEQ;
        return 0;
    }
    if (cmd_nicmp(name, "rand", 4) == 0 && name[4] == '\0') {
        *out = CMD_PAT_RAND;
        return 0;
    }
    if (cmd_nicmp(name, "burst", 5) == 0 && name[5] == '\0') {
        *out = CMD_PAT_BURST;
        return 0;
    }
    return -1;
}

const char *cmd_pat_name(cmd_pat_kind kind) {
    switch (kind) {
    case CMD_PAT_SEQ:   return "seq";
    case CMD_PAT_RAND:  return "rand";
    case CMD_PAT_BURST: return "burst";
    default:            return "?";
    }
}

/* 32 位整数散列（MurmurHash3 的 fmix32 变体）：同一位移必得同一字节 */
static uint32_t hash32(uint32_t x) {
    x ^= x >> 16;
    x *= 0x7feb352du;
    x ^= x >> 15;
    x *= 0x846ca68bu;
    x ^= x >> 16;
    return x;
}

uint8_t cmd_pat_byte(uint32_t offset, cmd_pat_kind kind) {
    switch (kind) {
    case CMD_PAT_SEQ:
        return (uint8_t)(offset & 0xFFu);

    case CMD_PAT_RAND:
        return (uint8_t)(hash32(offset) & 0xFFu);

    case CMD_PAT_BURST: {
        /* 每 4 字节一个 32 位字，字序号奇偶决定 AA / 55 */
        const uint32_t word = (offset >> 2) & 0x1u;
        const uint32_t pattern = (word == 0u) ? 0xAAAAAAAAu : 0x55555555u;
        return (uint8_t)((pattern >> ((offset & 3u) * 8u)) & 0xFFu);
    }

    default:
        return 0;
    }
}

void cmd_pat_fill(uint8_t *buf, size_t len, uint32_t offset, cmd_pat_kind kind) {
    if (buf == NULL) return;
    for (size_t i = 0; i < len; i++) {
        buf[i] = cmd_pat_byte(offset + (uint32_t)i, kind);
    }
}

size_t cmd_pat_verify(const uint8_t *buf, size_t len, uint32_t offset,
                      cmd_pat_kind kind, uint32_t *bad_offset) {
    if (buf == NULL) return 0;
    size_t bad = 0;
    for (size_t i = 0; i < len; i++) {
        const uint32_t at = offset + (uint32_t)i;
        if (buf[i] != cmd_pat_byte(at, kind)) {
            if (bad == 0 && bad_offset != NULL) *bad_offset = at;
            bad++;
        }
    }
    return bad;
}
