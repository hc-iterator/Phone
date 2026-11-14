# Plants vs. Zombies（LawnCPP 反编译复刻版）编译与运行记录

- 日期：2026-11-08
- 目标：把 `_third_party\LawnCPP` 编成可执行文件，用原版 1.0.0.1051 资源跑起来，供验证原版老 bug 是否被忠实保留
- 结论：**编译成功、运行成功**。最终产物 `run\LawnProject.exe`（x86，5,138,432 字节 / 4.90 MB），能显示标题画面并进入主菜单
- 证据截图：`docs\PVZ-LawnCPP主界面.png`（标题画面）、`docs\PVZ-LawnCPP主菜单.png`（主菜单 NEW USER 对话框）

---

## 1. 环境

| 项 | 值 |
| --- | --- |
| 操作系统 | Windows（64 位，中文区域，代码页 936） |
| 编译器 | Visual Studio 2022 Professional，MSBuild 17.14.51+25f168cee |
| 工具集 | v143（工程自带），平台 Win32 |
| 源码 | `C:\Users\Chen\Desktop\Pico\PicoPhone\_third_party\LawnCPP`（git 仓库，工作区干净） |
| 源码编码 | 已从 GB2312 转 UTF-8，**无 BOM**，共 59 个文件含非 ASCII 字符 |
| 原版资源 | `C:\Program Files (x86)\PopCap Games\Plants vs. Zombies\`（**只读引用，全程未修改**） |
| 解决方案 | `PlantsVsZombies.sln`，仅含一个工程 `SexyAppFramework\SexyAppBase.vcxproj`（工程名 LawnProject），配置 `Debug|Win32` / `Release|Win32` |

工程关键配置（`SexyAppFramework\SexyAppBase.vcxproj`）：`ConfigurationType=Application`、`CharacterSet=MultiByte`、`PlatformToolset=v143`、Release 使用 `MultiThreaded` 运行库 + `WholeProgramOptimization=true`（即 /GL）、无预编译头。

---

## 2. 资源准备（拷贝，不是修改原版）

原版目录结构：

```
compiled\ (250)  data\ (42)  images\ (271)  particles\ (79)  properties\ (5)  reanim\ (1599)  sounds\ (170)
bass.dll (92216 B)  main.pak (25020446 B)  PlantsVsZombies.exe (1.0.0.1051)
```

创建 `_third_party\LawnCPP\run\`，从原版目录**复制**下列内容进去：

| 来源 | 是否必需 | 说明 |
| --- | --- | --- |
| `properties\` | 必需 | 内含 `resources.xml`、`LawnStrings.txt` 等；`main.cpp:30` 靠它决定工作目录 |
| `bass.dll` | 必需 | 音频 |
| `main.pak` | 按 README 需要 | 但本机这份 pak 无法被 LawnCPP 读取（见 4.1），实际起作用的是散装资源 |
| `compiled\ data\ images\ particles\ reanim\ sounds\` | **实际必需** | 共约 24 MB；本机必须靠这些散装文件才能加载资源 |

---

## 3. 编译命令

### 3.1 第一次：原样编 Release|Win32（失败，编码问题）

```powershell
$msb = 'C:\Program Files\Microsoft Visual Studio\2022\Professional\MSBuild\Current\Bin\MSBuild.exe'
$src = 'C:\Users\Chen\Desktop\Pico\PicoPhone\_third_party\LawnCPP'
& $msb "$src\PlantsVsZombies.sln" /t:Build /p:Configuration=Release /p:Platform=x86 /m /v:minimal /nologo
```

结果：**失败，退出码 1**。错误全部是同一类：

```
C2001: 常量中有换行符        （4 处）
C1057: 意外的文件结尾...      （4 处）
C1071: 注释中遇到意外的文件结尾（2 处）
```

原因：源码是 UTF-8 无 BOM，MSVC 默认按系统代码页（936/GBK）解释源文件，中文字符被拆错，于是常量/注释「断行」。工程里没有 `/utf-8` 或 `/source-charset` 选项。

### 3.2 修正：用外部 props 追加编码选项（不改工程文件）

新建 `%TEMP%\lawncpp_utf8.props`（内容见文末附录，正式副本另存为 `docs\PVZ-LawnCPP-build.props`）：

```xml
<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <ItemDefinitionGroup>
    <ClCompile>
      <AdditionalOptions>/source-charset:utf-8 /execution-charset:gbk %(AdditionalOptions)</AdditionalOptions>
    </ClCompile>
  </ItemDefinitionGroup>
</Project>
```

选择 `/execution-charset:gbk` 而不是简单 `/utf-8`：保持与原版一致的可执行字符集（API 走 ANSI/GBK），避免影响游戏对文件名的处理。

编译命令：

```powershell
& $msb "$src\PlantsVsZombies.sln" /t:Build /p:Configuration=Release /p:Platform=x86 `
  /p:ForceImportBeforeCppTargets="$env:TEMP\lawncpp_utf8.props" /m /v:minimal /nologo
```

结果：**编译成功，退出码 0**，仅有警告（C4091/C4150/C4267/C4700/C4715 等，属反编译代码遗留，不影响链接）。
产物：`Release\LawnProject.exe`，4,436,992 字节，x86。

### 3.3 Debug|Win32（编得出来，但一启动就断言）

```powershell
& $msb "$src\PlantsVsZombies.sln" /t:Build /p:Configuration=Debug /p:Platform=x86 `
  /p:ForceImportBeforeCppTargets="$env:TEMP\lawncpp_utf8.props" /m /v:minimal /nologo
```

结果：编译成功，`Debug\LawnProject.exe`，7,780,352 字节。但启动即弹：

```
Microsoft Visual C++ Runtime Library
Debug Assertion Failed!
File: minkernel\crts\ucrt\src\appcrt\stdio\fwrite.cpp
Line: 35
Expression: stream != nullptr
```

原因：Debug 配置在 `main.cpp:15-21` 里 `AllocConsole()` 后用 `freopen_s` 重开 `CONIN$`/`CONOUT$`，一旦标准输出被重定向（或控制台不可用），`stdout` 仍是空指针，而 Debug 版任何 `fwrite/fprintf` 都会触发该断言。这与工程 README 记载的 Debug 版已知问题（从 main.pak 读资源失败、制作人员名单歌曲崩溃）属同一类：**Debug 配置不可用于验收**。

截图：`docs\PVZ-LawnCPP-Debug断言.png`

### 3.4 最终方案：Release|Win32 + 关闭 /GL

在 props 里追加 `<WholeProgramOptimization>false</WholeProgramOptimization>`，然后：

```powershell
& $msb "$src\PlantsVsZombies.sln" /t:Rebuild /p:Configuration=Release /p:Platform=x86 `
  /p:ForceImportBeforeCppTargets="$env:TEMP\lawncpp_utf8_nogl.props" /m /v:minimal /nologo
```

结果：**成功，退出码 0**。产物 `Release\LawnProject.exe`，5,138,432 字节（关闭 /GL 后体积变大、不再做跨模块内联）。

---

## 4. 运行过程中遇到的问题

### 4.1 第一次启动：`missing resource compiled\reanim\LoadBar_sprout.reanim.compiled`

现象：exe 起来后立刻弹错误框（截图 `docs\PVZ-LawnCPP-缺少资源错误.png`），点确定后 `exit(0)`。

排查：

1. 该弹框来自 `Sexy.TodLib\Definition.cpp:972`（Release 分支 `#else`，`TodErrorMessageBox(...)` 后 `exit(0)`）。路径由 `Definition.cpp:556-559` 拼成：`"compiled\\" + XML路径 + ".compiled"`。
2. 确认磁盘上 `run\compiled\reanim\LoadBar_sprout.reanim.compiled` **存在**，且格式正确：头部 `D4 FE AD DE`（cookie `0xDEADFED4`，见 `Definition.cpp:478`）+ 未压缩长度 + zlib 头 `78 9C`。
3. 检查 `main.pak`：文件头是 `37 BD 37 4D F7 F7 F7 F7 ...`。`PakInterface.cpp:80` 要求 magic 为 `0xBAC04AC0`，而把整份文件异或 `0xF7` 后正好得到 `0xBAC04AC0`、版本 0，能正常解析出 **2413 条记录**（reanim 1599 / images 271 / compiled 250 / sounds 170 / particles 79 / data 42 / properties 2）。

结论：**本机这份 `main.pak` 是被 XOR(0xF7) 加密过的重打包版本，LawnCPP 的 PakInterface 只认明文 pak**，所以 `AddPakFile("main.pak")`（`SexyAppBase.cpp:6119`）失败，游戏只能走散装文件路径。于是把原版目录里已解包的 `compiled\ data\ images\ particles\ reanim\ sounds\` 一并拷进 `run\`（约 24 MB）。

> 顺带确认：这份 pak 里 `reanim\` 目录下全是 png（1578 个），**没有 `.reanim` XML**，因此 Debug 版「从 XML 现场编译定义」的兜底路子在这份资源上也不成立。

### 4.2 补齐散装资源后仍报同一错误 → 定位到 /GL 优化

现象：资源齐了（250 个 `.compiled` 全在），干净编译的 Release exe 仍然 3/3 次启动都弹同一个 `missing resource ...`；同一份源码**只要多加几行日志代码**重编，就能 250/250 全部加载成功（日志显示 `stage=100`、`stored=0xB393B4C0` 与 `calc=0xB393B4C0` 一致）。

判定：这是**优化敏感的未定义行为**——Release 默认 `/GL`（全程序优化）下二进制布局一改就翻转，说明反编译代码里存在未初始化内存/严格别名之类的隐患。**不是资源缺失、不是路径问题**。

验证与控制变量：
- 干净源码 + `/GL` → 3 次启动全失败；
- 干净源码 + 加日志（仅日志，无逻辑改动）→ 3 次启动全成功；
- 干净源码 + `/GL` 关闭（`WholeProgramOptimization=false`）→ 3 次启动全成功，稳定进入主菜单。

最终采用「关闭 /GL」这一构建配置解决（源码零改动，`git status` 只有未跟踪的 `run\`）。

> 排查过程中曾在 `Sexy.TodLib\Definition.cpp` 的 `DefinitionReadCompiledFile()` 内临时加过诊断日志/弹框，**已用 `git checkout -- Sexy.TodLib/Definition.cpp` 全部回滚**，工作区干净。

### 4.3 窗口不出现 / 最小化

- 从 PowerShell 用 `Start-Process` 拉起时，若不给子进程重定向 stdio，继承的管道句柄会让调用方挂住，进程也可能被连带收掉。**给 `-RedirectStandardOutput/-RedirectStandardError` 后稳定**。
- 游戏窗口出现后有时是**最小化**状态（`PrintWindow` 拿不到内容，DWM 不合成）。用 `ShowWindow(hwnd, SW_SHOWNOACTIVATE=4)` 还原即可，不抢焦点。
- 游戏窗口默认落在第二显示器区域（本次是 `@1064,169`，800×600 客户区）。

---

## 5. 产物

| 项 | 值 |
| --- | --- |
| 交付 exe | `C:\Users\Chen\Desktop\Pico\PicoPhone\_third_party\LawnCPP\run\LawnProject.exe` |
| 大小 | 5,138,432 字节（4.90 MB） |
| 架构 | x86（PE machine = 0x014C），与原版 32 位一致 |
| SHA-256 | `3CD5002616053F820B2977D96E1A0BEE70D7A36F7919AA14C9C3CD43F07E43B2` |
| 构建时间 | 2026-11-08 17:24:11 |
| 中间产物 | `Release\LawnProject.exe`（同一文件）、`Release\LawnProject.pdb` |
| Debug 产物 | `Debug\LawnProject.exe`（7,780,352 B，会断言，**不要用**）、`Debug\LawnProject_dbg.exe`（同一份拷贝） |

`run\` 目录内容：`compiled\`(250) `data\`(42) `images\`(271) `particles\`(79) `properties\`(5) `reanim\`(1599) `sounds\`(170)、`bass.dll`、`main.pak`、`LawnProject.exe`，以及若干运行日志（`stdout.log`、`stderr.log`、`debug.log`）。

---

## 6. 运行现象（验收）

1. 标题画面完整渲染，无黑屏、无花屏：`docs\PVZ-LawnCPP主界面.png`（“PLANTS vs. ZOMBIES / CLICK TO START!”）。
2. 点击后进入主菜单，弹出 NEW USER 取名对话框，墓碑菜单（ADVENTURE / OPTIONS / HELP / QUIT）可见：`docs\PVZ-LawnCPP主菜单.png`。
3. 进程稳定（`Responding=True`），无崩溃、无控制台报错（`stdout.log`/`stderr.log` 均为 0 字节）。
4. 音频依赖 `bass.dll`，已拷贝；未单独验证声音。

---

## 7. 如何复现

```powershell
# 1) 准备 run 目录（原版目录只读，只做拷贝）
$pvz = 'C:\Program Files (x86)\PopCap Games\Plants vs. Zombies'
$run = 'C:\Users\Chen\Desktop\Pico\PicoPhone\_third_party\LawnCPP\run'
New-Item -ItemType Directory -Path $run -Force | Out-Null
Copy-Item "$pvz\properties" $run -Recurse -Force
Copy-Item "$pvz\bass.dll"   $run -Force
Copy-Item "$pvz\main.pak"   $run -Force
'compiled','data','images','particles','reanim','sounds' | ForEach-Object {
  Copy-Item "$pvz\$_" $run -Recurse -Force
}

# 2) 编译（props 见 docs\PVZ-LawnCPP-build.props）
$msb = 'C:\Program Files\Microsoft Visual Studio\2022\Professional\MSBuild\Current\Bin\MSBuild.exe'
$src = 'C:\Users\Chen\Desktop\Pico\PicoPhone\_third_party\LawnCPP'
& $msb "$src\PlantsVsZombies.sln" /t:Rebuild /p:Configuration=Release /p:Platform=x86 `
  /p:ForceImportBeforeCppTargets="C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\PVZ-LawnCPP-build.props" /m /v:minimal /nologo

# 3) 拷贝产物并按 run 为工作目录启动（工作目录必须是 run，见 main.cpp:30）
Copy-Item "$src\Release\LawnProject.exe" "$run\LawnProject.exe" -Force
Start-Process -FilePath "$run\LawnProject.exe" -WorkingDirectory $run `
  -RedirectStandardOutput "$run\stdout.log" -RedirectStandardError "$run\stderr.log"
```

或者直接双击 `run\LawnProject.exe`（工作目录自然是 run）。

---

## 8. 未修改的东西 / 注意事项

- `C:\Program Files (x86)\PopCap Games\Plants vs. Zombies\` **全程只读引用**，未写入、未改名、未删除（`main.pak` 等文件哈希未变）。
- 仓库源码**零改动**：临时诊断代码已回滚，`git status` 仅显示未跟踪的 `run\`。
- 唯一的「改动」是仓库外的 MSBuild 属性文件（`%TEMP%\lawncpp_utf8*.props`，正式副本 `docs\PVZ-LawnCPP-build.props`），不影响工程本身。
- 若重新完整构建后仍偶发 `missing resource compiled\...`，优先怀疑 /GL 又把未定义行为编坏：确认 props 生效（关闭 /GL），或改用 Debug 版的思路重编（但 Debug 版本身有断言问题）。
- 工程 README 记载的已知问题（Debug 从 main.pak 读资源失败、Debug 制作人员名单歌曲崩溃）与本机无关路径一致，可作为「原版行为保真」讨论的参照。

---

## 附录 A：`docs\PVZ-LawnCPP-build.props` 内容

```xml
<?xml version="1.0" encoding="utf-8"?>
<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <ItemDefinitionGroup>
    <ClCompile>
      <AdditionalOptions>/source-charset:utf-8 /execution-charset:gbk %(AdditionalOptions)</AdditionalOptions>
      <WholeProgramOptimization>false</WholeProgramOptimization>
    </ClCompile>
  </ItemDefinitionGroup>
</Project>
```

## 附录 B：构建日志位置

- `_third_party\LawnCPP\build_console.log`、`build_release.log`、`build_plain.log`：本轮编译的控制台与 MSBuild 日志
- `run\stdout.log`、`run\stderr.log`：运行时的标准输出/错误（Release 版无输出，均为 0 字节）
