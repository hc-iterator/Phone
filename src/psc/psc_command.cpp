// psc_command.cpp —— 命令行分发器实现（配合 psc_command.hpp）
//
// 只依赖 C 标准库的 string.h / stdio.h（裸机 newlib 与 MSVC 都有）。
// 不用 std::string / std::vector / 异常 / RTTI。
//
#include "psc_command.hpp"

#include <string.h>
#include <stdio.h>

// ── 注册表 ───────────────────────────────────────────────────────────────────
namespace {

struct CmdEntry {
    const char *name;
    psc_cmd_fn  fn;
    const char *usage;
    psc_perm_t  perm;
};

CmdEntry g_cmds[PSC_MAX_COMMANDS];
int      g_count = 0;

// 最近一次失败原因（静态，覆盖式）
char g_err[160];

void set_err(const char *a, const char *b = nullptr) {
    // 手写拼接，不依赖 snprintf 的可变参数实现差异
    size_t p = 0;
    size_t n = strlen(a);
    if (n > sizeof(g_err) - 2) n = sizeof(g_err) - 2;
    memcpy(g_err, a, n);
    p = n;
    if (b && p < sizeof(g_err) - 2) {
        size_t m = strlen(b);
        if (m > sizeof(g_err) - 2 - p) m = sizeof(g_err) - 2 - p;
        memcpy(g_err + p, b, m);
        p += m;
    }
    g_err[p] = '\0';
}

// 名字合法性：小写字母 / 数字 / '-'，长度 1..15
bool valid_name(const char *s) {
    if (!s || !*s) return false;
    size_t n = 0;
    for (const char *p = s; *p; ++p, ++n) {
        char c = *p;
        bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
        if (!ok) return false;
        if (n >= 15) return false;
    }
    return n > 0;
}

} // namespace

// ── 注册 ─────────────────────────────────────────────────────────────────────
bool psc_addcmd(const char *name, psc_cmd_fn fn, const char *usage, psc_perm_t perm) {
    if (!valid_name(name) || !fn) return false;
    if (g_count >= PSC_MAX_COMMANDS) return false;
    for (int i = 0; i < g_count; ++i) {
        if (strcmp(g_cmds[i].name, name) == 0) return false;   // 重名
    }
    g_cmds[g_count].name  = name;
    g_cmds[g_count].fn    = fn;
    g_cmds[g_count].usage = usage ? usage : "";
    g_cmds[g_count].perm  = perm;
    ++g_count;
    return true;
}

int psc_command_count(void) { return g_count; }

// ── 分词 ─────────────────────────────────────────────────────────────────────
//
// 规则（刻意的简化版）：
//   - 空格 / Tab 分隔
//   - 双引号包裹的一段算一个参数（不含引号本身），里面可以有空格
//   - 不处理转义（还没到那一步）
// 返回参数个数；超过 argvCap 时返回 -3（由调用方判）。
int psc_split(const char *line, char *buf, size_t bufSize,
              const char *argv[], int argvCap) {
    if (!line || !buf || bufSize == 0 || !argv || argvCap <= 0) return 0;

    // 拷贝进可写缓冲（截断也安全）
    size_t n = 0;
    for (; line[n] && n + 1 < bufSize; ++n) buf[n] = line[n];
    buf[n] = '\0';

    int argc = 0;
    size_t i = 0;
    while (i < n && argc < argvCap) {
        while (i < n && (buf[i] == ' ' || buf[i] == '\t' || buf[i] == '\r' || buf[i] == '\n')) ++i;
        if (i >= n) break;

        if (buf[i] == '"') {
            ++i;
            argv[argc++] = &buf[i];
            while (i < n && buf[i] != '"') ++i;
            if (i < n) buf[i++] = '\0';
        } else {
            argv[argc++] = &buf[i];
            while (i < n && buf[i] != ' ' && buf[i] != '\t' && buf[i] != '\r' && buf[i] != '\n') ++i;
            if (i < n) buf[i++] = '\0';
        }
    }
    return argc;
}

// ── 执行 ─────────────────────────────────────────────────────────────────────
const char *psc_last_error(void) { return g_err[0] ? g_err : nullptr; }

int psc_command(const char *line, psc_perm_t caller_perm) {
    g_err[0] = '\0';

    if (!line) { set_err("empty line"); return -1; }

    // 跳过前导空白，空行直接返回
    const char *p = line;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') ++p;
    if (!*p) { set_err("empty line"); return -1; }

    static char scratch[PSC_MAX_LINE];
    const char *argv[PSC_MAX_ARGS];

    int argc = psc_split(line, scratch, sizeof(scratch), argv, PSC_MAX_ARGS);
    if (argc <= 0) { set_err("empty line"); return -1; }

    // 查表
    const CmdEntry *hit = nullptr;
    for (int i = 0; i < g_count; ++i) {
        if (strcmp(g_cmds[i].name, argv[0]) == 0) { hit = &g_cmds[i]; break; }
    }
    if (!hit) { set_err("unknown command: ", argv[0]); return -2; }

    // 权限（应用不能调内核级命令）
    if (caller_perm < hit->perm) {
        set_err("permission denied: ", argv[0]);
        return -4;
    }

    const char *e = hit->fn(argc - 1, argv + 1);
    if (e) { set_err(e); return -5; }
    return 0;
}

// ── help ─────────────────────────────────────────────────────────────────────
int psc_help(char *out, size_t outSize) {
    if (!out || outSize == 0) return 0;
    size_t p = 0;
    for (int i = 0; i < g_count && p + 1 < outSize; ++i) {
        const char *u = g_cmds[i].usage;
        size_t m = strlen(u);
        size_t room = outSize - 1 - p;
        if (m > room) m = room;
        memcpy(out + p, u, m);
        p += m;
        if (p + 1 < outSize) out[p++] = '\n';
    }
    out[p] = '\0';
    return (int)p;
}
