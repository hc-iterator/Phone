/* Picocmd —— RP2350 板级：没有"复位对板"这条线，所以 X 不注册
 *
 * 保持极简：本文件不初始化任何外设，纯字符串回答。
 * 这样 sys 模块（含 B/R 救砖）永远不会因为板级代码出错而失效。
 */
#include "board.h"

static const char k_name[] = "RP2350";
static const char k_desc[] =
    "板级   RP2350 / 微雪 RP2350-PiZero（PICO_BOARD=waveshare_rp2350_pizero）";

const char *board_name(void) { return k_name; }
const char *board_desc(void) { return k_desc; }

bool board_has_xreset(void) { return false; }   /* 2350 版没有 X */
void board_xreset(void) { /* 空实现：没有对板 RUN 线 */ }
