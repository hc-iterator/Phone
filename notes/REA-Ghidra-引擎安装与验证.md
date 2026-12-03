# REA 原生反编译引擎：安装、踩坑与自证

> 目标：让 REA 不止能做资源/清单取证，而是**真的能反编译**。
> 结论：已打通。Ghidra 12.1.4 + Temurin JDK 21 装在仓库内 `_third_party`，
> 用我自己写的 EasyX 安装器当靶子，反编译结果与源码逐条对上。

## 1. 装在哪

| 组件 | 版本 | 路径 |
|---|---|---|
| Ghidra | 12.1.4 (release 20260921) | `_third_party\ghidra_12.1.4_PUBLIC` |
| Temurin JDK | 21.0.12.1+1 LTS | `_third_party\jdk-21.0.12.1+1` |
| REA | rea-agents 6.7.0 | npx 缓存（未改） |

体积：Ghidra 864 MB / JDK 328 MB。

校验：
- `ghidra_12.1.4_PUBLIC.zip` sha256 `ddac49f903da9d5bac833e5cc79395098b9c33cfd3279be5f31bd00387d2d4db`（569,649,598 B）
- `jdk21.zip` sha256 `f9d6e191ab098c0d416e7d588a24420a8621cd2f4720dab2459b8b7b2d2d8b4e`（205,073,461 B，与 Adoptium 官方 .sha256.txt 一致）

Ghidra 要求 `application.java.min=21`，JDK 21 正好满足。

## 2. 怎么配（不污染系统环境变量）

`C:\固态盘秘钥\.dsh\cordis.patch.yml` 里给 MCP 的 stdio 传输加 `env`
（`@deepseek-ai/dsh-mcp-client` 的 stdio 配置原生支持 `env` 字段）：

```yaml
        toolCallTimeoutMs: 600000
        env:
          GHIDRA_INSTALL_DIR: '...\_third_party\ghidra_12.1.4_PUBLIC'
          JAVA_HOME: '...\_third_party\jdk-21.0.12.1+1'
          TEMP: '...\_third_party\rea-tmp'
          TMP: '...\_third_party\rea-tmp'
```

改完 **Cordis 会热重载 MCP 子进程**，不需要重启 DSH。

## 3. 四个坑（按踩到的顺序）

### 坑 1：Ghidra 说找不到 JDK

`JDK 21+ (64-bit) could not be found and must be manually chosen!`

`support\launch.properties` 的 `JAVA_HOME_OVERRIDE` 是给这种情况用的，但**必须写双反斜杠**：

```properties
JAVA_HOME_OVERRIDE=C:\\Users\\Chen\\Desktop\\Pico\\PicoPhone\\_third_party\\jdk-21.0.12.1+1
```

Java properties 会把 `\U`、`\j` 当转义符吃掉，用正斜杠也可能被忽略。
写成 `\\` 之后 `LaunchSupport -envvars` 才是 `exit=0`。

### 坑 2：`configurationDirectoryName` 字段缺失

REA 建 Ghidra 私有 runtime 时读 `Ghidra/application.properties` 的
`configurationDirectoryName`，取 `?? null`。这个字段在 12.1.4 的 release 里**不存在**，
于是 REA 建出来的目录名和 Ghidra 自己要写的对不上。
补一行（Ghidra 自己的配置文件，可逆）：

```properties
configurationDirectoryName=ghidra_12.1.4_PUBLIC
```

### 坑 3（真凶）：java.exe 写不进 `%TEMP%`

现象：`java_home.save` 报 `FileNotFoundException ... (拒绝访问)`，
但目录明明存在、ACL 是 `Chen:(I)(OI)(CI)(F)`、`canWrite=true`。

实测矩阵（同一个 java.exe）：

| 目标目录 | 结果 |
|---|---|
| 工作区 `oneclick-installer\out` | OK |
| `_third_party\ghidra_12.1.4_PUBLIC` | OK |
| `%TEMP%\...` | **拒绝访问** |
| `%USERPROFILE%` | **拒绝访问** |

Node 和 pwsh 写 `%TEMP%` 都正常，只有 java.exe 不行。
REA 默认把 Ghidra 私有 runtime 建在 `os.tmpdir()`（即 `%TEMP%`），正好踩中。

绕法：把 MCP 的 `TEMP`/`TMP` 指到工作区内的 `_third_party\rea-tmp`，runtime 随之落在工作区，java 就能写。

> 同类现象：自己编译的 EasyX 安装器往 `%TEMP%` 写 `.bat` 也报 `ERROR_ACCESS_DENIED(5)`，
> 所以 `ExtractZip` 的脚本和 tar 日志最后都落在 `out\` 下。

### 坑 4：一次 `dsh_restart` = 重启两次

`dsh_restart` 既立即执行一次重启，又注册一个计划任务 `\dsh_restart_once`
把 **StartBoundary 排到约 5 分钟后**，于是再重启一次。

证据（任务 XML 备份见 `notes\dsh_restart_once-task.xml`）：
- `<Date>2026-10-20T21:50:00</Date>`（我调用 dsh_restart 的时刻）
- `<StartBoundary>2026-10-20T21:55:00</StartBoundary>`
- 实际触发：21:50:50 一次、21:55:55 又一次

那天几次「反复重启」都是这个机制。任务已删除。
**以后要用 dsh_restart，记得它可能会多来一次。**

## 4. 自证：反编译我自己的程序

靶子 `out\PicoPhone-Installer-EasyX.exe`，sha256 `618939d89a...7d8a`。

`trace_feature "SELFTEST-OK"` → 字符串在 `0x140047690`，被 `0x14000beb5` 引用，
所在函数 `FUN_14000b000`（body `0x14000b000–0x14000c199`，4489 字节）。

`procedure_pseudo_code 0x14000b000` 与源码 `SelfTest()` 的对应：

| 伪代码 | 源码 |
|---|---|
| `FUN_140024850(p+(len-4)*2, L"\\out")` | `_wcsicmp(g_root.c_str()+size-4, L"\\out")` |
| `FUN_1400019f0(&s, L"[1] after args\r\n", 0x10)` | `Trace(L"[1] after args\r\n")` |
| `bVar7 = FUN_140009b90()` | `LoadManifest()` |
| `L"\\out\\easyx-selftest.txt"` + `L"\\out"` + `CreateDirectoryW` | 失败分支建目录写文件 |
| `L"LoadManifest failed: payloads\\\\gui-manifest.tsv"`，长度 `0x5e` | 同一字面量，94 字符 |
| `L"payloads="` + `&DAT_140047650`(2 字符) | `L"payloads=" + N + L"\r\n"` |
| 循环 `DAT_14005f560 != DAT_14005f568` | `for (auto& p : g_rows)` |
| `FUN_14000c4e0(...,&local_288,0)` | `Sha256File(path, nullptr)` |
| `pwVar29 = L"FAIL "; if(ok) pwVar29 = L"OK   ";` | `ok ? L"OK   " : L"FAIL "` |
| 十进制除 10 循环 | `std::to_wstring(r.bytes)` |
| `if (bad==0) L"SELFTEST-OK",0xb else L"SELFTEST-FAIL "` | 同一三元表达式（0xb=11） |
| `CreateFileW(...,0x40000000,0,0,2,0x80,0)` | `GENERIC_WRITE, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL` |
| `SetFilePointer(h,0,0,0)` | `SetFilePointer(h,0,nullptr,FILE_BEGIN)` |
| `WriteFile(h,p,(int)len*2,...)` | `t.size()*sizeof(wchar_t)` |
| `uVar33 = bad!=0;` / `else uVar33 = 2;` | `return bad==0?0:1` / `return 2` |

## 5. 现在能做什么、不能做什么

能（Ghidra 12.1.4，Windows P0）：
- `list_procedures` / `list_names` / `list_strings` / `list_segments`
- `analyze_function`、`procedure_pseudo_code`、`procedure_assembly`
- `procedure_callers` / `procedure_callees` / `procedure_references` / `xrefs`
- `search_bytes`、`read_bytes`、`read_function_instructions`
- `trace_feature`、`trace_call_path`、`inspect_native_api`
- `resolve_containing_procedure`、`address_to_file_offset`

不能：
- **改数据库**：`annotate_native_function`、`set_comment` 等 —— Windows Ghidra P0 只读
- 仍是 `not_configured` 的：IDA、JADX、apktool、Kuna、Binwalk/Unblob、TShark、sigrok、pwntools、WABT、Wakaru、JEB、adb

不需要引擎的部分一直可用：PE 资源、Go/Rust 元数据、`.NET` 元数据、Electron fuses、
SQLite、PCAP 摘要、APK/Dart AOT、浏览器/Electron 被动观察。
