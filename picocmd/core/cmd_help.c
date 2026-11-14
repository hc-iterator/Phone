/* Picocmd —— help / ?（**完全由注册表生成**，一行帮助文本都不手写）
 *
 * 为什么从 cmd_sys.c 搬到 core：它只依赖注册表，不碰任何硬件。
 * 放在 core 里就能在 PC 上跑主机测试，验证"帮助确实是表生成的"——
 * 而不是靠肉眼看几行字对不对。
 *
 * 设计文档第二节第 4 条：`?` 的帮助由表自动生成。
 */
#include <stdio.h>

#include "cmd_registry.h"

static int cmd_help(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    if (out == NULL) return CMD_OK;

    char buf[96];

    snprintf(buf, sizeof(buf), "已注册命令 %d / %d（? 与 help 是同一条）",
             cmd_count(), CMD_MAX_COUNT);
    out(buf);

    for (int i = 0; i < cmd_count(); i++) {
        const cmd_entry *e = cmd_at(i);
        if (e == NULL) continue;

        bool has_alias = (e->alias != NULL && e->alias[0] != '\0');
        if (has_alias) {
            snprintf(buf, sizeof(buf), "  %-14s [别名 %-1s]  —— %s",
                     e->name, e->alias, (e->help != NULL) ? e->help : "");
        } else {
            snprintf(buf, sizeof(buf), "  %-14s        —— %s",
                     e->name, (e->help != NULL) ? e->help : "");
        }
        out(buf);
    }
    return CMD_OK;
}

static const cmd_entry s_help_entries[] = {
    /* 名字固定两个词都行："help" 与 "?" 是同一条命令的两个入口 */
    { "help", "?", "列出所有已注册命令（本表自动生成，不手写）", cmd_help },
};

/* 返回注册成功的条数（0 或 1），好让 main 打印总数。 */
int mod_help_init(void) {
    int n = 0;
    for (size_t i = 0; i < sizeof(s_help_entries) / sizeof(s_help_entries[0]); i++) {
        if (cmd_register(&s_help_entries[i])) n++;
    }
    return n;
}
