/* Picocmd —— 命令注册表（静态数组 32 项，无 malloc）
 *
 * 设计文档第二节的三条约束都在这里落地：
 *   1) 不用 malloc：s_table 是编译期定长的静态数组，注册只填槽；
 *   2) 名字可以跨词（"sys info" / "gpio set"），匹配时取**最长**的那条；
 *   3) 别名只能是单词（? B R S X），先于名字匹配，保证老后门脚本照旧能用。
 *
 * 注意：cmd_exec 会就地改传进来的那一行（把空格写成 '\0'），这是有意的 ——
 *       切词不额外占内存，代价只是调用方不能再用原字符串。
 */
#include <stdio.h>
#include <string.h>

#include "cmd_registry.h"
#include "fw_guard.h"   /* 固件约束①：上电空闲 → 第一条命令才算醒 */

static cmd_entry s_table[CMD_MAX_COUNT];
static int       s_count = 0;

int cmd_count(void) {
    return s_count;
}

/* 仅主机测试使用：把表清空，让每组用例互不影响。
 * 固件里绝不调用（没有任何业务场景需要清表）。 */
void cmd_reset(void) {
    s_count = 0;
}

const cmd_entry *cmd_at(int index) {
    if (index < 0 || index >= s_count) return NULL;
    return &s_table[index];
}

/* 两个名字串是否"同一条命令"：忽略多余空白，逐词大小写不敏感 */
static bool name_same(const char *a, const char *b) {
    if (a == NULL || b == NULL) return false;
    for (;;) {
        while (*a == ' ' || *a == '\t') a++;
        while (*b == ' ' || *b == '\t') b++;
        if (*a == '\0' && *b == '\0') return true;
        if (*a == '\0' || *b == '\0') return false;

        const char *sa = a;
        const char *sb = b;
        while (*a != '\0' && *a != ' ' && *a != '\t') a++;
        while (*b != '\0' && *b != ' ' && *b != '\t') b++;
        size_t la = (size_t)(a - sa);
        size_t lb = (size_t)(b - sb);
        if (la != lb) return false;
        if (cmd_nicmp(sa, sb, la) != 0) return false;
    }
}

bool cmd_register(const cmd_entry *e) {
    if (e == NULL || e->name == NULL || e->name[0] == '\0' || e->fn == NULL) return false;
    if (s_count >= CMD_MAX_COUNT) return false;            /* 表满 */

    bool has_alias = (e->alias != NULL && e->alias[0] != '\0');
    for (int i = 0; i < s_count; i++) {
        const cmd_entry *o = &s_table[i];
        bool o_has_alias = (o->alias != NULL && o->alias[0] != '\0');
        /* 名字与名字、名字与别名、别名与名字、别名与别名 —— 四种撞法都拒 */
        if (name_same(o->name, e->name)) return false;
        if (has_alias && name_same(o->name, e->alias)) return false;
        if (o_has_alias && name_same(o->alias, e->name)) return false;
        if (has_alias && o_has_alias && name_same(o->alias, e->alias)) return false;
    }

    s_table[s_count] = *e;      /* 整条拷贝：调用方的表可以是 const / 栈上的 */
    s_count++;
    return true;
}

/* 单字别名：整词相等才算（"S" 命中，"Sx" 不命中） */
static int find_alias(const char *tok) {
    for (int i = 0; i < s_count; i++) {
        const char *a = s_table[i].alias;
        if (a == NULL || a[0] == '\0') continue;
        size_t la = strlen(a);
        if (strlen(tok) != la) continue;
        if (cmd_nicmp(a, tok, la) == 0) return i;
    }
    return -1;
}

/* 名字前缀匹配：成功返回 0，并把"名字吃掉几个词"写进 *used
 *   例：名字 "sys info" 对 argv=["sys","info","x"] ⇒ *used = 2
 *   名字比命令行还长 ⇒ 不匹配（避免 `sys` 单独一条被当成 `sys info`）
 */
static int name_match(const char *name, char *argv[], int argc, int *used) {
    int i = 0;
    const char *p = name;

    for (;;) {
        while (*p == ' ' || *p == '\t') p++;
        if (*p == '\0') {           /* 名字的词吃完了 ⇒ 匹配成功 */
            *used = i;
            return 0;
        }
        if (i >= argc) return -1;   /* 名字还有词，命令行没了 */

        const char *s = p;
        while (*p != '\0' && *p != ' ' && *p != '\t') p++;
        size_t len = (size_t)(p - s);
        if (strlen(argv[i]) != len) return -1;
        if (cmd_nicmp(argv[i], s, len) != 0) return -1;
        i++;
    }
}

int cmd_exec(char *line, cmd_out_fn out) {
    char *argv[CMD_MAX_TOKENS];
    int argc = cmd_tokenize(line, argv, CMD_MAX_TOKENS);

    if (argc <= 0) return CMD_ERR_EMPTY;

    /* 固件约束①（2026-11-12）：第一条命令 = 离开"上电空闲"。
     * 之前固件只跑了串口与看门狗，一行业务代码都没执行过。
     * 这条判断是纯逻辑（core/fw_guard.c），主机测试直接覆盖。 */
    if (fw_guard_touch() && out != NULL) {
        out("[固件] 收到第一条命令，离开上电空闲（此前只跑了串口与看门狗）");
    }

    /* ① 单字别名优先（老后门兼容：? B R S X） */
    int idx = find_alias(argv[0]);
    int used = 1;

    /* ② 否则按名字匹配，取吃掉词数最多的那条（最长匹配） */
    if (idx < 0) {
        int best = -1;
        int best_used = 0;
        for (int i = 0; i < s_count; i++) {
            int u = 0;
            if (name_match(s_table[i].name, argv, argc, &u) == 0 && u > best_used) {
                best = i;
                best_used = u;
            }
        }
        idx = best;
        used = best_used;
    }

    if (idx < 0) {
        if (out != NULL) out("未找到这条命令；输入 ? 看全部命令");
        return CMD_ERR_UNKNOWN;
    }

    /* 声明了参数的命令：先统一校验（个数 + 类型/范围），过了才调 handler。
     * 没过就回 CMD_ERR_USAGE，下面那段"用法:"打印会自动接上。 */
    int rc;
    if (s_table[idx].args != NULL) {
        char why[96];
        why[0] = '\0';
        rc = cmd_check_args(argc - used, argv + used, s_table[idx].args, why, sizeof(why));
        if (rc != CMD_OK) {
            if (out != NULL) {
                cmd_out_printf(out, "参数错误：%s", why);
            }
        } else {
            rc = s_table[idx].fn(argc - used, argv + used, out);
        }
    } else {
        rc = s_table[idx].fn(argc - used, argv + used, out);
    }

    /* 参数不对时顺手把用法打出来，省得用户再去问 ? */
    if (rc == CMD_ERR_USAGE && out != NULL) {
        char buf[96];
        snprintf(buf, sizeof(buf), "用法: %s —— %s",
                 s_table[idx].name,
                 (s_table[idx].help != NULL) ? s_table[idx].help : "");
        out(buf);
    }
    return rc;
}
