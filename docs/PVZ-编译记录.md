# PVZ 复刻工程编译记录（re-plants-vs-zombies）

日期：2026-11-08　结论：**能编译、能启动，但被资源版本卡死 → 放弃**

## 结论先行

复刻工程 `re-plants-vs-zombies` 的目标资源是 **GOTY（1.2.x）**，本机原版资源是 **1.0.0.1051（2009 英文原版）**。
`compiled\reanim\*.compiled` 里的 schema 哈希是按 1.0.0.1051 烘焙的，工程的 `DefMap` 是 GOTY 的结构，两者永远对不上，`DefinitionReadCompiledFile()` 一律返回 false，程序在加载界面弹错并 `exit(0)`。
让代码去兼容旧格式成本过高且没有成功的把握，**按用户决定停在此处，不再继续**。

## 环境

| 项 | 值 |
|---|---|
| 仓库 | `C:\Users\Chen\Desktop\Pico\PicoPhone\_third_party\re-pvz` |
| 生成器 | Visual Studio 17 2022 x64（`cmake` 3.31.5，`C:\Users\Chen\.pico-sdk\cmake\v3.31.5\bin\cmake.exe`） |
| 关键缓存变量 | `CMAKE_CXX_FLAGS=/utf-8`、`CMAKE_C_FLAGS=/utf-8`（必须保留，否则 `LawnApp.cpp:1108` 报 C2001） |
| 资源 | `C:\Program Files (x86)\PopCap Games\Plants vs. Zombies\`（只读，未修改） |
| 运行目录 | `_third_party\re-pvz\run\`（资源的拷贝 + 自编 exe） |

## 构建命令（可复现）

```powershell
$cmake="C:\Users\Chen\.pico-sdk\cmake\v3.31.5\bin\cmake.exe"
$r="C:\Users\Chen\Desktop\Pico\PicoPhone\_third_party\re-pvz"
& $cmake -S $r -B "$r\build" -G "Visual Studio 17 2022" -A x64 -DCMAKE_CXX_FLAGS=/utf-8 -DCMAKE_C_FLAGS=/utf-8
& $cmake --build "$r\build" --config Release --target LawnProject
```

产物：`build\SexyAppFramework.exe`，**3,237,376 字节**（x64 / Windows GUI，导入 `MSVCP140`、`WINMM`、`WS2_32` 等）。

## 遇到的问题与改法

### 1. 链接失败 LNK1181 `..\libjpeg\jpeg-static.lib`（已修）

- 现象：`LINK : fatal error LNK1181: 无法打开输入文件"..\libjpeg\jpeg-static.lib"`
- 原因：不是缺 8 位库——8 位静态库**已经构建**，只是落在按配置名分隔的子目录里（`build\libjpeg\release\jpeg-static.lib`，Windows 大小写不敏感即 `Release\`）。而 `imagelib/CMakeLists.txt` 把文件名写死在 `BINARY_DIR` 根上；zlib 更是**只有 Debug 版** `zlibstaticd.lib`。
- 改法（`SexyAppFramework\imagelib\CMakeLists.txt`）：
  - 原 9–11 行 `set(libjpeg_binary "jpeg-static.lib")` / `zlibstaticd.lib` / `libpng16_staticd.lib` → 改为按配置分的 `*_debug` / `*_release` 两组相对路径：
    `Release/jpeg-static.lib`、`Release/zlibstatic.lib`、`Release/libpng16_static.lib`（Debug 各对应 `Debug/...`）
  - `BUILD_BYPRODUCTS` 同步列出两个配置的路径
  - zlib 的 `BUILD_COMMAND` 补 `--config ${CMAKE_CFG_INTDIR}`：原来没带 `--config`，多配置生成器下永远只构建默认（Debug），这正是 zlib 只有 Debug 库的根因
  - 三个 `IMPORTED_LOCATION` 改成 `IMPORTED_CONFIGURATIONS "Debug;Release"` + `IMPORTED_LOCATION_DEBUG/RELEASE`
- 结果：链接通过，`LNK1181` 消失。

### 2. `LNK4098: 默认库“LIBCMT”与其他库的冲突`（已修）

- 原因：libjpeg-turbo 的静态库默认把 `/MD` 改写成 `/MT`（选项 `WITH_CRT_DLL` 默认 OFF），而工程本身是 `/MD`。跨 CRT 分配/释放内存是隐患。
- 改法：`imagelib/CMakeLists.txt` 给 libjpeg 的 `CMAKE_ARGS` 加 `-DWITH_CRT_DLL=TRUE`，并删除 `libjpeg-src` 的 configure/build/install/done stamp 强制重建。之后警告只剩 gcc 专用的 `/static` 等（MSVC 忽略，无害）。

### 3. 启动弹“Can't find bass.dll”（环境问题）

- 原因：`bass.dll` 是 `LoadLibrary` 动态加载，原版那份是 **x86**，x64 exe 加载不了。
- 处理：把 x64 的 BASS 拷进 `run\bass.dll`（来源 `C:\Program Files (x86)\Pure Codec\x64\Module\Bass64\bass.dll`，230,912 字节；工程 `BassLoader` 需要的导出齐全）。
- 注意：`run\PlantsVsZombies.exe` 是**自编产物**（SHA256 与 `build\SexyAppFramework.exe` 相同），不是原版 exe。

### 4. 启动崩溃 `0xc0000409`（ucrtbase，已修，是真 bug）

- 现象：进程 1–2 秒后退出，无窗口，事件日志 `Application Error ID=1000`，异常码 `0xc0000409`，模块 `ucrtbase.dll` +0x71208。
- 定位：给启动路径加面包屑后，最后一条是 `TodAssert: before TodLog`。
- 原因：`Sexy.TodLib\TodDebug.cpp` 的 `TodLogString()` 里 `fopen` 失败后**没有 return**，继续 `fwrite(..., NULL)` / `fclose(NULL)`，CRT 无效参数处理器直接 `__fastfail`。而日志路径恰好打不开：`C:\ProgramData\\PlantsVsZombies\userdata\log.txt`（公司名为空 + `MkDir` 不建父目录）。
- 改法：失败分支加 `return;`（真 bug，建议保留）。`fopen` 失败只降级为“无日志”，不再崩。
- 结果：程序能走过初始化，进到加载界面。

### 5. 卡死点：`compiled\reanim\LoadBar_sprout.reanim.compiled` 校验失败（未修，放弃）

- 现象：弹窗 `missing resource compiled\reanim\LoadBar_sprout.reanim.compiled`（截图：`PVZ-缺资源弹窗.png`），随后 `exit(0)`。
- 关键：**文件是存在的**，`Sexy.TodLib\Definition.cpp:1326-1331`（原版执行分支）直接 `DefinitionReadCompiledFile()`，失败就报“missing resource”，文案误导。
- 文件头是好的：`D4 FE AD DE`（cookie `0xDEADFED4` ✔）、未压缩长度 `11682`、后接 zlib 流 `78 9C`。
- 真正原因在 `Definition.cpp:607` 的 schema 哈希比较：
  ```
  storedHash=B393B4C0   (1.0.0.1051 生成时写入)
  calcHash  =09E8BDF2   (本工程 DefMap 计算)
  ```
  哈希是对 `DefMap` 字段名/取值做 crc32，字段集一变就全变——即**资源版本（1.0.0.1051）与工程目标（GOTY 1.2.x）的 reanim 结构不一致**。
- 尝试过（未成功）：在 `DefinitionCompileAndLoad` 里加“预编译文件被拒 → 回退到从 `main.pak` 里的 XML 现场编译”（即工程 `_DEBUG` 分支的能力），日志显示确实进入了回退，但仍再次报同一资源缺失（XML 编译路径在该资源上同样不认）。
- 结论：走“让代码兼容旧格式”的路代价不可控，停止。

## 运行时现象时间线

1. 无 bass.dll → 弹 `Can't find bass.dll.`
2. 换 x64 bass → 1.6 秒静默崩溃（`0xc0000409`）
3. 修 `TodLogString` → 能过初始化，进加载界面
4. 加载界面弹 `missing resource compiled\reanim\LoadBar_sprout.reanim.compiled` → `exit(0)`
5. 最终窗口未出现，无游戏画面截图

## 当前仓库改动（未回滚，按用户要求保留文件）

| 文件 | 内容 |
|---|---|
| `SexyAppFramework/imagelib/CMakeLists.txt` | 上述 #1 #2 的正式修复 |
| `Sexy.TodLib/TodDebug.cpp` | `TodLogString` 补 `return`（正式修复）；另有启动面包屑 `BootTrace`（临时诊断） |
| `Sexy.TodLib/Definition.cpp` | 哈希值打印、XML 回退尝试（临时诊断/未成功） |
| `main.cpp`、`LawnApp.cpp`、`SexyAppFramework/SexyAppBase.cpp` | 启动面包屑 `BootTrace`（临时诊断） |

回滚诊断代码（保留 CMake 修复）：

```powershell
git -C <repo> checkout -- main.cpp LawnApp.cpp SexyAppFramework/SexyAppBase.cpp Sexy.TodLib/TodDebug.cpp Sexy.TodLib/Definition.cpp
```

注意：这条命令会连 `TodLogString` 的真修复一起回滚；要保留修复就把 `TodDebug.cpp` 从该命令里去掉。

诊断产物：`run\boot_trace.txt`（启动面包屑，含每个 reanim 的哈希对）。

## 遗留 / 后续可选

- 若要继续：需要 **GOTY 1.2.0.1065/1073 的资源**，或给工程补一个真正的 1.0.0.1051 兼容层（放宽哈希 + 按旧布局读取字段 + 缺失字段默认值），后者工作量大、风险高。
- `run\` 目录（资源拷贝 + 自编 exe + x64 bass.dll）保留，可随时再试。
- 未修改 `C:\Program Files (x86)\PopCap Games\Plants vs. Zombies\` 任何内容。
- 无残留游戏进程（已清理）。
