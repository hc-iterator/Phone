/* Picocmd —— 测试图案（与硬件无关，主机可测）
 *
 * 为什么要单独一层：psram 连续读写测试的核心是"写进去的图案能不能原样比回来"，
 * 这件事跟 PSRAM 一点关系都没有 —— 它只是"地址 → 字节"的纯函数。
 * 所以图案生成与校验放在这里，PC 上就能验；cmd_psram.c 只负责搬内存和计时。
 *
 * 三种图案（对着常见故障模式挑的，不是随手编）：
 *   seq   顺序递增 (offset+i)&0xFF —— 地址线/数据线短路、错位最容易暴露
 *   rand  位置哈希随机 —— 邻近单元串扰（disturbance）
 *   burst 0xAA/0x55 每 4 字节翻转 —— 连续突发读写、位线耦合
 *
 * 关键性质：**每个字节只由"绝对偏移"决定**，与缓冲区起点无关。
 * 这样读回来时可以任意分片校验（比如 64K 块读回 4K 一片），偏移对得上就行。
 */
#ifndef PICOCMD_CMD_PAT_H
#define PICOCMD_CMD_PAT_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    CMD_PAT_SEQ = 0,     /* 顺序递增 */
    CMD_PAT_RAND = 1,    /* 位置哈希 */
    CMD_PAT_BURST = 2,   /* AA/55 交替 */
} cmd_pat_kind;

/* "seq" / "rand" / "burst" → 枚举；不认识返回 -1（调用方打用法） */
int cmd_pat_parse(const char *name, cmd_pat_kind *out);

/* 名字（给日志/帮助用） */
const char *cmd_pat_name(cmd_pat_kind kind);

/* 单个字节的期望值：只依赖绝对偏移 */
uint8_t cmd_pat_byte(uint32_t offset, cmd_pat_kind kind);

/* 按图案填充 buf[0..len)，对应绝对偏移 offset 起的区间 */
void cmd_pat_fill(uint8_t *buf, size_t len, uint32_t offset, cmd_pat_kind kind);

/* 校验 buf 是否等于 offset 起的图案。
 *   返回**不一致的字节数**（0 = 全对）；
 *   *bad_offset 写第一个不一致处的**绝对偏移**（没有错误时不动它）。
 */
size_t cmd_pat_verify(const uint8_t *buf, size_t len, uint32_t offset,
                      cmd_pat_kind kind, uint32_t *bad_offset);

#ifdef __cplusplus
}
#endif

#endif /* PICOCMD_CMD_PAT_H */
