# oneclick-installer —— PicoPhone 超级安装包（任务 2）

一次运行、**全程离线**、把一台干净的 Windows 变成"能跑 PicoPhone / DeepSeek Harness"的工作站：

| 组件 | 静默安装方式 | 校验 |
|---|---|---|
| Visual Studio Build Tools 2022（VC++ 工作负载 + Windows SDK） | 离线 layout 里的 `vs_BuildTools.exe --quiet --wait` | `vswhere` 找到 VC.Tools |
| CMake | MSI `/qn ADD_CMAKE_TO_PATH=System` | `cmake --version` |
| Ninja | 解压 zip 到 `%ProgramFiles%\ninja` + 机器 PATH | `ninja --version` |
| Python 3 | `python.exe /quiet InstallAllUsers=1 PrependPath=1` | `python --version` |
| Node.js LTS | MSI `/qn` | `node -v` / `npm -v` |
| DeepSeek Harness（含 `web` profile 的 node_modules 种子） | 解压预装 prefix + profile 种子 | `dsh --version` |

## 目录

```
oneclick-installer/
├─ sources.json           # 要下载什么（版本在这里改）
├─ build/
│  ├─ fetch.ps1           # 【构建期·联网】下载所有载荷 → payloads/ + 生成 manifest.lock.json（含 sha256）
│  └─ make-bundle.ps1     # 【构建期】把 payloads/ + setup/ 打成单文件 EXE（7z SFX）
├─ setup/
│  ├─ setup.cmd           # SFX 入口：提权后跑 setup.ps1
│  └─ setup.ps1           # 【安装期·离线】校验 → 安装 → 刷 PATH → 自检
├─ payloads/              # 载荷（不入库，见 .gitignore）
└─ out/                   # 产物（单文件 EXE，不入库）
```

## 两条使用线

**构建机（有网）**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File build\fetch.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File build\make-bundle.ps1
# 产物：out\PicoPhone-Setup.exe
```

**目标机（无网）**

```powershell
# 直接双击 out\PicoPhone-Setup.exe，或：
.\PicoPhone-Setup.exe
# 只想核对载荷、不动系统：
.\oneclick-installer\setup\setup.cmd -Check
```

## 硬约束（设计前提）

1. **安装期绝不联网**：`setup.ps1` 只读 `payloads/`，缺件或 sha256 不符 ⇒ **拒绝安装**（fail closed），不降级去下载。
2. **幂等**：已装的组件版本 ≥ 目标就跳过；重复运行不产生副作用。
3. **全程日志**：`%ProgramData%\PicoPhone-Oneclick\logs\setup-<时间>.log`。
4. **可审计**：`manifest.lock.json` 记录每个载荷的来源 URL、版本、大小、sha256；安装器按它校验。

## 还没做（下一步）

- `make-bundle.ps1` 的 7z SFX 封装与图标
- 首次运行的 API key 注入（DSH 的 key 不能进安装包，需现场填）
- 干净虚拟机上的端到端验收（当前只有本机 + `-Check` 干跑）

## 设计变更：不再用 VS 官方引导器（2026-10-18）

原计划用 `vs_BuildTools.exe --layout` 生成离线包，实测在自动化环境下不可行，**已放弃**：

- 引导器要求 UI 确认（MOTW「打开文件 - 安全警告」），每次跑都弹窗；
- 它内部的下载引擎依赖 Schannel 与 BITS：DSH 沙箱令牌下分别报
  `安全包中没有可用的凭据` 与 `E_ACCESSDENIED (0x80070005)`；
- 即便放开沙箱，`--lang zh-CN en-US` 这种写法会返回 `exit=87 (ERROR_INVALID_PARAMETER)`。

**改为「搬本机现成的 MSVC + Windows SDK」**（`build/pack-msvc.ps1`）：

| 载荷 | 来源 | 安装位置 |
|---|---|---|
| `msvc-tools.zip` | `…\VC\Tools\MSVC\<ver>\{bin,include,lib}` | `%ProgramFiles%\PicoPhone\msvc\tools` |
| `winsdk.zip` | `C:\Program Files (x86)\Windows Kits\10\{Include,Lib}` | `%ProgramFiles%\PicoPhone\msvc\sdk` |

安装完 `setup.ps1` 生成 `%ProgramFiles%\PicoPhone\msvc\vcvars.cmd`，构建前

```cmd
call "%ProgramFiles%\PicoPhone\msvc\vcvars.cmd"
```

即可得到 `cl / link / cmake / ninja` 全套环境，**不需要管理员装 VS、不联网、不弹窗**。

> 许可提示：VS 构建工具的分发受 Visual Studio 许可约束；本载荷定位是「同一使用者的多台机器之间
> 备份/复制」，若要对外分发请改用官方安装器。
## profile 种子的坑（2026-10-18）

`C:\固态盘秘钥\.dsh\profiles\web` 的 `node_modules` 只有 **21 MB / 1015 文件** —— 以为是链接断链，
实际是"第三方插件本来就小"：`@deepseek-ai/dsh-base`、`dsh-web-app` 这些 **bundle 从 dsh 安装树解析**，
profile 里只装第三方插件（wechat / whale / routing-suite / dshmarket / our-free-model + `dsh-web`），
pnpm 实装后就是 20.7 MB ✓。

`build/pack-profile2.ps1` 的做法（**采用**）：
1. 只拷元数据（package.json / pnpm-lock / cordis*.yml）；
2. 去掉 `link:` 依赖（`@local/*`、`dsh-picophone`，新机器上没有那些路径）及其 bundles；
3. 在临时目录 `pnpm install --ignore-scripts --prefer-offline`（8.9 s，真文件）；
4. tar → `payloads\dsh-profile.zip`（9.6 MB）。

`build/pack-profile.ps1`（复制法）保留作对照：它只拿到链接，不采用。
## 交付状态（2026-10-18 20:18 实测通过）

**产物**：`out\PicoPhone-Setup-1018-201540.exe` —— **2262.2 MB**，sha256 `5cc79aa4b08dfd3a7f2df96c4aaadfed87708cf4ff4d88a4adf3bf34f306495c`

**端到端验收**（`exe -Check`，解包 → 校验 → 计划 → 退出）：

```
13/13 载荷 sha256 全过，合计 2.21 GB
cmake/python/node/dsh 已装→跳过；ninja/msvc-tools/winsdk/dsh-profile/picotool/openocd/putty/zadig/pico-sdk → 将安装
[setup.cmd] exit=0
```

| id | 体积 | 来源 | 安装方式 |
|---|---|---|---|
| cmake | 32.3 MB | GitHub release | MSI 静默 |
| python | 25.7 MB | python.org | 官方 exe 静默 |
| node | 31.8 MB | nodejs.org LTS 24.22.0 | MSI 静默 |
| ninja | 0.6 MB | 本机 `.pico-sdk\ninja\v1.13.2` | copy-file + PATH |
| dsh | 217 MB | 本机全局 prefix | zip-to `%ProgramFiles%\dsh` + PATH |
| dsh-profile | 9.6 MB | 本机 profile 经 pnpm 实装 | zip-to `%DSH_HOME%\profiles\web` |
| msvc-tools | 1181.2 MB | 本机 VS `VC\Tools\MSVC\14.44.35207` | zip-to `%ProgramFiles%\PicoPhone\msvc\tools` |
| winsdk | 446.4 MB | 本机 `Windows Kits\10\{Include,Lib}` | zip-to `...\msvc\sdk` |
| picotool | 1.5 MB | 本机 `.pico-sdk\picotool\2.1.1` | zip-to + PATH |
| openocd | 7.8 MB | 本机 `.pico-sdk\openocd\0.12.0+dev` | zip-to + PATH |
| pico-sdk | 299.8 MB | 本机 `.pico-sdk\sdk` | zip-to + `PICO_SDK_PATH` |
| putty | 3.2 MB | 本机 `C:\putty-x64-0.82-cn1` | zip-to + PATH |
| zadig | 5.1 MB | 本机 `Downloads\zadig-2.9.exe` | copy-file |

## 又踩的四个坑（都已修）

1. **`setup.ps1` 必须带 UTF-8 BOM**：PS 5.1 按 GBK 读无 BOM 的 UTF-8 ⇒ 中文注释把引号弄乱 ⇒ 解析失败。
2. **脚本不能从桌面/OneDrive 重定向路径运行**：`powershell -File` 报 `AuthorizationManager check failed`
   （是路径问题，不是签名问题）。⇒ `setup.cmd` 先把脚本复制到 `%LOCALAPPDATA%\Temp` 再执行。
3. **必须把 `PSModulePath` 钉回 5.1 的内置模块目录**：继承 pwsh 7 的模块路径时，5.1 加载不到
   `Microsoft.PowerShell.Utility` ⇒ `Get-FileHash` 变成"未识别的命令"。
4. **不要 Remove-Item 一个可能被占用的 2 GB 产物**：实测会挂死 5 分钟以上；改为"目标名不存在才用原名，
   否则加时间戳另存"，拼接用 `cmd /c copy /b`（12 秒）而不是 .NET 流拷贝。
## 图形界面（2026-10-20）

提供了两版，功能一致：**勾哪个装哪个** + **并行安装**（每项独立进度条）+ **装的过程中还能继续勾选加入队列**。

| 版本 | 产物 | 依赖 | 说明 |
|---|---|---|---|
| EasyX 原生版 | `out\PicoPhone-Installer-EasyX.exe`（358 KB） | 无（`/MT` 静态链接 + EasyX 静态库） | 按用户建议走本机 EasyX；界面 100% 自绘（暗色 + 青色进度条） |
| WinForms 版 | `out\PicoPhone-Installer.exe`（32.5 KB） | .NET Framework 4.x | 真控件；`--selftest` / `--smoke` 无窗口自检 |

**构建**

```powershell
pwsh -File build\build-gui-easyx.ps1     # EasyX 版（vcvars64 + cl + EasyXw.lib）
pwsh -File build\build-gui.ps1           # WinForms 版（csc）
```

EasyX 版要点（踩过的）：
- 用**控制台子系统** + `main()`（EasyX 的常规用法）；用 `WinMain` + `/SUBSYSTEM:WINDOWS` 会启动即崩；
- EasyX 的库在 `VC\Auxiliary\VS\lib\x64\EasyXw.lib`，**不在默认 LIB 路径**，要写全路径；
- 需要 `NOMINMAX`（否则 `std::max` 被 windows.h 的宏打掉）、`shlobj.h`（SHGetFolderPath）、`advapi32.lib`（SID 相关）；
- `Row` 含 `atomic`/`mutex` ⇒ 不可拷贝/移动 ⇒ 容器用 `std::vector<std::unique_ptr<Row>>`。

**自检**

```
out\PicoPhone-Installer-EasyX.exe --selftest    # 只校验哈希，不安装；结果也写到 out\easyx-selftest.txt
out\PicoPhone-Installer.exe --selftest / --smoke
```