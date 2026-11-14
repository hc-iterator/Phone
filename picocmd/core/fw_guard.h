/* Picocmd —— fw_guard.h：固件约束的纯逻辑接口（上电空闲 + 看门狗关闭的二次确认）
 *
 * 这个头文件刻意不包含任何 pico-sdk 头 —— 它要能被 PC 上的 MSVC 编进去跑
 * （tests/host_test.c 第 11 组）。硬件那一半在 cmds/cmd_wdt.c。
 */
#ifndef PICOCMD_FW_GUARD_H
#define PICOCMD_FW_GUARD_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* 看门狗默认超时：8 秒。
 * 注意这不是随便挑的数：LOAD 是 24 位、RP2350 计数 2 MHz ⇒ 上限 8388 ms，
 * 8 秒正好贴着上限（16,000,000 tick < 0xFFFFFF = 16,777,215）。 */
#define FW_WDT_DEFAULT_SEC      8

/* "关闭看门狗"二次确认的窗口：第一条登记，60 秒内第二条才执行 */
#define FW_WDT_OFF_WINDOW_S     60

/* ── ① 上电空闲 ─────────────────────────────────────────────────── */
void fw_guard_reset(void);      /* 回到"刚上电"（只有测试会调） */
bool fw_guard_idle(void);       /* true = 还没收到过任何命令 */
/* 收到一条命令；返回 true 表示这是第一条（刚从空闲转为活跃） */
bool fw_guard_touch(void);

/* ── ② 看门狗关闭的二次确认 ─────────────────────────────────────── */
/* 登记"想关"的意图（覆盖旧的并重新计时） */
bool fw_wdt_off_request(uint32_t now_s);
/* 待确认剩余秒数；没有 pending 或已过期返回 -1（过期会被顺手清掉） */
int  fw_wdt_off_pending_left(uint32_t now_s);
/* 二次确认：成功才允许真关（消费掉 pending） */
bool fw_wdt_off_confirm(uint32_t now_s);

#ifdef __cplusplus
}
#endif

#endif /* PICOCMD_FW_GUARD_H */
