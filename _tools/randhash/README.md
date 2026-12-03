# randhash —— Agent 用的「随机数 + 哈希」工具

> **手稿来历**：2026-10-22 / 2026-10-30 左栏，用户对工具管理的第 1 条要求：
> 「首先，提供 2 个工具给 Agent：**1. 随机数获取工具和哈希获取工具**；2. 仅该对话可见的记录本工具。」
> 第 2 个（[`../agent-notebook/`](../agent-notebook/README.md)）已存在，本工具补上第 1 个。
>
> 密钥派生方式也是手稿钉的：「**当前会话编号 + 随机数盐一起哈希**作为密钥加密」。

## 用途

| 子命令 | 干什么 | 典型用途 |
|---|---|---|
| `rand` | CNG 系统随机数，hex 或 base64 | 生成 nonce / 盐 / 会话密钥材料 |
| `sha256` | 对 UTF-8 文本或文件算 SHA-256 | 校验产物、给工具内容做指纹 |
| `derive` | `SHA-256(session_utf8 ‖ nonce)` | **手稿的 KDF**：给记录本派生密钥 |

## 依赖

- Windows CNG（`bcrypt.lib`），系统自带，**不装任何东西**
- 编译需要 MSVC（本机 `C:\Program Files\Microsoft Visual Studio\2022\Professional`）
- `/MT` 静态链接 ⇒ 产物 **零运行时依赖**，拷走就能跑

## 用法

```batch
randhash rand --bytes 16                 :: 16 字节 hex
randhash rand --b64                      :: 32 字节 base64
randhash sha256 --text abc               :: 对 UTF-8 字节做哈希（中文安全）
randhash sha256 --file 某文件.bin
randhash derive --session <会话编号> [--nonce <hex>]
randhash --selftest
```

`derive` 没给 `--nonce` 时**自己生成**并打印 `nonce=` 那一行（32 位 hex）。
`key=` 那一行就是要交给记录本的密钥。

## 实测（2026-10-30）

```
OK     sha256("")        e3b0c442…b855        （NIST 已知向量）
OK     sha256("abc")     ba7816bf…15ad        （NIST 已知向量）
OK     rand 32B x2 differ
OK     derive == sha256(session||nonce)
SELFTEST-OK
```

中文会话号实测可用：`sha256 --text "会话-测试"` ⇒ `2d66c7ea…62df1`（说明按 **UTF-8 字节** 而不是 UTF-16 做哈希，跨工具一致）。

## 已知限制

1. **只做 SHA-256 / 随机数**，不做对称加密 —— 加解密在 `agent-notebook`（AES-256-GCM）里。
2. `derive` 的 `--session` 按 UTF-8 字节参与哈希；**别的工具若用 UTF-16 拼**，结果会不一致（这点写在这里就是为了防它）。
3. `--bytes` 上限 4096，够用；真要更大就多次调用。
4. 输出**全 ASCII**（控制台是 GBK，中文路径请用 `--file`，不打印路径）。

## 怎么重建

```batch
cd _tools\randhash
build.cmd
```

`build.cmd` 里 vcvars 路径是探测式写死的（与 `agent-notebook` 一致）；
换机器需改那一行 —— 这是已知妥协，见 `_tools\README.md` 约定第 5 条。

## 为什么单独做成工具

手稿原话：「**工具不能太小。一个脚本，一个文档算不上工具。**」
所以这里有：源码 + 构建脚本 + 自检 + 已知向量 + 限制说明 + 与记录本的分工边界。
