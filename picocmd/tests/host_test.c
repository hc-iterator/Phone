/* Picocmd —— 主机侧单元测试（不需要板子、不需要 pico-sdk）
 *
 * 为什么要有它：板子不在手上，但"注册表 / 解析器 / help 生成"这三样
 * 与硬件毫无关系，完全可以在 PC 上验。这是本项目"没板子也要推进"的落点。
 *
 * 覆盖：
 *   ① 注册、重复注册拒绝、表满（32）
 *   ② 查找：别名（? S）、多词名字、最长匹配（bp sw vs bp sw clear）
 *   ③ 参数切分：argc / argv 正确
 *   ④ 非法命令、空行、大小写不敏感、前缀不误命中
 *   ⑤ 用法错误时自动打印 "用法: …"
 *   ⑥ help 由表自动生成（名字、别名、帮助文本都在）
 *   ⑦ 纯逻辑工具：cmd_parse_u32、cmd_hexdump_line（含缓冲区很小时的边界）
 *
 * 编法见 tests/run_host_test.cmd（MSVC /W3 /utf-8）；退出码 0 = 全过，
 * 且末尾打印 HOST_TEST=PASS / HOST_TEST=FAIL 供脚本判定。
 */
#include <stdio.h>
#include <string.h>

#include "cmd_registry.h"
#include "cmd_pat.h"
#include "fw_guard.h"

/* ── 极简测试框架 ─────────────────────────────────────────────────── */
static int g_failures = 0;
static int g_checks = 0;

static void check(const char *label, int condition) {
    g_checks++;
    if (condition) {
        printf("  [ok]   %s\n", label);
    } else {
        g_failures++;
        printf("  [FAIL] %s\n", label);
    }
}

/* ── 输出收集器：把 handler 打出来的每一行存起来 ───────────────────── */
#define OUT_MAX_LINES 64
#define OUT_MAX_WIDTH 128

static char g_out[OUT_MAX_LINES][OUT_MAX_WIDTH];
static int  g_out_count = 0;

static void out_collect(const char *line) {
    if (g_out_count >= OUT_MAX_LINES) return;
    snprintf(g_out[g_out_count], OUT_MAX_WIDTH, "%s", line != NULL ? line : "");
    g_out_count++;
}

static void out_reset(void) {
    g_out_count = 0;
}

static int out_contains(const char *needle) {
    for (int i = 0; i < g_out_count; i++) {
        if (strstr(g_out[i], needle) != NULL) return 1;
    }
    return 0;
}

/* ── 被测命令的假 handler ─────────────────────────────────────────── */
static int g_last_argc = -1;
static char g_last_argv[8][32];
static int g_echo_calls = 0;
static int g_usage_calls = 0;
static int g_noop_calls = 0;

static int handler_echo(int argc, char *argv[], cmd_out_fn out) {
    g_echo_calls++;
    g_last_argc = argc;
    for (int i = 0; i < argc && i < 8; i++) {
        snprintf(g_last_argv[i], sizeof(g_last_argv[i]), "%s", argv[i]);
    }
    cmd_out_printf(out, "echo argc=%d", argc);
    return CMD_OK;
}

static int handler_usage(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    (void)out;
    g_usage_calls++;
    return CMD_ERR_USAGE;
}

static int handler_noop(int argc, char *argv[], cmd_out_fn out) {
    (void)argc;
    (void)argv;
    (void)out;
    g_noop_calls++;
    return CMD_OK;
}

/* ── 注册用的静态表（不用复合字面量：MSVC 的 C 模式对它最挑剔）────── */
static const cmd_entry k_demo_entries[] = {
    { "sys info",    "S",  "假状态",      handler_echo  },
    { "gpio set",    NULL, "假写电平",    handler_echo  },
    { "bp sw",       NULL, "假软件断点",  handler_echo  },
    { "bp sw clear", NULL, "假撤断点",    handler_echo  },
    { "help",        "?",  "假帮助",      handler_noop  },
};
#define DEMO_COUNT ((int)(sizeof(k_demo_entries) / sizeof(k_demo_entries[0])))

static void register_fixture(void) {
    cmd_reset();
    for (int i = 0; i < DEMO_COUNT; i++) cmd_register(&k_demo_entries[i]);
}

/* 表满测试用：名字要活得比注册调用长，所以放静态数组自己造 */
static char      g_fill_names[CMD_MAX_COUNT + 8][16];
static cmd_entry g_fill_entries[CMD_MAX_COUNT + 8];

static int exec_line(const char *text) {
    char buffer[CMD_LINE_MAX];
    snprintf(buffer, sizeof(buffer), "%s", text);
    return cmd_exec(buffer, out_collect);
}

/* ── 第四轮新增：参数规格的测试夹具 ────────────────────────────────
 * 这里故意用"声明了 args 的命令"，验的是注册表那条新链路：
 * cmd_exec → cmd_check_args → 合法才调 handler / 不合法统一报用法。
 */
static int g_arg_calls = 0;
static int g_arg_argc = -1;

static int handler_args_ok(int argc, char *argv[], cmd_out_fn out) {
    (void)argv;
    (void)out;
    g_arg_calls++;
    g_arg_argc = argc;
    return CMD_OK;
}

static const cmd_arg_list k_list_none = { NULL, 0, 0, 0 };

static const cmd_arg_spec k_spec_int_1_3[1] = { { CMD_ARG_INT, 1, 3, NULL } };
static const cmd_arg_list k_list_int_1_3 = { k_spec_int_1_3, 1, 1, 1 };

static const char *const k_words_onoff[] = { "on", "off", NULL };
static const cmd_arg_spec k_spec_enum[1] = { { CMD_ARG_ENUM, 0, 0, k_words_onoff } };
static const cmd_arg_list k_list_enum = { k_spec_enum, 1, 1, 1 };

/* 可变参数：前 3 项各按自己的规格，第 4 项起沿用最后一项（字节 0x00..0xFF） */
static const cmd_arg_spec k_spec_tail[3] = {
    { CMD_ARG_HEX, 0x08, 0x77, NULL },
    { CMD_ARG_HEX, 0x00, 0xFF, NULL },
    { CMD_ARG_HEX, 0x00, 0xFF, NULL },
};
static const cmd_arg_list k_list_tail = { k_spec_tail, 3, 3, 6 };

static const cmd_entry k_arg_fixture[] = {
    { "t int",   NULL, "整数 1~3",           handler_args_ok, &k_list_int_1_3 },
    { "t onoff", NULL, "on 或 off",          handler_args_ok, &k_list_enum    },
    { "t many",  NULL, "3~6 个十六进制",     handler_args_ok, &k_list_tail    },
    { "t none",  NULL, "不带参数",           handler_args_ok, &k_list_none    },
};
#define ARG_FIXTURE_COUNT ((int)(sizeof(k_arg_fixture) / sizeof(k_arg_fixture[0])))

static void register_arg_fixture(void) {
    cmd_reset();
    for (int i = 0; i < ARG_FIXTURE_COUNT; i++) cmd_register(&k_arg_fixture[i]);
}

int main(void) {
    printf("== picocmd 主机测试（注册表 + 解析器 + help）==\n");
    printf("CMD_MAX_COUNT = %d, CMD_LINE_MAX = %d\n\n", CMD_MAX_COUNT, CMD_LINE_MAX);

    /* ① 注册与重复 */
    printf("[1] 注册 / 重复注册 / 表满\n");
    {
        register_fixture();
        check("5 条假命令都注册上了", cmd_count() == DEMO_COUNT);

        cmd_entry dup_name = { "gpio set", NULL, "x", handler_noop };
        cmd_entry dup_alias = { "other", "S", "x", handler_noop };
        cmd_entry alias_clash = { "help2", "?", "x", handler_noop };
        cmd_entry empty_name = { "", NULL, "x", handler_noop };
        cmd_entry null_fn = { "nofn", NULL, "x", NULL };

        check("重复名字被拒", cmd_register(&dup_name) == false);
        check("别名撞别人别名被拒（S 已占用）", cmd_register(&dup_alias) == false);
        check("名字撞别人别名被拒（? 已占用）", cmd_register(&alias_clash) == false);
        check("空名字被拒", cmd_register(&empty_name) == false);
        check("空 fn 被拒", cmd_register(&null_fn) == false);
        check("被拒之后条数没变", cmd_count() == DEMO_COUNT);

        cmd_reset();
        int registered = 0;
        for (int i = 0; i < CMD_MAX_COUNT + 8; i++) {
            snprintf(g_fill_names[i], sizeof(g_fill_names[i]), "cmd%d", i);
            g_fill_entries[i].name = g_fill_names[i];
            g_fill_entries[i].alias = NULL;
            g_fill_entries[i].help = "填充用";
            g_fill_entries[i].fn = handler_noop;
            if (cmd_register(&g_fill_entries[i])) registered++;
        }
        check("表满后停止接收（正好 32 条）",
              registered == CMD_MAX_COUNT && cmd_count() == CMD_MAX_COUNT);
    }

    /* ② 查找 */
    printf("\n[2] 查找：别名 / 多词名字 / 最长匹配\n");
    {
        register_fixture();
        out_reset();
        g_last_argc = -1;
        check("别名 S 命中 sys info", exec_line("S") == CMD_OK && g_last_argc == 0);

        out_reset();
        check("多词名字 sys info 命中", exec_line("sys info") == CMD_OK);

        out_reset();
        g_last_argc = -1;
        check("最长匹配：bp sw clear 走 3 词那条",
              exec_line("bp sw clear 0x20000000") == CMD_OK && g_last_argc == 1);

        out_reset();
        g_last_argc = -1;
        check("bp sw 走 2 词那条",
              exec_line("bp sw 0x20000000") == CMD_OK && g_last_argc == 1);
        check("bp sw 的 argv[0] 是地址", strcmp(g_last_argv[0], "0x20000000") == 0);

        out_reset();
        check("? 与 help 是同一条命令",
              exec_line("?") == CMD_OK && exec_line("help") == CMD_OK);
    }

    /* ③ 参数切分 */
    printf("\n[3] 参数切分\n");
    {
        register_fixture();
        out_reset();
        exec_line("gpio set 15 1");
        check("argc=2", g_last_argc == 2);
        check("argv[0]=15", strcmp(g_last_argv[0], "15") == 0);
        check("argv[1]=1", strcmp(g_last_argv[1], "1") == 0);
        check("命令名本身不进 argv", strcmp(g_last_argv[0], "gpio") != 0);

        out_reset();
        exec_line("   gpio    set   15    1   ");
        check("多余空白被吞掉", g_last_argc == 2 && strcmp(g_last_argv[1], "1") == 0);
    }

    /* ④ 非法命令 / 空行 / 大小写 */
    printf("\n[4] 非法命令 / 空行 / 大小写 / 前缀\n");
    {
        register_fixture();
        out_reset();
        check("未知命令返回 CMD_ERR_UNKNOWN", exec_line("nosuchcmd") == CMD_ERR_UNKNOWN);
        check("未知命令有提示", out_contains("未找到这条命令"));

        out_reset();
        check("空行返回 CMD_ERR_EMPTY", exec_line("   ") == CMD_ERR_EMPTY);

        out_reset();
        check("大小写不敏感（Sys Info）", exec_line("Sys Info") == CMD_OK);

        out_reset();
        check("小写别名 s 也能命中 S", exec_line("s") == CMD_OK);

        out_reset();
        check("前缀不误命中（sys 不是 sys info）", exec_line("sys") == CMD_ERR_UNKNOWN);
    }

    /* ⑤ 用法错误 */
    printf("\n[5] 用法错误自动打印 用法:\n");
    {
        static const cmd_entry k_demo = { "demo", NULL, "示范命令", handler_usage };
        cmd_reset();
        cmd_register(&k_demo);
        out_reset();
        const int rc = exec_line("demo");
        check("handler 返回 CMD_ERR_USAGE", rc == CMD_ERR_USAGE);
        check("handler 被调用一次", g_usage_calls == 1);
        check("自动打印了 \"用法:\"", out_contains("用法:"));
        check("用法里带命令名", out_contains("demo"));
    }

    /* ⑥ help 自动生成 */
    printf("\n[6] help 由表自动生成\n");
    {
        static const cmd_entry k_help_fixture[] = {
            { "sys info", "S", "主状态",  handler_noop },
            { "gpio set", NULL, "写电平", handler_noop },
        };
        cmd_reset();
        for (int i = 0; i < 2; i++) cmd_register(&k_help_fixture[i]);
        mod_help_init();
        check("help 自己也注册上了", cmd_count() == 3);

        out_reset();
        exec_line("?");
        check("help 里有 sys info", out_contains("sys info"));
        check("help 里有 gpio set", out_contains("gpio set"));
        check("help 里有它自己 help", out_contains("help"));
        check("help 里显示别名 S", out_contains("[别名 S]"));
        check("help 里有帮助文本", out_contains("主状态"));
        check("help 第一行给出总数", out_contains("已注册命令 3 / 32"));

        cmd_reset();
        register_fixture();
        const int before = cmd_count();
        check("已有同名 help 时不会重复注册", mod_help_init() == 0 && cmd_count() == before);
    }

    /* ⑦ 纯逻辑工具 */
    printf("\n[7] 数字解析 / hexdump\n");    {
        uint32_t value = 0;
        check("解析 0x20000000", cmd_parse_u32("0x20000000", &value) == CMD_OK && value == 0x20000000u);
        check("解析十进制 31", cmd_parse_u32("31", &value) == CMD_OK && value == 31u);
        check("解析二进制 0b1010", cmd_parse_u32("0b1010", &value) == CMD_OK && value == 10u);
        check("大写 0X10", cmd_parse_u32("0X10", &value) == CMD_OK && value == 16u);
        check("拒绝空串", cmd_parse_u32("", &value) == CMD_ERR_USAGE);
        check("拒绝只有前缀 0x", cmd_parse_u32("0x", &value) == CMD_ERR_USAGE);
        check("拒绝半截合法 12abc", cmd_parse_u32("12abc", &value) == CMD_ERR_USAGE);
        check("拒绝负数", cmd_parse_u32("-1", &value) == CMD_ERR_USAGE);
        check("拒绝溢出 0x1FFFFFFFF", cmd_parse_u32("0x1FFFFFFFF", &value) == CMD_ERR_USAGE);

        const uint8_t data[16] = { 'H', 'e', 'l', 'l', 'o', 0x00, 0x01, 0x7F,
                                   0x80, 0xFF, 'A', 'B', 0x20, 0x7E, '~', 0x1F };
        char line[96];
        const size_t len = cmd_hexdump_line(line, sizeof(line), 0x20000000u, data, 16);
        check("hexdump 地址在行首", strncmp(line, "20000000  ", 10) == 0);
        check("hexdump 第一组 8 字节", strstr(line, "48 65 6C 6C 6F 00 01 7F") != NULL);
        check("hexdump 第二组 8 字节", strstr(line, "80 FF 41 42 20 7E 7E 1F") != NULL);
        check("hexdump 的 ASCII 列把不可打印变成 .", strstr(line, "|Hello..") != NULL);
        check("hexdump 返回长度与 strlen 一致", len == strlen(line));

        const size_t half = cmd_hexdump_line(line, sizeof(line), 0x10u, data, 4);
        check("短行也补齐并给出 ASCII 列", strstr(line, "|Hell|") != NULL && half == strlen(line));

        char tiny[12];
        (void)cmd_hexdump_line(tiny, sizeof(tiny), 0xFFFFFFFFu, data, 16);
        check("缓冲区很小也不越界（仍是合法 C 串）",
              strlen(tiny) < sizeof(tiny) && tiny[sizeof(tiny) - 1] == '\0');
    }

    /* ⑧ 参数类型校验（纯逻辑） */
    printf("\n[8] 参数类型校验：int / hex / bool / enum\n");
    {
        int32_t i32 = 0;
        check("i32 十进制 42", cmd_parse_i32("42", &i32) == CMD_OK && i32 == 42);
        check("i32 负数 -7", cmd_parse_i32("-7", &i32) == CMD_OK && i32 == -7);
        check("i32 0x1F", cmd_parse_i32("0x1F", &i32) == CMD_OK && i32 == 31);
        check("i32 0b1010", cmd_parse_i32("0b1010", &i32) == CMD_OK && i32 == 10);
        check("i32 拒绝 abc", cmd_parse_i32("abc", &i32) == CMD_ERR_USAGE);
        check("i32 拒绝越界 2147483648", cmd_parse_i32("2147483648", &i32) == CMD_ERR_USAGE);
        check("i32 接受下限 -2147483648",
              cmd_parse_i32("-2147483648", &i32) == CMD_OK && i32 == (-2147483647 - 1));

        uint32_t hx = 0;
        check("hex 0x50", cmd_parse_hex_u32("0x50", &hx) == CMD_OK && hx == 0x50);
        check("hex 不带前缀 50 也按十六进制算", cmd_parse_hex_u32("50", &hx) == CMD_OK && hx == 0x50);
        check("hex 拒绝 5g", cmd_parse_hex_u32("5g", &hx) == CMD_ERR_USAGE);
        check("hex 拒绝只有 0x", cmd_parse_hex_u32("0x", &hx) == CMD_ERR_USAGE);

        bool b = false;
        check("bool on", cmd_parse_bool("on", &b) == CMD_OK && b == true);
        check("bool OFF（大写）", cmd_parse_bool("OFF", &b) == CMD_OK && b == false);
        check("bool 1", cmd_parse_bool("1", &b) == CMD_OK && b == true);
        check("bool yes", cmd_parse_bool("yes", &b) == CMD_OK && b == true);
        check("bool 拒绝 maybe", cmd_parse_bool("maybe", &b) == CMD_ERR_USAGE);

        char why[96];
        char *v_ok[]   = { "2" };
        char *v_low[]  = { "0" };
        char *v_high[] = { "4" };
        char *v_txt[]  = { "abc" };
        char *two[]    = { "2", "3" };
        check("check_args 放行 2", cmd_check_args(1, v_ok, &k_list_int_1_3, why, sizeof(why)) == CMD_OK);
        check("check_args 拒绝 0（低于下限）",
              cmd_check_args(1, v_low, &k_list_int_1_3, why, sizeof(why)) == CMD_ERR_USAGE);
        check("check_args 拒绝 4（高于上限）",
              cmd_check_args(1, v_high, &k_list_int_1_3, why, sizeof(why)) == CMD_ERR_USAGE);
        check("check_args 拒绝 abc",
              cmd_check_args(1, v_txt, &k_list_int_1_3, why, sizeof(why)) == CMD_ERR_USAGE);
        check("why 说清是第 1 个参数", strstr(why, "第 1 个参数") != NULL);
        check("check_args 拒绝参数太多",
              cmd_check_args(2, two, &k_list_int_1_3, why, sizeof(why)) == CMD_ERR_USAGE);
        check("why 说参数太多", strstr(why, "参数太多") != NULL);
        check("check_args 拒绝参数太少",
              cmd_check_args(0, NULL, &k_list_int_1_3, why, sizeof(why)) == CMD_ERR_USAGE);

        char *enum_ok[]  = { "oN" };
        char *enum_bad[] = { "maybe" };
        check("enum 大小写不敏感",
              cmd_check_args(1, enum_ok, &k_list_enum, why, sizeof(why)) == CMD_OK);
        check("enum 拒绝未知词",
              cmd_check_args(1, enum_bad, &k_list_enum, why, sizeof(why)) == CMD_ERR_USAGE);
        check("why 列出全部可选值 on|off", strstr(why, "on|off") != NULL);

        char *tail4[]    = { "50", "00", "01", "02" };
        char *tail_bad[] = { "50", "00", "1FF" };
        check("可变参数尾巴沿用最后一项规格",
              cmd_check_args(4, tail4, &k_list_tail, why, sizeof(why)) == CMD_OK);
        check("尾巴里超过 0xFF 被拒",
              cmd_check_args(3, tail_bad, &k_list_tail, why, sizeof(why)) == CMD_ERR_USAGE);
    }

    /* ⑨ 设备侧纯逻辑（i2c 地址/字节、adc 通道/换算） */
    printf("\n[9] 设备侧纯逻辑：i2c 地址 / 字节表 / adc 通道 / mV 换算\n");
    {
        check("i2c 地址 0x08 合法", cmd_i2c_addr_ok(0x08) == true);
        check("i2c 地址 0x77 合法", cmd_i2c_addr_ok(0x77) == true);
        check("i2c 地址 0x07 是保留地址", cmd_i2c_addr_ok(0x07) == false);
        check("i2c 地址 0x78 越界", cmd_i2c_addr_ok(0x78) == false);
        check("i2c 地址 0x50 合法", cmd_i2c_addr_ok(0x50) == true);

        uint8_t bytes[8];
        char *w_ok[]  = { "0x00", "10", "FF" };
        char *w_big[] = { "0x00", "1FF" };
        char *w_bad[] = { "0x00", "zz" };
        check("字节解析个数对", cmd_i2c_parse_bytes(w_ok, 3, bytes, (int)sizeof(bytes)) == 3);
        check("0x00 解析成 0", bytes[0] == 0x00);
        check("不带前缀的 10 按十六进制算 = 16", bytes[1] == 0x10);
        check("FF = 255", bytes[2] == 0xFF);
        check("超过 0xFF 被拒",
              cmd_i2c_parse_bytes(w_big, 2, bytes, (int)sizeof(bytes)) == -1);
        check("非十六进制被拒",
              cmd_i2c_parse_bytes(w_bad, 2, bytes, (int)sizeof(bytes)) == -1);
        check("超过缓冲上限被拒", cmd_i2c_parse_bytes(w_ok, 3, bytes, 2) == -1);

        check("adc 通道 0 合法", cmd_adc_channel_ok(0) == true);
        check("adc 通道 3 合法", cmd_adc_channel_ok(3) == true);
        check("adc 通道 4 越界", cmd_adc_channel_ok(4) == false);

        check("原始值 0 = 0 mV", cmd_adc_raw_to_mv(0, 3300) == 0);
        check("原始值 2048 = 半量程 1650 mV", cmd_adc_raw_to_mv(2048, 3300) == 1650);
        check("原始值 4095 = 3299 mV（不是 3300，除不尽的真实结果）",
              cmd_adc_raw_to_mv(4095, 3300) == 3299);
        check("1 个 LSB 四舍五入成 1 mV", cmd_adc_raw_to_mv(1, 3300) == 1);
        check("超过 4095 按满量程截断", cmd_adc_raw_to_mv(9999, 3300) == 3299);
    }

    /* ⑩ 注册表校验链路：非法参数不调 handler，统一报"参数错误 + 用法" */
    printf("\n[10] 注册表校验链路（带参数规格的命令）\n");
    {
        register_arg_fixture();
        check("4 条带规格的命令都注册上了", cmd_count() == ARG_FIXTURE_COUNT);

        out_reset();
        g_arg_calls = 0;
        g_arg_argc = -1;
        check("t int 2 合法并调用 handler", exec_line("t int 2") == CMD_OK && g_arg_argc == 1);
        check("合法时 handler 只调一次", g_arg_calls == 1);

        out_reset();
        g_arg_calls = 0;
        check("t int 0 被拒（低于下限）", exec_line("t int 0") == CMD_ERR_USAGE);
        check("被拒时 handler 一次都没调", g_arg_calls == 0);
        check("被拒时打印 参数错误：", out_contains("参数错误："));
        check("被拒时自动接上 用法:", out_contains("用法: t int"));

        out_reset();
        g_arg_calls = 0;
        check("t int abc 被拒", exec_line("t int abc") == CMD_ERR_USAGE && g_arg_calls == 0);

        out_reset();
        g_arg_calls = 0;
        check("t int 2 3 参数太多被拒", exec_line("t int 2 3") == CMD_ERR_USAGE && g_arg_calls == 0);

        out_reset();
        g_arg_calls = 0;
        check("t onoff ON 合法（enum 不区分大小写）",
              exec_line("t onoff ON") == CMD_OK && g_arg_calls == 1);

        out_reset();
        check("t onoff maybe 被拒且提示可选值",
              exec_line("t onoff maybe") == CMD_ERR_USAGE && out_contains("应为 on|off"));

        out_reset();
        g_arg_calls = 0;
        g_arg_argc = -1;
        check("t many 给 3 个参数合法", exec_line("t many 50 00 01") == CMD_OK && g_arg_argc == 3);
        check("t many 给 6 个参数合法（尾巴复用最后一项）",
              exec_line("t many 50 00 01 02 03 04") == CMD_OK);

        out_reset();
        check("t many 给 7 个参数被拒（超上限）",
              exec_line("t many 50 00 01 02 03 04 05") == CMD_ERR_USAGE);
        out_reset();
        check("t many 字节越界被拒", exec_line("t many 50 00 1FF") == CMD_ERR_USAGE);
        out_reset();
        check("t none 不带参数可用", exec_line("t none") == CMD_OK);
        out_reset();
        check("t none 多给参数被拒", exec_line("t none x") == CMD_ERR_USAGE);

        /* 老命令（没声明 args）必须保持原样：不做个数校验 */
        register_fixture();
        out_reset();
        g_last_argc = -1;
        check("没声明 args 的老命令不做个数校验",
              exec_line("gpio set 15 1 2 3") == CMD_OK && g_last_argc == 4);
    }

    /* ⑪ 固件约束：上电空闲 + 看门狗关闭的二次确认 */
    printf("\n[11] 固件约束：上电空闲 / 看门狗二次确认\n");
    {
        /* ① 上电空闲：没收到命令之前，一直是 idle */
        fw_guard_reset();
        check("刚上电是空闲的", fw_guard_idle() == true);
        check("第一条命令返回 true（刚离开空闲）", fw_guard_touch() == true);
        check("收到命令后不再是空闲", fw_guard_idle() == false);
        check("第二条命令返回 false（不是第一条了）", fw_guard_touch() == false);
        fw_guard_reset();
        check("reset 之后又回到空闲", fw_guard_idle() == true);

        /* ② 二次确认：登记 → 60 秒窗口 → 确认 */
        fw_guard_reset();
        check("没有待确认意图时剩余 -1", fw_wdt_off_pending_left(1000) == -1);
        check("没有待确认意图时直接确认必须失败", fw_wdt_off_confirm(1000) == false);

        check("登记意图成功", fw_wdt_off_request(1000) == true);
        check("刚登记时剩余 60 秒", fw_wdt_off_pending_left(1000) == FW_WDT_OFF_WINDOW_S);
        check("过 30 秒还剩 30 秒", fw_wdt_off_pending_left(1030) == 30);
        check("窗口内确认成功", fw_wdt_off_confirm(1030) == true);
        check("确认之后 pending 被消费掉", fw_wdt_off_pending_left(1030) == -1);
        check("同一条不能确认两次", fw_wdt_off_confirm(1030) == false);

        /* 过期：惰性过期，靠 pending_left / confirm 触发 */
        fw_wdt_off_request(2000);
        check("刚好到截止时刻就算过期（left<=0）",
              fw_wdt_off_pending_left(2000 + FW_WDT_OFF_WINDOW_S) == -1);
        fw_wdt_off_request(3000);
        check("过期后确认必须失败",
              fw_wdt_off_confirm(3000 + FW_WDT_OFF_WINDOW_S + 1) == false);
        fw_wdt_off_request(4000);
        check("差 1 秒到期时确认仍成功",
              fw_wdt_off_confirm(4000 + FW_WDT_OFF_WINDOW_S - 1) == true);

        /* 重复登记：覆盖并重新计时（只可能有一个 pending） */
        fw_wdt_off_request(5000);
        fw_wdt_off_request(5050);
        check("重复登记会重新计时（不是叠加）",
              fw_wdt_off_pending_left(5050) == FW_WDT_OFF_WINDOW_S);
        check("重复登记后到点仍能确认", fw_wdt_off_confirm(5060) == true);

        /* ③ 与注册表联动：第一条命令打出"离开上电空闲"，第二条不再打 */
        fw_guard_reset();
        register_fixture();
        out_reset();
        (void)exec_line("S");
        check("第一条命令打出离开空闲的提示", out_contains("离开上电空闲") == 1);
        check("提示里说清了此前只跑了串口与看门狗", out_contains("串口与看门狗") == 1);
        check("第一条命令之后不再是空闲", fw_guard_idle() == false);
        out_reset();
        (void)exec_line("S");
        check("第二条命令不再重复提示", out_contains("离开上电空闲") == 0);
    }

    /* ⑫ psram 测试图案（core/cmd_pat.c）：纯函数，没板子也能验 */
    printf("\n[12] psram 测试图案 / 首个错误地址\n");
    {
        cmd_pat_kind kind = CMD_PAT_SEQ;

        check("解析 seq", cmd_pat_parse("seq", &kind) == 0 && kind == CMD_PAT_SEQ);
        check("解析 rand", cmd_pat_parse("rand", &kind) == 0 && kind == CMD_PAT_RAND);
        check("解析 burst", cmd_pat_parse("burst", &kind) == 0 && kind == CMD_PAT_BURST);
        check("大小写不敏感（BURST）", cmd_pat_parse("BURST", &kind) == 0 && kind == CMD_PAT_BURST);
        check("不认识的名字被拒", cmd_pat_parse("walking-ones", &kind) != 0);
        check("前缀不误命中（se）", cmd_pat_parse("se", &kind) != 0);

        /* seq：按绝对偏移递增，256 处回卷 */
        check("seq 偏移 0 → 0x00", cmd_pat_byte(0, CMD_PAT_SEQ) == 0x00);
        check("seq 偏移 255 → 0xFF", cmd_pat_byte(255, CMD_PAT_SEQ) == 0xFF);
        check("seq 偏移 256 回卷到 0x00", cmd_pat_byte(256, CMD_PAT_SEQ) == 0x00);

        /* rand：同一偏移恒定、邻近偏移基本不同 */
        check("rand 同偏移恒定", cmd_pat_byte(1234, CMD_PAT_RAND) == cmd_pat_byte(1234, CMD_PAT_RAND));
        check("rand 相邻偏移不同", cmd_pat_byte(1234, CMD_PAT_RAND) != cmd_pat_byte(1235, CMD_PAT_RAND));

        /* burst：0..3 = AA、4..7 = 55 */
        check("burst 前 4 字节 0xAA", cmd_pat_byte(0, CMD_PAT_BURST) == 0xAA
              && cmd_pat_byte(3, CMD_PAT_BURST) == 0xAA);
        check("burst 4..7 = 0x55", cmd_pat_byte(4, CMD_PAT_BURST) == 0x55
              && cmd_pat_byte(7, CMD_PAT_BURST) == 0x55);

        /* 填充 → 校验 必须零错误 */
        uint8_t buf[1024];
        cmd_pat_fill(buf, sizeof(buf), 0x1000, CMD_PAT_RAND);
        uint32_t bad = 0xFFFFFFFFu;
        check("填充后校验零错误", cmd_pat_verify(buf, sizeof(buf), 0x1000, CMD_PAT_RAND, &bad) == 0);
        check("零错误时不碰 bad_offset", bad == 0xFFFFFFFFu);

        /* 分片校验：同一块的第 2 个 4K 片按自己的绝对偏移验，仍然对
         *  —— 这条就是"64K 块分 4K 回读"能成立的根据 */
        check("分片校验（偏移 0x1000+8）成立",
              cmd_pat_verify(buf + 8, 100, 0x1000 + 8, CMD_PAT_RAND, &bad) == 0);

        /* 人为改坏一个字节 → 计数与首个错误地址都要准 */
        buf[100] ^= 0xFF;
        bad = 0;
        const size_t errors = cmd_pat_verify(buf, sizeof(buf), 0x1000, CMD_PAT_RAND, &bad);
        check("坏 1 字节 → 检出 1 处", errors == 1);
        check("首个错误地址精确到字节（0x1000+100）", bad == 0x1000 + 100);

        /* 多处损坏：计数累加，首个错误地址仍是第一个 */
        buf[200] ^= 0x01;
        buf[300] ^= 0x80;
        bad = 0;
        check("坏 3 字节 → 检出 3 处",
              cmd_pat_verify(buf, sizeof(buf), 0x1000, CMD_PAT_RAND, &bad) == 3);
        check("首个错误地址仍是最靠前的那个", bad == 0x1000 + 100);

        /* 偏移锚定：seq 是 256 回卷的，所以 4096 与 0 同模；rand 则真的会变 */
        uint8_t a[16];
        uint8_t b[16];
        cmd_pat_fill(a, 16, 0, CMD_PAT_SEQ);
        cmd_pat_fill(b, 16, 4096, CMD_PAT_SEQ);
        check("seq 的 4096 与 0 同模（第 5 字节都是 5）", a[5] == 5 && b[5] == 5);
        check("偏移锚定：4097 与 1 的 seq 相同",
              cmd_pat_byte(4097, CMD_PAT_SEQ) == cmd_pat_byte(1, CMD_PAT_SEQ));

        uint8_t ra[16];
        uint8_t rb[16];
        cmd_pat_fill(ra, 16, 0, CMD_PAT_RAND);
        cmd_pat_fill(rb, 16, 64, CMD_PAT_RAND);
        check("rand 图案随绝对偏移变化（不是固定序列）", memcmp(ra, rb, 16) != 0);
    }

    printf("\n共 %d 项检查，失败 %d 项\n", g_checks, g_failures);
    printf("%s\n", g_failures == 0 ? "HOST_TEST=PASS" : "HOST_TEST=FAIL");
    return g_failures == 0 ? 0 : 1;
}
