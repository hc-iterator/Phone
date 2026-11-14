/* Picocmd —— 板级差异（两块板共享 core，只差这一点东西）
 *
 * 设计文档第五节：两板（RP2040 / RP2350）共享 core，只板级差异
 *   —— 2040 的 X 拉对板 RUN，2350 版没有这条线。
 */
#ifndef PICOCMD_BOARD_H
#define PICOCMD_BOARD_H

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

const char *board_name(void);   /* "RP2350" / "RP2040" */
const char *board_desc(void);   /* 一行说明：芯片 + 哪块板 */

/* ── 板级引脚约定（两块板目前相同；真要改接法只改这里）────────────────
 * I2C：用 I2C0，SDA=GP4 / SCL=GP5，100 kHz。总线要靠 4.7k 上拉到 3V3
 *      （Pico 内部上拉只有 ~50k，短线勉强能用，长线必须外挂）。
 * ADC：RP2350 的 ADC0..3 固定在 GP26..GP29；参考电压按 3.3 V 算。
 *
 * 注意：这两个"默认接法"没有在任何一块板上确认过（台架无板、也未接线），
 *       只是选了 RP2350-PiZero 上常见的空闲脚；上板第一件事就是核对它们没被占用。
 */
#define BOARD_I2C_INDEX    0
#define BOARD_I2C_SDA_PIN  4
#define BOARD_I2C_SCL_PIN  5
#define BOARD_I2C_BAUD_HZ  100000
#define BOARD_ADC_BASE_PIN 26
#define BOARD_ADC_VREF_MV  3300

bool board_has_xreset(void);    /* 有没有"复位对板"的能力 */
void board_xreset(void);        /* 给对板一个复位脉冲（没有则空实现） */

#ifdef __cplusplus
}
#endif

#endif /* PICOCMD_BOARD_H */
