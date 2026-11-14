// psc_builtin.cpp —— 手稿纸1「一、命令行」里点名的内建命令
//
// 现在全是【桩】：只做参数校验和权限标注，真正的动作等 SD/FatFS、资源登记表接上。
// 这样做的理由和 kernel_res 一样：先让表立起来，再往里填实现。
//
// 手稿原文点名的命令：dir / open / cd / gpio get/set N (mode) / asksrc / relsrc
// 这里先落 6 条，够验证分发器 + 错误提示 + 权限判定三件事。
//
#include "psc_command.hpp"

#include <string.h>

// ── help ────────────────────────────────────────────────────────────────────
static char g_help_buf[1024];

static const char *cmd_help(int argc, const char *const *argv) {
    (void)argc; (void)argv;
    // help 的处理函数拿不到输出缓冲，所以借用 psc_command 的错误通道回传：
    // 返回非空 ⇒ 被记成 error。这对 help 语义不对，所以 help 自己不返回文本，
    // 由测试/调用方改用 psc_help()。这里只做占位说明。
    psc_help(g_help_buf, sizeof(g_help_buf));
    return nullptr;   // 成功；想看内容请调 psc_help()
}

// ── dir ─────────────────────────────────────────────────────────────────────
static const char *cmd_dir(int argc, const char *const *argv) {
    (void)argc; (void)argv;
    return "dir: 桩实现（SD/FatFS 未接）";
}

// ── cd <path> ───────────────────────────────────────────────────────────────
static const char *cmd_cd(int argc, const char *const *argv) {
    if (argc < 1) return "usage: cd <path>";
    (void)argv;
    return "cd: 桩实现（工作目录未接）";
}

// ── gpio get N | gpio set N <mode> ──────────────────────────────────────────
//
// 这一条是手稿里唯一带"子命令 + 参数个数可变"的例子，最值得先做对。
static const char *cmd_gpio(int argc, const char *const *argv) {
    if (argc < 2) return "usage: gpio get <pin> | gpio set <pin> <mode>";

    if (strcmp(argv[0], "get") == 0) {
        if (argc != 2) return "usage: gpio get <pin>";
        // TODO: 接 kernel_res 的 GPIO 账本 + SDK gpio_get
        return "gpio get: 桩实现（账本未接）";
    }
    if (strcmp(argv[0], "set") == 0) {
        if (argc != 3) return "usage: gpio set <pin> <mode>";
        // TODO: 先查 kres_gpio_claim，再调 gpio_set_function
        return "gpio set: 桩实现（账本未接）";
    }
    return "gpio: unknown subcommand (expect get|set)";
}

// ── asksrc <kind> <id> ──────────────────────────────────────────────────────
//
// 手稿：「向系统要权限 → 系统弹窗 → 是否放权」。现在是申请资源，权限留钩子。
static const char *cmd_asksrc(int argc, const char *const *argv) {
    if (argc != 2) return "usage: asksrc <kind> <id>";
    (void)argv;
    return "asksrc: 桩实现（kernel_res 未接）";
}

// ── relsrc <kind> <id> ──────────────────────────────────────────────────────
static const char *cmd_relsrc(int argc, const char *const *argv) {
    if (argc != 2) return "usage: relsrc <kind> <id>";
    (void)argv;
    return "relsrc: 桩实现（kernel_res 未接）";
}

// ── 注册入口 ────────────────────────────────────────────────────────────────
//
// 返回成功注册的条数。幂等：重复调用时重名会被 psc_addcmd 拒掉。
int psc_register_builtins(void) {
    int n = 0;
    n += psc_addcmd("help",   cmd_help,   "help                      列出所有命令",        PSC_PERM_APP) ? 1 : 0;
    n += psc_addcmd("dir",    cmd_dir,    "dir                       列目录",              PSC_PERM_APP) ? 1 : 0;
    n += psc_addcmd("cd",     cmd_cd,     "cd <path>                 切换目录",            PSC_PERM_APP) ? 1 : 0;
    n += psc_addcmd("gpio",   cmd_gpio,   "gpio get <pin> | gpio set <pin> <mode>   GPIO", PSC_PERM_APP) ? 1 : 0;
    n += psc_addcmd("asksrc", cmd_asksrc, "asksrc <kind> <id>        申请资源",          PSC_PERM_APP) ? 1 : 0;
    n += psc_addcmd("relsrc", cmd_relsrc, "relsrc <kind> <id>        释放资源",          PSC_PERM_APP) ? 1 : 0;
    return n;
}
