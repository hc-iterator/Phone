/* Picocmd —— 主程序
 *
 * 固件约束（用户 2026-11-12 定，见设计文档"固件约束"一节）：
 *
 *   ① 上电不运行：启动只初始化串口 + 看门狗，然后进空闲等待。
 *      收到第一条串口命令之前，**不初始化任何外设、不跑任何测试、不驱动任何引脚**。
 *      等待期间 `?` 照常可用 —— 命令表在注册阶段就建好了，"列表"不属于"业务"。
 *      判定逻辑在 core/fw_guard.c（纯逻辑，主机可测）；本文件只负责调用它。
 *
 *   ② 看门狗：默认 8 秒，上电即开，**主循环每轮喂一次**。
 *      长任务（i2c scan / mem R 这种循环）在自己循环里额外喂（cmds/cmd_wdt.h）。
 *
 * 目录对应关系：
 *   core/   注册表 + 切词 + 串口控制台 + 固件约束的纯逻辑（fw_guard）
 *   cmds/   各命令模块（sys / gpio / mem / bp / wdt / i2c / adc）
 *   board/  板级差异（2350 / 2040 各一份）
 */
#include <stdio.h>

#include "pico/stdlib.h"

#include "cmd_registry.h"
#include "cmd_wdt.h"
#include "fw_guard.h"
#include "board.h"

/* 其它模块的入口（模块自己的 .c 里定义） */
int  mod_sys_init(void);          /* cmds/cmd_sys.c：sys 模块，必须第一个 */
int  mod_help_init(void);         /* core/cmd_help.c：help / ?（表自动生成，主机可测） */
int  mod_gpio_init(void);         /* cmds/cmd_gpio.c：mode / set / get / pwm */
int  mod_mem_init(void);          /* cmds/cmd_mem.c：mem R / mem W */
int  mod_bp_init(void);           /* cmds/cmd_bp.c：bp sw / bp hw */
int  mod_i2c_init(void);          /* cmds/cmd_i2c.c：i2c scan / read / write */
int  mod_adc_init(void);          /* cmds/cmd_adc.c：adc read <ch> */
int  mod_psram_init(void);        /* cmds/cmd_psram.c：psram info / test */
void picocmd_console_poll(void);  /* core/usb_console.c：非阻塞读一行 */

int main(void) {
    stdio_init_all();

    /* 看门狗尽早开：从这一刻起，主循环卡住超过 8 秒就复位，而不是挂着不动。
     * 放在注册模块之前是有意的 —— 注册本身也是代码，也可能死。 */
    mod_wdt_boot();
    fw_guard_reset();   /* 刚上电：还在空闲等待 */

    /* 等 USB 枚举一小会儿，别让开机那几行掉进虚空（2 s 封顶；期间照常喂狗） */
    for (int i = 0; i < 20 && !stdio_usb_connected(); i++) {
        mod_wdt_feed();
        sleep_ms(100);
    }
    sleep_ms(100);
    mod_wdt_feed();

    printf("\n=== picocmd 0.3 / %s ===\n", board_name());
    printf("[空闲] 上电不运行：只初始化了串口与看门狗（%d 秒），没做任何业务\n", FW_WDT_DEFAULT_SEC);
    printf("       发任意命令即离开空闲；? 看命令表（列表本身不需要唤醒）\n");
    printf("一句话一件事；单字符 B / R / S / X / ? 不用回车（老后门脚本照旧能用）\n");
    fflush(stdout);

    /* sys 第一个注册，不依赖任何外设 —— 板子哑了也靠这条路救回来 */
    int n = mod_sys_init();
    printf("[picocmd] sys 模块注册了 %d 条；现在共 %d / %d 条\n",
           n, cmd_count(), CMD_MAX_COUNT);

    /* 其余模块：只建命令表（不初始化外设）；任何一个注册失败都不影响已有命令 */
    const struct {
        const char *label;
        int (*init)(void);
    } modules[] = {
        { "help", mod_help_init },
        { "gpio", mod_gpio_init },
        { "mem",  mod_mem_init  },
        { "bp",   mod_bp_init   },
        { "wdt",  mod_wdt_init  },
        { "i2c",  mod_i2c_init  },
        { "adc",  mod_adc_init  },
        { "psram", mod_psram_init },
    };
    for (size_t i = 0; i < sizeof(modules) / sizeof(modules[0]); i++) {
        const int added = modules[i].init();
        printf("[picocmd] %-4s 命令表 +%d 条（累计 %d / %d）\n",
               modules[i].label, added, cmd_count(), CMD_MAX_COUNT);
    }
    printf("[picocmd] 命令表就绪，进空闲等待（看门狗 %d 秒，主循环每轮喂）\n",
           FW_WDT_DEFAULT_SEC);
    fflush(stdout);

    for (;;) {
        mod_wdt_feed();          /* ② 主循环每轮喂狗 */
        picocmd_console_poll();  /* ① 空闲期只在这里等命令 */
    }
}
