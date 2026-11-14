/* Picocmd —— gpio 模块：mode / set / get / pwm
 *
 * 用途：调 DRV8871 双路电机驱动（IN1/IN2 两脚一高一低 = 正反转，PWM 调速）。
 *
 * ⚠️ 验证状态：**只做了编译验证 + 代码审查，没有上板实测**（板子不在手上）。
 *    引脚号、PWM 频率、实际电平都由 SDK 保证，但"电机真的转"必须上板才算数。
 *
 * 约束（设计文档第二节）：
 *   · 不用 malloc；handler 里不许 while 等（这里全是同步寄存器写，没有等待）；
 *   · 参数错了返回 CMD_ERR_USAGE，由 cmd_exec 顺手打用法。
 */
#include <stdint.h>

#include "pico/stdlib.h"
#include "hardware/clocks.h"
#include "hardware/gpio.h"
#include "hardware/pwm.h"

#include "cmd_registry.h"

/* 默认 PWM 频率：DRV8871 的 IN 脚支持 20 kHz 以上，避开可听频段（人耳听着刺耳） */
#define GPIO_DEFAULT_PWM_HZ 20000u

/* 解析引脚号：必须是数字且在本芯片的 GPIO 范围内（2350=48，2040=30）。 */
static int parse_pin(const char *text, uint *pin, cmd_out_fn out) {
    uint32_t value;
    if (cmd_parse_u32(text, &value) != CMD_OK) return CMD_ERR_USAGE;
    if (value >= NUM_BANK0_GPIOS) {
        cmd_out_printf(out, "引脚超范围：%lu（本芯片 0..%d）",
                       (unsigned long)value, NUM_BANK0_GPIOS - 1);
        return CMD_ERR_USAGE;
    }
    *pin = (uint)value;
    return CMD_OK;
}

/* gpio mode <pin> <in|out|pwm> */
static int cmd_gpio_mode(int argc, char *argv[], cmd_out_fn out) {
    if (argc != 2) return CMD_ERR_USAGE;

    uint pin;
    if (parse_pin(argv[0], &pin, out) != CMD_OK) return CMD_ERR_USAGE;

    const char *mode = argv[1];
    if (cmd_nicmp(mode, "in", 2) == 0 && mode[2] == '\0') {
        gpio_init(pin);
        gpio_set_dir(pin, GPIO_IN);
        cmd_out_printf(out, "GPIO %u = 输入", pin);
    } else if (cmd_nicmp(mode, "out", 3) == 0 && mode[3] == '\0') {
        gpio_init(pin);
        gpio_set_dir(pin, GPIO_OUT);
        cmd_out_printf(out, "GPIO %u = 输出", pin);
    } else if (cmd_nicmp(mode, "pwm", 3) == 0 && mode[3] == '\0') {
        gpio_set_function(pin, GPIO_FUNC_PWM);   /* 不 gpio_init：PWM 要的是复用功能 */
        cmd_out_printf(out, "GPIO %u = PWM（复用功能）", pin);
    } else {
        cmd_out_printf(out, "模式只能是 in / out / pwm，收到 \"%s\"", mode);
        return CMD_ERR_USAGE;
    }
    return CMD_OK;
}

/* gpio set <pin> <0|1> */
static int cmd_gpio_set(int argc, char *argv[], cmd_out_fn out) {
    if (argc != 2) return CMD_ERR_USAGE;

    uint pin;
    if (parse_pin(argv[0], &pin, out) != CMD_OK) return CMD_ERR_USAGE;

    uint32_t level;
    if (cmd_parse_u32(argv[1], &level) != CMD_OK || level > 1) {
        cmd_out_printf(out, "电平只能是 0 或 1，收到 \"%s\"", argv[1]);
        return CMD_ERR_USAGE;
    }

    gpio_put(pin, level != 0);
    cmd_out_printf(out, "GPIO %u <- %lu", pin, (unsigned long)level);
    return CMD_OK;
}

/* gpio get <pin> */
static int cmd_gpio_get(int argc, char *argv[], cmd_out_fn out) {
    if (argc != 1) return CMD_ERR_USAGE;

    uint pin;
    if (parse_pin(argv[0], &pin, out) != CMD_OK) return CMD_ERR_USAGE;

    bool level = gpio_get(pin);
    cmd_out_printf(out, "GPIO %u = %d（%s）", pin, level ? 1 : 0,
                   level ? (gpio_get_dir(pin) ? "输出" : "输入(高)") : "低");
    return CMD_OK;
}

/* gpio pwm <pin> <freq> <duty>   或   gpio pwm <pin> <duty>（freq 缺省 20 kHz）
 *
 * duty 是百分比 0..100。频率低到 wrap 装不下时，自动加时钟分频（误差会变大，
 * 但绝不写出 16 位寄存器的范围）。
 */
static int cmd_gpio_pwm(int argc, char *argv[], cmd_out_fn out) {
    if (argc != 2 && argc != 3) return CMD_ERR_USAGE;

    uint pin;
    if (parse_pin(argv[0], &pin, out) != CMD_OK) return CMD_ERR_USAGE;

    uint32_t freq = GPIO_DEFAULT_PWM_HZ;
    const char *duty_text;
    if (argc == 3) {
        if (cmd_parse_u32(argv[1], &freq) != CMD_OK || freq == 0) {
            cmd_out_printf(out, "频率必须是正整数（Hz），收到 \"%s\"", argv[1]);
            return CMD_ERR_USAGE;
        }
        duty_text = argv[2];
    } else {
        duty_text = argv[1];
    }

    uint32_t duty;
    if (cmd_parse_u32(duty_text, &duty) != CMD_OK || duty > 100) {
        cmd_out_printf(out, "占空比必须是 0..100（%%），收到 \"%s\"", duty_text);
        return CMD_ERR_USAGE;
    }

    gpio_set_function(pin, GPIO_FUNC_PWM);

    const uint slice = pwm_gpio_to_slice_num(pin);
    const uint channel = pwm_gpio_to_channel(pin);

    /* 一个周期要多少个 clk_sys 计数：分频 1 时直接算；超过 16 位就整数分频往下压 */
    const uint32_t sys_hz = clock_get_hz(clk_sys);
    uint32_t div = 1;
    uint64_t cycles = (uint64_t)sys_hz / freq;
    while (cycles > 65536u && div < 255u) {
        div++;
        cycles = (uint64_t)sys_hz / ((uint64_t)freq * div);
    }
    if (cycles == 0) cycles = 1;
    if (cycles > 65536u) cycles = 65536u;

    const uint16_t wrap = (uint16_t)(cycles - 1);
    const uint16_t level = (uint16_t)(((uint64_t)wrap * duty) / 100u);

    pwm_set_clkdiv_int_frac(slice, (uint8_t)div, 0);
    pwm_set_wrap(slice, wrap);
    pwm_set_chan_level(slice, channel, level);
    pwm_set_enabled(slice, true);

    cmd_out_printf(out, "GPIO %u PWM：%lu Hz（分频 %lu、wrap %u），占空比 %lu%%（level %u）",
                   pin, (unsigned long)freq, (unsigned long)div, wrap,
                   (unsigned long)duty, level);
    return CMD_OK;
}

static const cmd_entry s_gpio_entries[] = {
    { "gpio mode", NULL, "gpio mode <pin> <in|out|pwm>   设方向",              cmd_gpio_mode },
    { "gpio set",  NULL, "gpio set <pin> <0|1>          写电平（DRV8871 正反转）", cmd_gpio_set  },
    { "gpio get",  NULL, "gpio get <pin>                读电平",                cmd_gpio_get  },
    { "gpio pwm",  NULL, "gpio pwm <pin> <freq> <duty>  调速；freq 省缺=20 kHz，duty=0..100", cmd_gpio_pwm },
};

int mod_gpio_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_gpio_entries) / sizeof(s_gpio_entries[0]); i++) {
        if (cmd_register(&s_gpio_entries[i])) n++;
    }
    return n;
}
