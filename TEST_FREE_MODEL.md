# TEST_FREE_MODEL.md — PIO wrap 落地核查

> 2026-10-23 · 只读核查，**未改任何源码**
> 结论：**指令级数值与文档一致；C 固件层找不到实现；「省 2 条 jmp / 每圈省 2 周期」只在特定拼接模型下成立，运行时未验证。**

## 1. 被核查文档

| 绝对路径 | 大小 | 最后修改 |
|---|---:|---|
| `C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap.md` | **6542 B** | **2026-10-23 17:45:29 +0800** |

被核对的说法在第 57–68 行：「jmp 版 8 条 / 8 周期 / 2 个 jmp」「wrap 版 6 条 / 6 周期 / 0 个 jmp」「每圈省 2 周期 + 2 指令槽」。

## 2. 实现源码

**找不到 `.c` 实现。** 只有 `.pio` 源与 `pioasm` 自动生成的 `.h`/`.hex`：

| 文件 | 大小 | mtime |
|---|---:|---|
| `...\docs\实验\PIO_wrap_src\two_stage_jmp.pio` | 158 B | 2026-10-23 17:45:14 |
| `...\docs\实验\PIO_wrap_src\two_stage_wrap.pio` | 124 B | 2026-10-23 17:45:14 |
| `...\docs\实验\PIO_wrap_src\two_stage_jmp.h` | 1543 B | 2026-10-23 17:45:14 |
| `...\docs\实验\PIO_wrap_src\two_stage_wrap.h` | 1446 B | 2026-10-23 17:45:14 |
| `...\docs\实验\PIO_wrap_src\two_stage_jmp.hex` | 48 B | 2026-10-23 17:45:14 |
| `...\docs\实验\PIO_wrap_src\two_stage_wrap.hex` | 36 B | 2026-10-23 17:45:14 |

（`...` = `C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode`；完整路径见 §4。）

`.h` 里的相关符号（均为自动生成，不是手写逻辑）：
`two_stage_jmp_program_instructions[]`、`two_stage_jmp_program`、`two_stage_jmp_program_get_default_config(uint offset)`；
`two_stage_wrap_program_instructions[]`、`two_stage_wrap_program`、`two_stage_wrap_program_get_default_config(uint offset)`。

**没有 C 代码引用它们**：排除 `third_party` 搜 `two_stage` / `PIO_wrap_src` 只命中实验文件本身；`CMakeLists.txt` 未接入。`git status` 显示 `?? docs/实验/`，`git log -- docs/实验` 为空 ⇒ **未提交、未接入构建**；仓库内找不到上机记录（是否曾单独烧写：**未验证**）。
项目里真正调用 `sm_config_set_wrap()` 的 C 代码是 `src\hstx_copy.c:118,327,343,404,454` 与 `src\pio_dma_bench.c:83,367`，均不属于本实验。

## 3. 逐条核对

| 文档说法 | 代码证据 | 判定 |
|---|---|---|
| jmp 版 8 条指令 | `two_stage_jmp.pio:3-11`；`two_stage_jmp.h:19-30`；`.hex` 8 行 | ✅ 一致 |
| jmp 版 2 个 jmp | 指令 3 `jmp stage_b`（`0x0004`，目标即下一条 4）；指令 7 `jmp 0`（`0x0000`） | ✅ 字面一致 |
| wrap 版 6 条、0 个 jmp | `two_stage_wrap.pio:2-9`；`two_stage_wrap.h:19-28`；`.hex` 6 行 | ✅ 一致 |
| WRAP_TOP 7 / 5 | `two_stage_jmp.h:16`、`two_stage_wrap.h:16`；配置在 `.h:45` / `.h:43` | ✅ 一致 |
| 「省 2 条 jmp」 | 字面 2 条 jmp 不存在；但 `jmp stage_b` 的目标是**紧接的下一条指令**（`two_stage_jmp.pio:6-7`）⇒ 两阶段本就连续时，它在基线里并非必需 | ⚠️ **条件成立**：只有「两个原本各自带回跳 jmp 的独立程序」拼成一个连续循环时，省 2 条才成立；这种原始基线在仓库里**找不到** |
| 「每圈省 2 周期」 | 8 条 vs 6 条只是静态指令数差；每指令 1 周期是 PIO 常规语义 | ⚠️ **静态推断成立；运行时未验证** |
| wrap 自动回跳 | SDK `pio.h:627,1563`：「if the instruction does not itself update the program_counter」；`pio.h:630-634,1568-1573` 约束 `< PIO_INSTRUCTION_COUNT`；`platform_defs.h:59` 定义 32 | ✅ SDK 文字一致；硬件未实测 |

### 对不上的地方

1. **没有 C 实现**：文档描述停留在 `.pio` 与汇编产物，固件层找不到调用点。
2. **「2 条 jmp」基线是人为构造的**：`jmp stage_b` 跳到下一条指令；真正被 wrap 替代的只有末尾 `jmp 0`（省 1 条 / 1 周期）。要得到「省 2」，必须假设两个独立程序各有一条回跳 jmp，而该基线未入库。
3. **未覆盖真实拼合**：两阶段内容相同、紧邻、无分支；没有测「多个不同功能程序 + 中间隔着别的代码」。`PIO_wrap.md:91-103` 自己也承认 wrap 窗口是 **SM 级**，「重大资源突破」要打折。
4. **周期未上机**：没有 `SMx_ADDR` 轨迹或硬件计时。
5. **生成版本**：用当前 SDK 2.3.0 的 `pioasm` 重汇编，输出与已存 `.hex` **逐字节一致**（`diff` 退出码 0）；实验最初是否用 2.3.0，**未验证**。

## 4. 引用文件的绝对路径

```
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap.md
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap_src\two_stage_jmp.pio
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap_src\two_stage_wrap.pio
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap_src\two_stage_jmp.h
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap_src\two_stage_wrap.h
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap_src\two_stage_jmp.hex
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\docs\实验\PIO_wrap_src\two_stage_wrap.hex
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\src\hstx_copy.c
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\src\pio_dma_bench.c
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\CMakeLists.txt
C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\build\CMakeCache.txt
C:\Users\Chen\.pico-sdk\sdk\2.3.0\src\rp2_common\hardware_pio\include\hardware\pio.h
C:\Users\Chen\.pico-sdk\sdk\2.3.0\src\rp2350\hardware_regs\include\hardware\platform_defs.h
C:\Users\Chen\.pico-sdk\tools\2.3.0\pioasm\pioasm.exe
C:\Users\Chen\Desktop\Pico\PicoPhone\TEST_FREE_MODEL.md
```

## 5. 每一步的确认方式

1. **文档信息**：`stat -c '%n|%s|%y'` 读路径/字节/mtime；`ls -la` 列实验目录。
2. **实现源码**：`Grep` 搜 `WRAP_TOP|wrap_top|pio_sm_set_wrap|two_stage`；`find docs/实验 -name '*.c' -o -name '*.h'`（**找不到 `.c`**）；`grep -RIn --include='*.c' --include='*.cpp' --include='*.h' 'two_stage'`（只命中生成的 `.h`）；`git status` / `git log -- docs/实验` / `grep -n 'PIO_wrap|two_stage' CMakeLists.txt` 确认未提交、未接入构建。
3. **逐条核对**：`Read` 读 `.pio`/`.h`/`.hex` 对照行号；用 `pioasm.exe -o hex <文件>` 重汇编到 stdout 并与已存 `.hex` 做 `diff`（均退出码 0）；读 SDK `pio.h` 的 wrap 注释/断言与 `platform_defs.h` 的 32 条上限；读 `build/CMakeCache.txt:341` 确认当前 SDK 为 2.3.0。
4. **写报告**：仅用 `Write` 创建本文件；**没有改动任何源码**。

**未验证**：每圈 8/6 周期的硬件实测、wrap 真板行为、实验最初使用的 `pioasm` 版本、是否曾单独烧写。
**找不到**：两阶段实验的 `.c` 实现、两个「原始独立程序」的基线源码、任何引用 `two_stage_*_program` 的 C/C++ 文件或 CMake 目标。
