/* Picocmd —— RP2040 板级：X = 拉低 GPIO26，把对板 RP2350 复位
 *
 * 接线照抄 claws_backdoor2040（已验证的写法，不自己发明）：
 *   RP2040 GPIO26 -> RP2350 的 RUN
 *   RP2350 GPIO42 -> RP2040 的 RUN
 *
 * 注意：引脚只在真正要复位时才初始化成输出（gpio_init + 设为高电平），
 *       不在 board_*_init 里提前占引脚 —— 免得和以后 gpio 模块抢同一根线。
 */
#include "pico/stdlib.h"
#include "hardware/gpio.h"

#include "board.h"

#define OTHER_RUN_PIN 26

static const char k_name[] = "RP2040";
static const char k_desc[] = "板级   RP2040 / pico（PICO_BOARD=pico）";

const char *board_name(void) { return k_name; }
const char *board_desc(void) { return k_desc; }

bool board_has_xreset(void) { return true; }

void board_xreset(void) {
    gpio_init(OTHER_RUN_PIN);
    gpio_set_dir(OTHER_RUN_PIN, GPIO_OUT);
    gpio_put(OTHER_RUN_PIN, 1);         /* 先释放，别在上电状态里按住对板 */
    sleep_ms(10);
    gpio_put(OTHER_RUN_PIN, 0);         /* 拉低 = 复位 */
    sleep_ms(150);
    gpio_put(OTHER_RUN_PIN, 1);         /* 放开 = 让对板重新启动 */
    sleep_ms(10);
}
