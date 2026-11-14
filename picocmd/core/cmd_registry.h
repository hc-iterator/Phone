/* Picocmd —— 命令注册表公共头文件
 *
 * 设计依据：docs/项目-Picocmd设计.md 第二节
 *   · 静态数组 32 项，注册只填槽，全程不用 malloc；
 *   · sys 模块第一个注册，且不依赖任何外设（保底救砖）；
 *   · `?` 的帮助由表自动生成，不再手写。
 *
 * 一条命令的"名字"允许跨词（如 `sys info`、`gpio mode`），
 * 好让 `?` 列出来的名字和用户敲的一致；别名只能是单个词（老的 ? B R S X）。
 *
 * 说明：切词（cmd_parse.c）与控制台入口（usb_console.c）的声明也放在这里，
 *       免得 core 内部再多一个头文件 —— 对外仍然只有"注册表"这一个概念。
 */
#ifndef PICOCMD_CMD_REGISTRY_H
#define PICOCMD_CMD_REGISTRY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* 输出回调：一次一行，行尾换行由回调负责加（handler 里别自己加 \r\n） */
typedef void (*cmd_out_fn)(const char *line);

/* 命令处理函数：argc/argv 是【命令名吃掉之后】剩下的参数
 *   例：`gpio set 3 1` 命中名字 "gpio set" ⇒ 收到 argc=2, argv={"3","1"}
 * 返回 CMD_OK / CMD_ERR_USAGE / 其它负值都算失败（不致命，控制台继续跑）
 */
typedef int (*cmd_fn)(int argc, char *argv[], cmd_out_fn out);

/* ── 参数类型校验（第四轮新增）───────────────────────────────────────
 * 为什么放这里而不是每个 handler 里各写一遍：
 *   · 同一个"这参数是不是整数/十六进制/布尔"的判断，gpio/mem/i2c/adc 都要用；
 *   · 非法参数要统一回 "参数错误：…" + "用法: …"，写在注册表里才不会各说各话；
 *   · 全是纯逻辑（不碰硬件），可以在 PC 上直接测（tests/host_test.c 第 8 组）。
 * 声明里带 args 的命令，cmd_exec 会先校验再调 handler；args 为 NULL 的老命令行为不变。
 */
typedef enum {
    CMD_ARG_INT = 0,   /* 十进制 / 0x / 0b 整数，按 [min,max] 检查 */
    CMD_ARG_HEX,       /* 十六进制（0x 可省），按 [min,max] 检查 */
    CMD_ARG_BOOL,      /* on/off/1/0/true/false/yes/no，大小写不敏感 */
    CMD_ARG_ENUM       /* 关键字表 words[]（NULL 结尾），大小写不敏感 */
} cmd_arg_kind;

typedef struct {
    cmd_arg_kind       kind;
    int32_t            min;     /* INT / HEX 用 */
    int32_t            max;
    const char *const *words;   /* ENUM 用 */
} cmd_arg_spec;

typedef struct {
    const cmd_arg_spec *spec;
    int                 spec_len;  /* spec 数组长度；可变参数命令的尾巴沿用最后一项 */
    int                 min_args;  /* 少于这么多 ⇒ 用法错误 */
    int                 max_args;  /* 多于这么多 ⇒ 用法错误；固定参数命令填同一个值 */
} cmd_arg_list;

typedef struct {
    const char *name;   /* 主命令名，可含空格（"sys info"） */
    const char *alias;  /* 单词别名，可空（老后门 ? B R S X） */
    const char *help;   /* 一行帮助，`?` 直接列出来 */
    cmd_fn      fn;
    const cmd_arg_list *args;  /* 可选：参数规格，NULL = 不校验（handler 自己管） */
} cmd_entry;

/* ── 容量上限（都是编译期常量，改这里就够） ─────────────────────────── */
#define CMD_MAX_COUNT   32   /* 注册表槽位数，写满后 cmd_register 返回 false */
#define CMD_MAX_TOKENS  10   /* 一行最多切出几个词 */
#define CMD_LINE_MAX    128  /* 单行最多多少字节（含结尾 0） */

/* ── 返回值 ─────────────────────────────────────────────────────────── */
#define CMD_OK           0
#define CMD_ERR_UNKNOWN (-1)   /* 没有这条命令 */
#define CMD_ERR_EMPTY   (-2)   /* 空行 */
#define CMD_ERR_USAGE   (-3)   /* 参数不对，cmd_exec 会顺手打一行用法 */
/* 状态不允许（例如"关看门狗"的二次确认缺少待确认意图）。
 * 与 USAGE 分开：这种情况不该再打一遍用法，只让 handler 自己解释一句。 */
#define CMD_ERR_STATE   (-4)

/* ── 注册表 API（设计文档第二节） ───────────────────────────────────── */
bool cmd_register(const cmd_entry *e);          /* 表满 / 重名 ⇒ false */
int  cmd_exec(char *line, cmd_out_fn out);      /* 就地切词，会改 line 里的空格 */

/* ── 只读访问（help 自动生成用） ────────────────────────────────────── */
int              cmd_count(void);
const cmd_entry *cmd_at(int index);

/* ── 词法小工具（core/cmd_parse.c） ─────────────────────────────────── */
int  cmd_tokenize(char *line, char *argv[], int max_tokens);
int  cmd_nicmp(const char *a, const char *b, size_t n);   /* 大小写不敏感比较 */

/* ── 与硬件无关的公共小工具（core/cmd_util.c）─────────────────────────
 * 这两个是 mem / gpio / bp 三个模块的底座，也是主机测试的重点：
 * 不需要板子就能验，"没板子也要推进"就靠它们。
 */
/* "0x1F" / "31" / "0b1010" → CMD_OK 并写 *out；非法或越界 → CMD_ERR_USAGE */
int    cmd_parse_u32(const char *text, uint32_t *out);
/* 带符号版本（-1 / -0x10），范围按 int32 */
int    cmd_parse_i32(const char *text, int32_t *out);
/* 强制按十六进制解析（"0x50" 与 "50" 都等于 0x50）；非法 → CMD_ERR_USAGE */
int    cmd_parse_hex_u32(const char *text, uint32_t *out);
/* on/off/1/0/true/false/yes/no → bool */
int    cmd_parse_bool(const char *text, bool *out);
/* 按 cmd_arg_list 校验一整组参数：个数 + 每项类型/范围。
 * 失败时把原因写进 why（可能是 NULL），返回 CMD_ERR_USAGE。 */
int    cmd_check_args(int argc, char *argv[], const cmd_arg_list *list,
                      char *why, size_t why_cap);
/* 格式化一行 hexdump（最多 16 字节），返回写入长度（不含结尾 0） */
size_t cmd_hexdump_line(char *buf, size_t cap, uint32_t addr,
                        const uint8_t *data, size_t count);
/* 一行格式化输出（各 handler 共用；out 为 NULL 时什么都不做） */
void   cmd_out_printf(cmd_out_fn out, const char *fmt, ...)
#if defined(__GNUC__)
       __attribute__((format(printf, 2, 3)))
#endif
       ;

/* ── 设备侧纯逻辑（第四轮新增，实现仍在 core/cmd_util.c）────────────
 * 这些判断/换算一行硬件都不碰，所以照样能在 PC 上测；
 * handler 只负责"拿到结果打一行字"，逻辑出错的概率就压在测试里了。
 */
bool cmd_i2c_addr_ok(uint32_t addr);                          /* 7 位地址 0x08..0x77 */
/* 把一串十六进制词解析成字节（"0x50" / "50" / "255"），返回个数；非法/超 cap 返回 -1 */
int  cmd_i2c_parse_bytes(char *argv[], int argc, uint8_t *buf, int cap);
bool cmd_adc_channel_ok(uint32_t ch);                          /* RP2350 ADC0..3 */
uint32_t cmd_adc_raw_to_mv(uint32_t raw, uint32_t vref_mv);    /* 12 位原始值 → mV（四舍五入） */

/* ── 只在主机测试里用：清空注册表 ─────────────────────────────────────
 * 固件里永远不该调用它（没有任何业务理由清表）；测试程序要用它把
 * "注册 / 重复 / 表满"几组用例隔离开，所以保留这一个口子。
 */
void cmd_reset(void);

/* ── help / ?（core/cmd_help.c）：由表自动生成，main 里注册 ─────────── */
int  mod_help_init(void);

#ifdef __cplusplus
}
#endif

#endif /* PICOCMD_CMD_REGISTRY_H */
