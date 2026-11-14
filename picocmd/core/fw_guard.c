/* Picocmd —— 固件约束的"纯逻辑"部分（不碰硬件，主机可测）
 *
 * 两条固件约束（用户 2026-11-12 定，见设计文档"固件约束"一节）：
 *
 *   ① 上电不运行：启动只初始化串口 + 看门狗，进空闲等待；收到第一条串口命令之前
 *      不做任何业务（不初始化外设、不跑测试、不驱动任何引脚）。等待期间 `?` 照常可用。
 *      → 本文件只回答一个问题：`fw_guard_idle()` 是真还是假。
 *
 *   ② 看门狗默认 8 秒、主循环每轮喂；`sys watchdog off` 必须**二次确认**才真关
 *      （第一次只登记意图，60 秒内再确认一次才执行；超时自动作废）。
 *      → 本文件维护这个"待确认"状态机，用调用方给的 now_s 计时，
 *        所以在 PC 上可以用假时间把"过期/重来/覆盖"全测一遍。
 *
 * 之所以把这两件事做成纯逻辑：它们都是"决策"，与 GPIO/定时器无关。
 * 硬件动作（真去写 watchdog_hw）留在 cmds/cmd_wdt.c，主机测试只测决策。
 */
#include "fw_guard.h"

static bool     s_touched;          /* 是否已经收到过命令 */
static bool     s_off_pending;      /* 有没有"想关看门狗"的待确认意图 */
static uint32_t s_off_deadline_s;   /* 待确认意图的截止时刻（秒） */

void fw_guard_reset(void) {
    s_touched = false;
    s_off_pending = false;
    s_off_deadline_s = 0;
}

bool fw_guard_idle(void) {
    return !s_touched;
}

/* 收到一条命令（控制台在切词成功后调用）。
 * 返回 true 表示"这是第一条命令，刚刚离开空闲"——调用方据此打一行提示。 */
bool fw_guard_touch(void) {
    if (s_touched) return false;
    s_touched = true;
    return true;
}

/* 登记"关闭看门狗"的意图；已有的被覆盖并重新计时（只可能有一个 pending）。 */
bool fw_wdt_off_request(uint32_t now_s) {
    s_off_pending = true;
    s_off_deadline_s = now_s + FW_WDT_OFF_WINDOW_S;
    return true;
}

/* 待确认意图还剩几秒；没有 pending 或已过期都返回 -1。
 * 过期的 pending 会在这里被顺手清掉（惰性过期，不需要定时器）。 */
int fw_wdt_off_pending_left(uint32_t now_s) {
    if (!s_off_pending) return -1;
    const int32_t left = (int32_t)(s_off_deadline_s - now_s);
    if (left <= 0) {
        s_off_pending = false;
        return -1;
    }
    return (int)left;
}

/* 二次确认：只有存在未过期的 pending 才返回 true，并把它消费掉。
 * 没有 pending / 已过期 ⇒ false（调用方回 E_CONFIRM 之类的错误，绝不能关）。 */
bool fw_wdt_off_confirm(uint32_t now_s) {
    if (fw_wdt_off_pending_left(now_s) < 0) {
        s_off_pending = false;
        return false;
    }
    s_off_pending = false;
    return true;
}
