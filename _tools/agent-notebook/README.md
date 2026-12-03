# agent-notebook —— 仅本对话可见的加密记录本

> 设计依据：手稿 2026-10-22（`docs/手稿/2026-10-22/`, 纸1 左栏）
>
> 「2 是一个在工作区外的文件，且用当前会话编号 + 随机数 + 哈希作为密钥加密，
> 仅本对话的 Agent 可访问修改。」

解决的问题：**DSH 不会把思考过程发给下轮对话**，所以跨会话要记住的东西（踩过的坑、
用户的偏好、当前进度）必须落到一个持久、且不污染工作区的地方。

## 成果形态：原生 exe

- `notebook.exe` —— **206 KB，MSVC 编译，`/MT` 静态链 CRT，无任何运行时依赖**
- `notebook.cpp` —— 全部实现，Windows CNG（BCrypt），不引第三方库
- `build.cmd` —— 一键重建
- `notebook.mjs` —— 早期 Node 实现，**仅作跨平台参考**，主线是 exe

编译：

```powershell
.\build.cmd
# 内部：cl /std:c++20 /EHsc /O2 /utf-8 /MT /W3 notebook.cpp /Fe:notebook.exe
#       /link /SUBSYSTEM:CONSOLE bcrypt.lib shell32.lib ole32.lib
```

## 威胁模型（重要，别误解）

**防的是“顺手读到”，不是有决心的破解者。** 这是作者明确的定位：

- ✅ 工作区外目录 + 无语义文件名 ⇒ 正常 `glob` / `grep` / 目录列表扫不到
- ✅ 内容 AES-256-GCM ⇒ 就算被某个工具顺手 `open`，看到的也是乱码
- ❌ **不防**：`session_id` 和 `salt` 都在本机、同用户进程都读得到，
  有心的攻击者可以自己算 `SHA256(session_id + salt)`。要防这个级别需要一个
  Agent 拿不到的秘密（比如用户每次输入口令），是完全另一个量级的成本。

## 密钥派生

```
key = SHA256(session_id + salt)
```

- `session_id`：`--session`，或环境变量 `DSH_SESSION_ID`，都没有则 `default`
- `salt`：首次运行生成的 32 字节随机数，存数据目录的 `s.bin`

两层隔离：
- **文件名** `n_<sha256(session)[0:8]>.log` ⇒ 不同会话连文件都看不到
- **密钥**按 session 派生 ⇒ 文件被拷走也解不开

## 数据目录

默认 `%LOCALAPPDATA%\Cache\<8位hex>`，由 `Cache\.nb-locator` 记住。

**降级**：某些受限会话（沙箱 / 受限令牌）下写不了 `%LOCALAPPDATA%`，此时自动退到
**exe 同级的 `.data\<8位hex>`**。实测在 DSH 工具会话里就是走降级这条；
正常双击运行时走 `%LOCALAPPDATA%`。

> 这个降级是实测逼出来的：从 DSH 启动的 exe 写 `%TEMP%`、`%LOCALAPPDATA%`、`%USERPROFILE%`
> 全部被拒，只有工作区内可写。同一个 exe 由用户直接运行则不受此限。

## 存储格式

**append-only，一条记录一行 base64**，每行独立 `AES-256-GCM`：`iv(12) | tag(16) | ciphertext`。

明文是**二进制长度前缀**格式（`[len][t][len][session][len][tag][len][text]`），不引 JSON。

为什么这样设计：

1. 追加不必先解密全文
2. 单行损坏只丢一条，不会失去全部记忆
3. 记忆文件最怕**一次误写清空**，不怕变大

单行解不开时显示 `<无法解密>` 并继续读其它行。

## 用法

```powershell
$nb = "C:\Users\Chen\Desktop\Pico\PicoPhone\_tools\agent-notebook\notebook.exe"

& $nb add "PSRAM 的 max_select 单位是 64 个 clk_sys 周期" --tag PSRAM --session S1
& $nb list   --session S1 --n 10
& $nb search "PSRAM" --session S1
& $nb count  --session S1
& $nb path   --session S1
```

| 选项 | 说明 |
|---|---|
| `--session <id>` | 会话标识；缺省 `DSH_SESSION_ID`，再缺省 `default` |
| `--dir <path>` | 指定数据目录（覆盖默认与降级） |
| `--tag <name>` | 记录标签 |
| `--n <count>` | `list`/`search` 显示最近多少条，默认 20 |

> 在 PowerShell 里**直接 `& $exe 参数...` 调用**，不要套 `cmd /c "..."`——
> 后者会剥离首尾引号从而吃掉参数（实测踩过）。

## 自测（2026-10-22）

```
工作区目录  add/list                      → 正常
默认路径                                  → 降级到 .data\2527057c\，正常
add S1 ×2                                 → 已记录 (#1)(#2)，中文正常
list S1                                   → 2 条（含时间、tag、正文）
count S2                                  → 0 条（会话隔离生效）
.nb-locator / n_3696ad59.log / s.bin(32B) → 结构正确
```

## 限制

- **不是强加密**，见威胁模型。
- 只做了记录本；手稿里的**工具独立 Git 仓库 + `.git` 关键文件加密 + 工具作者审核**未做。
- 还没有 DSH 插件形态，目前靠 shell 调用。`DSH_SESSION_ID` 是否被注入待确认，
  没注入时用 `--session` 显式传（否则所有会话共用 `default` 的同一个本子）。
- 无并发写保护（依赖 append 原子性，一般够用）。
