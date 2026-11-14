/* Picocmd —— cmd_wdt.h：看门狗的对外接口（给 main 和长任务模块用）
 *
 * 为什么单独一个头：看门狗是"框架级"的东西 —— main 上电要起它、主循环每轮要喂它、
 * 长任务（i2c scan / mem R 之类）中途也要喂。这些调用方都不该去碰 watchdog_hw 寄存器。
 */
#ifndef PICOCMD_CMD_WDT_H
#define PICOCMD_CMD_WDT_H

#ifdef __cplusplus
extern "C" {
#endif

/* 上电即起（默认 FW_WDT_DEFAULT_SEC = 8 秒）。main 在初始化完串口后立刻调。 */
void mod_wdt_boot(void);

/* 喂狗。主循环每轮调一次；长任务在自己循环里额外调（不许长于 8 秒不喂）。 */
void mod_wdt_feed(void);

/* 注册 sys watchdog / sys wdt 命令 */
int  mod_wdt_init(void);

#ifdef __cplusplus
}
#endif

#endif /* PICOCMD_CMD_WDT_H */
