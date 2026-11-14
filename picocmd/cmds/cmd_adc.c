/* Picocmd —— adc 模块（RP2350 ADC0..3，即 GP26..GP29）
 *
 *   adc read <ch>   读一次：打印 12 位原始值 + 换算出的 mV
 *
 * 为什么只做"读一次"：这是调试用的后门，不搞连续采样/缓冲/DMA。
 * 采样率和噪声这些要等真板子接上信号源才有意义。
 *
 * ⚠ 硬件部分只做到"编译通过"。换算公式（raw * vref / 4096，四舍五入）走的是
 *   core/cmd_util.c 里的纯函数 cmd_adc_raw_to_mv，主机测试里验过。
 */
#include <stdint.h>
#include <stdio.h>

#include "pico/stdlib.h"
#include "hardware/adc.h"
#include "hardware/gpio.h"

#include "cmd_registry.h"
#include "board.h"

static bool s_inited;

static int cmd_adc_read(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    uint32_t ch = 0;
    if (cmd_parse_u32(argv[0], &ch) != CMD_OK || !cmd_adc_channel_ok(ch)) {
        return CMD_ERR_USAGE;
    }

    if (!s_inited) {
        adc_init();
        s_inited = true;
    }

    const uint pin = (uint)BOARD_ADC_BASE_PIN + ch;
    adc_gpio_init(pin);      /* 关掉数字功能，切到 ADC 上下文 */
    adc_select_input(ch);
    sleep_us(5);             /* 采样保持电容需要一点时间 —— 小延时，不阻塞控制台 */
    const uint16_t raw = adc_read();
    const uint32_t mv = cmd_adc_raw_to_mv(raw, BOARD_ADC_VREF_MV);

    cmd_out_printf(out, "ADC%lu (GP%lu) raw=%lu / 4095  ≈ %lu mV（按 %lu mV 参考算）",
                   (unsigned long)ch, (unsigned long)pin,
                   (unsigned long)raw, (unsigned long)mv,
                   (unsigned long)BOARD_ADC_VREF_MV);
    return CMD_OK;
}

static const cmd_arg_spec k_ch_spec[1] = { { CMD_ARG_INT, 0, 3, NULL } };
static const cmd_arg_list k_args_ch = { k_ch_spec, 1, 1, 1 };

static const cmd_entry s_adc_cmds[] = {
    { "adc read", NULL, "adc read <ch>：读 ADC0..3（GP26..GP29），打印原始值与 mV", cmd_adc_read, &k_args_ch },
};

int mod_adc_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_adc_cmds) / sizeof(s_adc_cmds[0]); i++) {
        if (cmd_register(&s_adc_cmds[i])) n++;
    }
    return n;
}
