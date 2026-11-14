// psc_command.hpp —— PicoPhone 系统调用：命令行分发器（手稿 2026-10-21 纸1「一、命令行」）
//
// 设计依据（手稿原话）：
//   「1. command 命令 (const char* → command(const char*, ...))
//     dir / open / cd / gpio get/set N (mode) / asksrc / relsrc / ...
//     /* 仿照 cmd 来完成，但需修改权限判定，防止应用 shutdown 等违规操作 */」
//   「3. command 注册：command 的本质是一个表格 …… 参数列表是记录「(参数条件 + 参数)」的表格」
//
// ── 本文件的范围（刻意只做一小块）────────────────────────────────────────────
//
// 手稿里的 addcmd 要求「每一项参数都自动实例化，可用父类指针多态存储」。
// 我们两个都判断过：那是整件事最难的一块，C++ 没有运行时反射，做起来≈写个 cmd。
// 所以这里先做【最小可用核】：
//
//   ✅ 分词 → 查表 → 调用 → 返回 const char*
//   ✅ 固定签名 (argc, argv)，参数校验和报错信息在命令实现里做
//   ✅ 静态注册表（不依赖 std::vector/std::map）
//   ✅ 可以在 PC 上编译并跑单测（tools/host_test/build_psc.cmd）
//
//   ⬜ 参数的"条件表 + 特殊值通配"（手稿的 addcmd 形态）—— 留到接口稳定后再设计
//   ⬜ 权限判定（手稿的"防止 shutdown 等违规操作"）—— 先留一个钩子
//
// ── 为什么不用标准库容器 ──────────────────────────────────────────────────────
//
// 手稿 2026-10-22 写明「应用代码不链接标准库」，而裸机上 std::vector 要自带实现。
// 这里用定长静态数组，容量小、无分配、无异常 —— 上机与主机两侧同一份代码。
//
#ifndef PSC_COMMAND_HPP
#define PSC_COMMAND_HPP

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>   // C 侧要 bool；C++ 侧这个头也兼容

#ifdef __cplusplus
extern "C" {
#endif

// ── 命令处理函数签名 ─────────────────────────────────────────────────────────
//
// 返回 nullptr = 成功（无输出）；返回非空 = 一行错误/提示文本。
// 这个约定让错误信息能直接回给调用方，不需要 printf。
typedef const char *(*psc_cmd_fn)(int argc, const char *const *argv);

// ── 权限等级（手稿："需修改权限判定，防止应用 shutdown 等违规操作"）─────────
//
// 现在只是记录，真正的强制在 SVC 层（kernel.c）。这里预留给后面的"应用只能调
// 自己有权调的命令"。
typedef enum {
    PSC_PERM_APP = 0,     // 普通应用可调（dir / cd / gpio get …）
    PSC_PERM_SYSTEM,      // 系统应用可调
    PSC_PERM_KERNEL,      // 仅内核（shutdown / reboot / flash 写 …）
} psc_perm_t;

// ── 注册表容量（静态，无分配）────────────────────────────────────────────────
#define PSC_MAX_COMMANDS 32
#define PSC_MAX_ARGS     8
#define PSC_MAX_LINE     256

// ── 注册 ─────────────────────────────────────────────────────────────────────
//
// name  命令名（小写，长度 <= 15）
// fn    处理函数
// usage 一行用法，help 命令会打印它
// perm  权限等级
// 返回 true = 注册成功（表满或重名则 false）。
bool psc_addcmd(const char *name, psc_cmd_fn fn, const char *usage, psc_perm_t perm);

// ── 执行 ─────────────────────────────────────────────────────────────────────
//
// 把一整行（如 "gpio get 25"）分词、查表、调用。
// 返回值：0 = 成功；负值 = 失败（-1 空行、-2 未知命令、-3 参数过多、
//                              -4 权限不足、-5 命令返回了错误）
//
// 命令的错误文本通过 psc_last_error() 取（指向静态缓冲，下次调用会覆盖）。
// 这样调用方不需要自己传 out 缓冲，裸机上更好用。
int psc_command(const char *line, psc_perm_t caller_perm);

// 最近一次失败的原因（成功时返回 nullptr）。
const char *psc_last_error(void);

// 分词的结果（调试用：看看一行被切成了几段）。
int psc_split(const char *line, char *buf, size_t bufSize,
              const char *argv[], int argvCap);

// 打印所有已注册命令的用法（help 命令的实现），追加到 out。
// 返回写出的字节数。
int psc_help(char *out, size_t outSize);

// 已注册命令数（自检用）。
int psc_command_count(void);

// 注册手稿纸1 点名的内建命令（help/dir/cd/gpio/asksrc/relsrc）。
// 实现是桩：只做参数校验与权限标注，真正动作等 SD/FatFS 与 kernel_res 接上。
// 返回成功注册的条数。
int psc_register_builtins(void);

#ifdef __cplusplus
}
#endif

#endif // PSC_COMMAND_HPP
