/* Picocmd —— 词法：把一行就地切成 argv
 *
 * 为什么单独一个文件：切词规则要能被"注册表匹配"和"控制台"两边共用，
 * 而且以后加引号 / 转义只改这一处。
 *
 * 规矩：**就地改**传进来的缓冲区（把分隔符写成 '\0'），不分配内存。
 */
#include "cmd_registry.h"

/* 大小写不敏感比较前 n 个字节；任一串先到 '\0' 就提前收工（不越界读） */
int cmd_nicmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        char ca = a[i];
        char cb = b[i];
        if (ca >= 'A' && ca <= 'Z') ca = (char)(ca - 'A' + 'a');
        if (cb >= 'A' && cb <= 'Z') cb = (char)(cb - 'A' + 'a');
        if (ca != cb) return (int)(unsigned char)ca - (int)(unsigned char)cb;
        if (ca == '\0') return 0;
    }
    return 0;
}

/* 把 line 里的空格 / 制表符当分隔符切词；返回词数。
 * 超过 max_tokens 的部分**直接截断**（宁可不执行，也不写越界）。
 */
int cmd_tokenize(char *line, char *argv[], int max_tokens) {
    int n = 0;
    char *p = line;

    if (line == NULL || argv == NULL || max_tokens <= 0) return 0;

    while (*p != '\0') {
        /* 吃掉一段空白（顺便改成 '\0'，让上一个词干净收尾） */
        while (*p == ' ' || *p == '\t') {
            *p = '\0';
            p++;
        }
        if (*p == '\0') break;
        if (n >= max_tokens) break;     /* 词太多：剩下的丢掉 */

        argv[n] = p;
        n++;

        while (*p != '\0' && *p != ' ' && *p != '\t') p++;
    }
    return n;
}
