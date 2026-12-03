# 设计说明

## 一句话

一个 EXE：双击 → 自解包 → 校验（sha256，缺件即拒）→ 静默安装 Node / CMake / Ninja / Python / MSVC+SDK / DSH →
生成 `vcvars.cmd` → 自检 → 打印结果。**安装期零联网。**

## 为什么不用官方安装器

| 方案 | 结论 |
|---|---|
| VS Build Tools 官方引导器 `--layout` | 不可用：必弹 MOTW 确认框；内部下载引擎依赖 Schannel/BITS，沙箱令牌下报 `安全包中没有可用的凭据` / `E_ACCESSDENIED`；`--lang zh-CN en-US` 会 `exit=87` |
| 7-Zip SFX | 不可用：本机没有 7-Zip，且会多一个分发依赖 |
| **自研 SFX 引导器（采用）** | 10 KB C# 编译产物 + 追加 zip + 16 字节页脚；解包用 .NET `ZipFile`，无外部依赖 |
| **免安装 MSVC + SDK（采用）** | 从本机 VS 搬 `VC\Tools\MSVC\*` 与 `Windows Kits\10\{Include,Lib}`，`vcvars.cmd` 设环境；无弹窗、不需管理员装 VS |

## 载荷

| id | 来源 | 安装方式 | 目标 |
|---|---|---|---|
| `node` | nodejs.org LTS MSI | `msiexec /qn` | 系统 |
| `cmake` | GitHub release MSI | `msiexec /qn ADD_CMAKE_TO_PATH=System` | 系统 |
| `python` | python.org amd64 exe | `/quiet InstallAllUsers=1 PrependPath=1` | 系统 |
| `ninja` | 本机 `.pico-sdk` 的 `ninja.exe` | `copy-file` | `%ProgramFiles%\ninja` + 机器 PATH |
| `dsh` | 本机全局 prefix（tar） | `zip-to` | `%ProgramFiles%\dsh` + 机器 PATH |
| `dsh-profile` | `DSH_HOME\profiles\web`（tar） | `zip-to` | `%DSH_HOME%\profiles` |
| `msvc-tools` | 本机 `VC\Tools\MSVC\<ver>` | `zip-to` | `%ProgramFiles%\PicoPhone\msvc\tools` |
| `winsdk` | 本机 `Windows Kits\10\{Include,Lib}` | `zip-to` | `%ProgramFiles%\PicoPhone\msvc\sdk` |

## 不变量

1. **fail closed**：任一载荷缺失或 sha256 不符 ⇒ 不安装、非零退出。
2. **幂等**：`Test-Installed` 命中则跳过（`-Force` 重装）。
3. **可审计**：`%ProgramData%\PicoPhone-Oneclick\logs\setup-<ts>.log` 逐行记录。
4. **不弹窗**：子进程 `UseShellExecute=false`；不调用任何会弹 UI 的引导器。
5. **不联网**：setup 脚本内无网络调用（`-Check` 可审计）。

## 流程

```powershell
# 构建机（联网，一次性）
node build\fetch.mjs                  # node / cmake / python / ninja
pwsh -File build\pack-dsh.ps1         # tar: DSH 全局 prefix + profile 种子
pwsh -File build\pack-msvc.ps1        # tar: MSVC + Windows SDK（本机搬）
pwsh -File build\make-bundle.ps1      # 编译 Boot.cs → out\PicoPhone-Setup.exe

# 目标机（离线）
out\PicoPhone-Setup.exe               # 双击
out\PicoPhone-Setup.exe -Check        # 只核对，不动系统
```