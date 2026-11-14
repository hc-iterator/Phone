# Picocmd 设计（与现有后门合并版）

> 用户定稿：**新旧后门合二为一**，固件名 `picocmd`；老的 `backdoor_only` / `claws_backdoor2040` 保留作备份。
> 定位（手稿原话）：**「Picocmd 是现有后门调试器的最终升级。」**

## 一、总体结构

```
┌────────────────────────────────────────────┐
│ USB CDC 串口：一行一条命令（ASCII）          │
├────────────────────────────────────────────┤
│ 命令注册表（静态数组，32 项，无 malloc）      │
│   sys : ?  B  R  S  X           ← 原有后门命令，原样保留（别名）
│   gpio: mode set get pwm        ← 调 DRV8871 用
│   mem : R <addr> [len] / W <addr> <bytes…>
│   bp  : sw set/clear  hw set/clear
│   （以后 i2c / adc / pio 各自注册一批，主循环不改）
└────────────────────────────────────────────┘
```

目录：

```
picocmd/
├── core/     cmd_registry.c  cmd_parse.c  usb_console.c
├── cmds/     cmd_sys.c  cmd_gpio.c  cmd_mem.c  cmd_bp.c
├── board/    board_2350.c  board_2040.c
└── CMakeLists.txt
```

## 二、注册表 API

```c
typedef int (*cmd_fn)(int argc, char **argv, void (*out)(const char *));

typedef struct {
    const char *name;      // 主命令名
    const char *alias;     // 可选别名（老命令用）
    const char *help;      // 一行帮助（`?` 自动列出）
    cmd_fn      fn;
} cmd_entry;

bool cmd_register(const cmd_entry *e);   // 各模块 init 里调用；表满返回 false
int  cmd_exec(char *line, void (*out)(const char *));
```

约束：
1. **不用 malloc**：静态数组 32 项，注册只填槽；
2. **不阻塞**：handler 里不许 `while` 等；
3. **`sys` 第一个注册**，且不依赖任何外设（保底救砖）；
4. `?` 的帮助**由表自动生成**，不再手写。

## 三、命令清单（第二轮已全部落地，2026-11-12）

> 列 = 代码是否写完 / 验到哪一步。**"仅编译验证"= 代码审查 + 编过，但没上板跑过**，
> 板子不在手上，不谎称已验证。

| 命令 | 别名 | 作用 | 状态 |
|---|---|---|---|
| `help` | `?` | 列出已注册命令（自动生成） | 已实现 + **主机测试** |
| `sys info` | `S` | 主频、内存、运行时长、已注册命令数 | 已实现（上一轮） |
| `sys bootsel` | `B` | 进 BOOTSEL | 已实现（上一轮，未上板复验） |
| `sys reset` | `R` | 复位 | 已实现（上一轮，未上板复验） |
| `sys xreset` | `X` | 复位对板（仅 2040 版有） | 已实现（上一轮，未上板复验） |
| `gpio mode <pin> <in/out/pwm>` | | 设方向 | 已实现，**仅编译验证** |
| `gpio set <pin> <0/1>` | | 写电平（DRV8871 正反转） | 已实现，**仅编译验证** |
| `gpio get <pin>` | | 读电平 | 已实现，**仅编译验证** |
| `gpio pwm <pin> <freq> <duty>` | | PWM 调速（freq 省缺 = 20 kHz，duty 0..100%） | 已实现，**仅编译验证** |
| `mem R <addr> [len]` | | 读内存（hex dump，默认 16 / 上限 256 字节） | 已实现，**仅编译验证**（格式化逻辑主机测试过） |
| `mem W <addr> <b0> [b1…]` | | 写字节（0..255 / 0xNN，一次最多 64 字节） | 已实现，**仅编译验证** |
| `bp sw <addr>` | | **RAM** 软件断点：存原指令 → 写 `BKPT #0` | 已实现，**仅编译验证** |
| `bp sw clear <addr>` | | 恢复原指令 | 已实现，**仅编译验证** |
| `bp hw <addr>` | | **FPB** 硬件断点（写 `FP_COMPn` + `FP_CTRL`） | 已实现，**仅编译验证** |
| `bp hw clear` | | 清掉全部硬件断点 | 已实现，**仅编译验证** |
| `sys watchdog` | | 不带参数 = 查询（开/关、超时、剩余、待确认意图）；带秒数 = 设置并开 | 已实现（第四轮），**仅编译验证** |
| `sys watchdog on` | | 开看门狗（默认 **8 秒**，主循环每轮喂） | 已实现（第四轮），**仅编译验证** |
| `sys watchdog off` | | 关看门狗**第一步**：只登记意图，不关 | 已实现（第四轮），**主机测试** |
| `sys watchdog off confirm` | | 关看门狗**第二步**：60 秒内再发一次才真关 | 已实现（第四轮），**主机测试** |
| `sys wdt feed` | | 手动喂狗 | 已实现（第三轮），**仅编译验证** |
| `i2c scan` | | 扫 0x08..0x77 找设备 | 已实现（第三轮），**仅编译验证** |
| `i2c read <addr> <reg> <len>` | | 读寄存器 + hexdump | 已实现（第三轮），**仅编译验证** |
| `i2c write <addr> <reg> <bytes…>` | | 写寄存器（≤16 字节） | 已实现（第三轮），**仅编译验证** |
| `adc read <ch>` | | 读 ADC0..3（GP26..GP29） | 已实现（第三轮），**仅编译验证** |
| `psram info` | | 容量 / 时钟（clk_sys ÷ QMI CLKDIV）/ 窗口 0x11000000 | 已实现（第五轮），**仅编译验证**；⚠️ 本板无 PSRAM 配置 ⇒ 运行时打「未检测到 PSRAM」 |
| `psram test <seq\|rand\|burst> [MB]` | | 分块 1K/4K/64K 各跑（默认 32 MB），报 写/读 MB/s + 错误数 + 首个错误地址 | 已实现（第五轮），图案逻辑**主机测试**；⚠️ **本板会直接拒绝执行**（未配置 PSRAM，不读未映射地址）；要真跑需换板头或加 `-DPICO_PSRAM_SIZE_BYTES=(8*1024*1024)` 与 CS 脚 |

命令数：RP2350 版共 **25 条**（sys 3 + help 1 + gpio 4 + mem 2 + bp 4 + wdt 5 + i2c 3 + adc 1 + psram 2），表容量 32。
RP2040 版多一条 `sys xreset`（X）= 26 条。

## 四、断点：两条腿（已查证 + 已更正）

| 代码位置 | 方式 | 依据 |
|---|---|---|
| **RAM** | 软件断点：存原指令 → 写 `BKPT #n`（`0xBE00 \| n`） → 命中进处理函数 → **恢复原指令** → 修正 PC | 用户指出：RAM 可随意改，无风险 |
| **Flash（XIP）** | **FPB 硬件断点**：写 `FP_COMP0..7` + `FP_CTRL` 使能（最多 8 个） | RP2350 PPB 寄存器表里有 `FP_COMP0..7`、`FP_CTRL`；`DWT_COMP0..3` 可做观察点；`DHCSR/DCRSR/DCRDR` 支持自调试 |

**软件断点必须处理的四个细节**：
1. 不能改"当前正在执行"的那条指令（改下一条）；
2. 写完 `__DSB()` + `__ISB()` 刷流水；
3. 命中后 PC 已越过断点指令，处理函数里把 PC 减 2 再返回；
4. 恢复原指令后再继续（一次性断点）；要每次停则"恢复→单步→再写回"。

**待上板验证**：FPB 的比较器是否覆盖 SRAM 地址（`0x20000000`）。用 `bp hw` 实测。

## 五、与"武装制"的关系（硬件安全）

- 上电**只听命令、不自动执行**——这是"未武装"状态，必须保留；
- `sys`（尤其 `B`/`R`）必须永远可用，**不能依赖任何其它模块**；
- 两板（RP2040 / RP2350）共享 core，只板级差异（2040 的 `X` 拉对板 RUN）。

## 六、第一版验收

1. 串口发 `?` 能列出注册的所有命令；
2. `gpio set` 能让 DRV8871 正转/反转（接上电机实测）；
3. `mem R` 能读出一段已知内存（例如固件里的常量数组）；
4. `bp sw` 下在 RAM 函数上，跑到了能停住并打印 PC；
5. 老的 `B`/`R` 别名仍然有效（烧写/救砖不受影响）。

## 七、明确不做（第一版）

- Core1 协程、串口独占转发、PIO 定时唤醒（手稿里的 3/4/5 项）——留到第二版；
- Flash 软件断点（改 Flash 指令）；
- 多板寻址（一个串口接多块）。

## 八、待用户后续决定

- `bp sw` 命中后：**停住等 `continue`** 还是 **打印一行继续跑**？

## 九、第二轮交付（2026-11-12，板子不在手上的做法）

### 9.1 为什么要拆"纯逻辑"出来

命令注册表、切词、数字解析、hexdump 格式化、help 生成——**这五样一丁点硬件都不需要**。
所以它们被拆到 `core/`（`cmd_registry.c` / `cmd_parse.c` / `cmd_util.c` / `cmd_help.c`），
用 PC 上的 MSVC 编一个小测试程序直接跑。硬件相关的那半（gpio / mem / bp）只做到
**编译通过 + 代码审查**，并在下表里老实标"仅编译验证"。

### 9.2 主机测试

```
DeepSeekCode\picocmd\tests\host_test.c            53 项断言
DeepSeekCode\picocmd\tests\run_host_test.cmd      一条命令编+跑（MSVC，自己找 vcvars64）
```

跑法：`cmd /c picocmd\tests\run_host_test.cmd` → 末行 `HOST_TEST=PASS`，退出码 0。

覆盖：注册 / 重复注册拒绝 / 表满 32 / 别名命中 / 多词名字 / **最长匹配**（`bp sw` 与
`bp sw clear`）/ argc·argv 切分 / 未知命令 / 空行 / 大小写 / 前缀不误命中 /
用法错误自动打"用法:" / help 自动生成（名字·别名·帮助文本·总数）/ `cmd_parse_u32`
（十进制·0x·0b·非法·溢出）/ `cmd_hexdump_line`（ASCII 列、短行补齐、缓冲区很小不越界）。

> 本轮实测：**53 项检查，0 失败**。

### 9.3 固件

```
picocmd_2350.uf2   92672 B   （编译通过，未烧写——台架纪律：不烧板、不碰 SWD）
```

### 9.4 上板那天要按顺序补的验收（现在做不了）

1. `?` 列出 14 条命令（含自动生成的帮助文本）；
2. `gpio set` 让 DRV8871 正反转，`gpio pwm` 调速；
3. `mem R` 读一段已知常量数组；
4. `bp sw` 打在 RAM 里的死循环函数上 —— **确认能不能停住**（命中处理还没写，见第八节）；
5. `bp hw` 打在 Flash 函数上 —— 验证 FPB 在 RP2350 上的两个疑问（第四节末）。

## 十、第三轮交付（2026-11-12，仍无板子）

### 10.1 参数类型校验进了注册表

以前"参数是不是整数"是每个 handler 自己判断，各写一遍、报错各说各话。这一轮把它抬到注册表：

```c
typedef enum { CMD_ARG_INT, CMD_ARG_HEX, CMD_ARG_BOOL, CMD_ARG_ENUM } cmd_arg_kind;

typedef struct { cmd_arg_kind kind; int32_t min, max; const char *const *words; } cmd_arg_spec;
typedef struct { const cmd_arg_spec *spec; int spec_len, min_args, max_args; } cmd_arg_list;

typedef struct { ... cmd_fn fn; const cmd_arg_list *args; } cmd_entry;   /* args = NULL 即老行为 */
```

- 个数：`min_args ≤ argc ≤ max_args`；
- 类型/范围：逐项按 kind 检查，越界或格式不对一律 `CMD_ERR_USAGE`；
- 可变参数：`max_args > spec_len` 时，尾巴沿用最后一项规格（`i2c write` 的字节表就是这样）；
- 非法参数由 `cmd_exec` 统一打出 `参数错误：第 2 个参数「zz」应为整数 0~255` + `用法: …`，
  **handler 根本不会被调用**（主机测试里专门断言了"被拒时 handler 一次都没调"）。

### 10.2 新增命令 8 条（RP2350 版 14 → 22）

| 组 | 命令 | 说明 |
|---|---|---|
| 看门狗 | `sys watchdog on` / `off` / `<sec>` / `sys wdt feed` | 直接写 `watchdog_hw` 的 CTRL/LOAD（不用 `watchdog_enable()`），可回读剩余毫秒；**不碰 scratch[4..7]**（SDK 占着） |
| I2C | `i2c scan` / `read <addr> <reg> <len>` / `write <addr> <reg> <bytes…>` | I2C0，GP4/GP5，100 kHz；地址/寄存器/字节一律按十六进制读 |
| ADC | `adc read <ch>` | ADC0..3 = GP26..GP29，打印 12 位原始值 + mV |

**看门狗的上限为什么只有 8 秒**：LOAD 与 CTRL.TIME 都是 24 位，RP2350 的看门狗计数 2 MHz
（SDK 里 `WATCHDOG_XFACTOR=2`）⇒ 最长 0xFFFFFF/2000 ≈ 8388 ms。不是我们小气，是寄存器这么大。
RP2040 版同理是 16 秒。

### 10.3 测试与产物

```
host_test.c     165 项检查，0 失败（HOST_TEST=PASS，退出码 0）
picocmd_2350.uf2   116224 B   （编译 0 告警；未烧写——台纪：不烧板、不碰 SWD）
```

新增断言覆盖：`cmd_parse_i32`（负数/0x/0b/越界/下限）、`cmd_parse_hex_u32`、`cmd_parse_bool`、
`cmd_check_args`（个数多/少、INT 越界、ENUM 未知词并列出可选值）、注册表校验链路（含"被拒不调 handler"）、
`cmd_i2c_addr_ok`、`cmd_i2c_parse_bytes`（十六进制字节表、超 0xFF、超缓冲）、
`cmd_adc_channel_ok`、`cmd_adc_raw_to_mv`（半量程 1650、满量程 3299 这种"除不尽的真实值"）。

### 10.3.1 PSRAM 测试（第五轮）

`psram test <seq|rand|burst> [MB]`：分块 **1K / 4K / 64K** 各跑一遍（默认 32 MB/块大小），
报**写 MB/s、读+校验 MB/s、错误数、首个错误地址**；每块 `mod_wdt_feed()` 喂狗，长测试不会把板子看门狗咬死。

三种图案不是随手挑的，各自对着一种故障：

| 图案 | 生成规则 | 想抓什么 |
|---|---|---|
| `seq` | `(offset+i) & 0xFF` | 地址线/数据线短路、块错位 |
| `rand` | 位置哈希（fmix32） | 邻近单元串扰（disturbance） |
| `burst` | 每 4 字节 `AA`/`55` 翻转 | 突发读写、位线耦合 |

**关键性质：每个字节只由绝对偏移决定**（`core/cmd_pat.c`），所以 64K 块可以按 4K 分片回读校验，
`cmd_pat_verify()` 只需知道自己那一片的绝对偏移。这条性质正好在主机侧测掉了：分片校验、
坏 1 字节/3 字节的计数与"首个错误地址"精度，共 23 项断言（host_test 第 12 组）。

数据来源：`psram_is_available()` / `psram_get_size()`（SDK `hardware_psram`），
容量时钟窗口 `0x11000000`，时钟 = clk_sys ÷ QMI `m[1].timing` 的 CLKDIV。

### 10.4 只能等板子的部分（一条都没验过）

1. 看门狗真开了会不会按时复位、喂狗能不能续命；
2. I2C 有没有设备应答（GP4/GP5 只是默认接法，**没在任何板子上确认过没被占用**）；
3. ADC 读数与真实电压对不对（内部参考、分压都还没接）；
4. `psram info/test` 在 8MB 板上是否真的报出 8388608 字节、MB/s 是多少、有没有错误；
   **本机这块板的板头没有 `PICO_PSRAM_SIZE_BYTES`**，所以当前构建里 PSRAM 一律判为"不可用"，
   命令会明确拒绝而不是去读未映射地址（那会进 HardFault）；
5. `?` 是否列出 25 条、各多词命令的最长匹配是否如预期。

## 十一、固件约束（用户 2026-11-12 定，两条硬规）

> 这两条是"框架级"约束，不是某条命令的细节：**新加任何模块都要守着它们**。

### 11.1 ① 上电不运行

**启动只初始化串口 + 看门狗，然后进空闲等待；收到第一条串口命令才开始业务。**

| 项 | 规定 | 落点 |
|---|---|---|
| 上电做的事 | `stdio_init_all()` → `mod_wdt_boot()`（8 秒）→ 打印横幅 → 只建**命令表** → 进空闲循环 | `main.c` |
| 上电**不**做的事 | 不初始化任何外设（GPIO/PWM/I2C/ADC）、不跑任何自检或测试、不驱动任何引脚 | 各 `cmds/*.c` 只在自己的 handler 里做初化 |
| 空闲期可用 | `?`（列表）、`sys info`、`sys bootsel`、`sys reset`、`sys watchdog *` —— 这些不依赖外设 | — |
| 离开空闲的判定 | 任意一条非空命令（`cmd_exec` 切词成功后调 `fw_guard_touch()`），并在输出里打一行 `[固件] 收到第一条命令，离开上电空闲` | `core/cmd_registry.c` + `core/fw_guard.c` |
| 判定是纯逻辑 | `fw_guard_idle()/fw_guard_touch()` 不碰硬件，主机测试覆盖（`host_test.c` 第 11 组） | `core/fw_guard.c` |

为什么"建命令表"不算业务：`?` 必须在空闲期就能用（否则用户不知道发什么），
而命令表只是一张静态数组，不碰任何外设、不驱动任何引脚。

### 11.2 ② 看门狗：默认 8 秒，主循环每轮喂

| 项 | 规定 | 落点 |
|---|---|---|
| 默认超时 | **8 秒**（`FW_WDT_DEFAULT_SEC`）。不是随便挑：24 位 LOAD + 2 MHz 计数 ⇒ 上限 8388 ms，8 秒正贴着上限 | `core/fw_guard.h` |
| 何时开 | 上电 `stdio_init_all()` 之后**立刻**开 —— 注册模块这段代码也可能死 | `main.c` |
| 谁喂 | **主循环每轮**喂一次（`mod_wdt_feed()`） | `main.c` |
| 长任务 | 在自己循环里**显式**喂：`i2c scan`（112 个地址，每个都可能等总线超时）、`mem R/W`（按 16 字节分段） | `cmds/cmd_i2c.c`、`cmds/cmd_mem.c` |
| 查询 | `sys watchdog` 不带参数 → 开/关、超时、剩余 ms、有没有待确认的关闭意图 | `cmds/cmd_wdt.c` |
| 关闭 | **必须两步**：`sys watchdog off` 只登记意图（60 秒窗口），`sys watchdog off confirm` 才真关；超时/没登记就确认 ⇒ `CMD_ERR_STATE`，**绝不关** | `core/fw_guard.c`（决策）+ `cmds/cmd_wdt.c`（执行） |
| 为什么不许一条命令关 | 看门狗是这个固件唯一的"卡死自救"手段。一条命令就能关掉它，等于给"误操作/脚本重发"开了一个静默的坑 | — |

关闭的二次确认与反向唤醒协议里的 `PWR OFF` 是**同一套思路**（第一步登记、60 秒内第二步、
超时作废），但两者各自独立实现——前者在 Pico 内部，后者在云端命令流上。

### 11.3 本轮实测（不烧写）

```
host_test.c        142 项检查，0 失败（HOST_TEST=PASS，退出码 0）   ← 新增第 11 组 22 项
picocmd_2350.uf2   107520 B（编译 0 告警；**未烧写**——台纪：不烧板、不碰 SWD）
命令数             23 条（wdt 组 4 → 5，新增 `sys watchdog off confirm`）
```

新增断言覆盖：上电空闲（首条命令才醒、第二条不重复提示）、二次确认的全部路径
（无 pending 失败、登记后剩余 60 秒、窗口内确认成功、确认后消费、不能确认两次、
到点算过期、过期后确认失败、差 1 秒仍成功、重复登记重新计时）。

**仍然只能等板子**：8 秒看门狗真开了会不会按时复位、主循环喂狗能不能续命、
`sys watchdog off confirm` 真关之后板子会不会真的不再复位。
