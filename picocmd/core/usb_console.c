/* Picocmd —— 串口控制台：一行一条命令，全程非阻塞
 *
 * 铁律（照 backdoor_only.c 的写法，不自己发明）：
 *   · 只用 getchar_timeout_us(0) 轮询，**绝不阻塞等输入**；
 *   · B / R 这类会立刻重启的命令，先把输出冲干净再走。
 *
 * 与旧后门的一个差别（有意为之）：单字符救砖命令 ? B R S X
 *   **不需要回车**，缓冲区为空时收到就立刻执行 —— 这样老的
 *   "发一个 B 就走" 的脚本/烧写流程完全不受影响 ✓；
 *   而多词命令（`sys info`）照旧要按回车。
 *   小写 s 开头不会误触，因为救砖命令只认**大写**。
 */
#include <stdio.h>

#include "pico/stdlib.h"

#include "cmd_registry.h"

static char s_line[CMD_LINE_MAX];
static int  s_len = 0;
static bool s_overflow = false;

/* 输出回调：注册表与各 handler 都走这里，换行统一加在这里 */
static void console_out(const char *line) {
    printf("%s\n", line);
}

/* 老的单字符救砖命令（大写，只有它们允许"不带回车"） */
static bool is_brick_guard(int c) {
    return c == '?' || c == 'B' || c == 'R' || c == 'S' || c == 'X';
}

static void run_line(void) {
    s_line[s_len] = '\0';
    int len = s_len;
    s_len = 0;
    s_overflow = false;

    printf("\r\n");
    if (len > 0) {
        (void)cmd_exec(s_line, console_out);
    }
    fflush(stdout);
}

void picocmd_console_poll(void) {
    int c = getchar_timeout_us(0);

    if (c == PICO_ERROR_TIMEOUT) {
        tight_loop_contents();      /* 空转一下，别把 USB 当忙轮询 */
        return;
    }

    if (c == '\r' || c == '\n') {
        run_line();
        return;
    }

    /* 退格：只删已输入的字符，退到行首就停 */
    if (c == 0x08 || c == 0x7F) {
        if (s_len > 0) {
            s_len--;
            printf("\b \b");
            fflush(stdout);
        }
        return;
    }

    /* 单字符救砖命令：缓冲区为空 + 大写 ⇒ 立刻执行，不用回车 */
    if (s_len == 0 && is_brick_guard(c)) {
        char one[2];
        one[0] = (char)c;
        one[1] = '\0';
        printf("\r\n");
        (void)cmd_exec(one, console_out);
        fflush(stdout);
        return;
    }

    if (s_len >= CMD_LINE_MAX - 1) {
        if (!s_overflow) {
            s_overflow = true;
            printf("\r\n[行太长，已丢弃；请按回车清空]\r\n");
            fflush(stdout);
        }
        return;
    }

    s_line[s_len] = (char)c;
    s_len++;
    printf("%c", c);        /* 回显，人眼可见 */
    fflush(stdout);
}
