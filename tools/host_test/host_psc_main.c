// host_psc_main.c —— psc 命令行分发器的主机侧自检
//
// 目的：把手稿纸1「一、命令行」里最容易写错的三件事在 PC 上钉死 ——
//   1. 分词（空格 / 引号 / 空行）
//   2. 查表与错误提示（未知命令、参数不足）
//   3. 权限判定（应用不能调内核级命令）
//
// 判据：全部用例通过 ⇒ 打印 SELFTEST-OK 并返回 0。
// 这是【主机侧】结论：证明逻辑对，不证明板子对。
//
#include "psc_command.hpp"

#include <stdio.h>
#include <string.h>

static int g_pass = 0;
static int g_fail = 0;

static void expect_int(const char *what, int got, int want) {
    if (got == want) { g_pass++; return; }
    g_fail++;
    printf("  FAIL %-42s got=%d want=%d\n", what, got, want);
}

static void expect_err_has(const char *what, const char *needle) {
    const char *e = psc_last_error();
    if (e && strstr(e, needle)) { g_pass++; return; }
    g_fail++;
    printf("  FAIL %-42s err=\"%s\" 期望含 \"%s\"\n", what, e ? e : "(null)", needle);
}

// 一个内核级命令，用来验证权限拦截
static const char *cmd_shutdown(int argc, const char *const *argv) {
    (void)argc; (void)argv;
    return nullptr;
}

int main(void) {
    printf("== psc command selftest ==\n");

    // ── 1. 注册 ──
    int n = psc_register_builtins();
    expect_int("register_builtins 返回条数", n, 6);
    expect_int("commands 计数", psc_command_count(), 6);

    // 重复注册应被拒（重名）
    expect_int("重复注册被拒",
               psc_addcmd("dir", cmd_shutdown, "dup", PSC_PERM_APP) ? 1 : 0, 0);

    // 非法名应被拒
    expect_int("非法名(空) 被拒",
               psc_addcmd("", cmd_shutdown, "x", PSC_PERM_APP) ? 1 : 0, 0);
    expect_int("非法名(大写) 被拒",
               psc_addcmd("Dir", cmd_shutdown, "x", PSC_PERM_APP) ? 1 : 0, 0);

    // ── 2. 空行 ──
    expect_int("空串", psc_command("", PSC_PERM_APP), -1);
    expect_int("纯空白", psc_command("   \t ", PSC_PERM_APP), -1);

    // ── 3. 未知命令 ──
    expect_int("未知命令", psc_command("nope", PSC_PERM_APP), -2);
    expect_err_has("未知命令提示", "unknown command");

    // ── 4. 内建命令（都是桩，返回非空文本 ⇒ 被记成 -5）──
    expect_int("dir 桩", psc_command("dir", PSC_PERM_APP), -5);
    expect_err_has("dir 提示", "桩");

    expect_int("cd 无参", psc_command("cd", PSC_PERM_APP), -5);
    expect_err_has("cd usage", "usage: cd");

    expect_int("gpio 无参", psc_command("gpio", PSC_PERM_APP), -5);
    expect_err_has("gpio usage", "usage: gpio");

    expect_int("gpio get 25", psc_command("gpio get 25", PSC_PERM_APP), -5);
    expect_err_has("gpio get 桩", "gpio get");

    expect_int("gpio set 25 out", psc_command("gpio set 25 out", PSC_PERM_APP), -5);
    expect_err_has("gpio set 桩", "gpio set");

    expect_int("gpio set 参数不足", psc_command("gpio set 25", PSC_PERM_APP), -5);
    expect_err_has("gpio set usage", "usage: gpio set");

    expect_int("gpio 未知子命令", psc_command("gpio fly 1", PSC_PERM_APP), -5);
    expect_err_has("gpio 子命令提示", "unknown subcommand");

    expect_int("asksrc 参数不足", psc_command("asksrc", PSC_PERM_APP), -5);
    expect_err_has("asksrc usage", "usage: asksrc");

    // ── 5. 引号分词 ──
    {
        static char buf[PSC_MAX_LINE];
        const char *argv[PSC_MAX_ARGS];
        int argc = psc_split("gpio set \"a b\" c", buf, sizeof(buf), argv, PSC_MAX_ARGS);
        expect_int("引号分词 argc", argc, 4);
        if (argc == 4) {
            expect_int("第 3 段是 a b", strcmp(argv[2], "a b") == 0 ? 1 : 0, 1);
        }
    }

    // ── 6. 权限 ──
    psc_addcmd("shutdown", cmd_shutdown, "shutdown   关机", PSC_PERM_KERNEL);
    expect_int("APP 调 KERNEL 命令被拒", psc_command("shutdown", PSC_PERM_APP), -4);
    expect_err_has("权限提示", "permission denied");
    expect_int("KERNEL 调 KERNEL 命令放行", psc_command("shutdown", PSC_PERM_KERNEL), 0);

    // ── 7. help 能列出全部 ──
    {
        static char out[1024];
        int len = psc_help(out, sizeof(out));
        int lines = 0;
        for (const char *p = out; *p; ++p) if (*p == '\n') lines++;
        printf("  help 输出 %d 字节 / %d 行\n", len, lines);
        expect_int("help 行数 = 命令数", lines, psc_command_count());
        if (strstr(out, "gpio") == nullptr) { g_fail++; printf("  FAIL help 里没有 gpio\n"); }
        else g_pass++;
    }

    printf("== %d passed, %d failed ==\n", g_pass, g_fail);
    if (g_fail == 0) { printf("SELFTEST-OK\n"); return 0; }
    printf("SELFTEST-FAIL\n");
    return 1;
}
