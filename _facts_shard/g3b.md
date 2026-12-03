# 分片 g3b
RP2350B | GPIO数量 | 48 | 个 | 资源表.md:70 | 高
RP2350B | HSTX硬连引脚 | GPIO12-19 | 引脚 | 资源表.md:89-96 | 高
RP2350B | SPI实例数 | 2 | 个 | 资源表.md:126 | 高
RP2350B | I2C实例数 | 2 | 个 | 资源表.md:135 | 高
RP2350B | DMA通道数 | 16 | 个 | 资源表.md:142 | 高
RP2350B | DMA_IRQ线数 | 2 | 个 | 资源表.md:163-170 | 高
RP2350B | PIO块数 | 3 | 个 | 资源表.md:172 | 高
RP2350B | 每块PIO状态机数 | 4 | 个 | 资源表.md:172 | 高
RP2350B | PIO指令空间/块 | 32 | 条 | 资源表.md:193-195 | 高
RP2350B | PIO引脚窗口 | 0-31或16-47 | 范围 | 资源表.md:205 | 高
DVI(阶段1) | PIO占用块数 | 1 | 块 | 资源表.md:213 | 高
DVI(阶段1) | PIO占用SM数 | 3 | 个 | 资源表.md:213 | 高
DVI(阶段1) | PIO指令数 | 4 | 条 | 资源表.md:213 | 高
SDIO | PIO占用块数 | 1 | 块 | 资源表.md:214 | 高
SDIO | PIO占用SM数 | 1 | 个 | 资源表.md:214 | 高
SDIO | PIO指令数 | 32 | 条 | 资源表.md:214 | 高
CYW43439无线 | PIO占用块数 | 1 | 块 | 资源表.md:215 | 高
CYW43439无线 | PIO占用SM数 | 1 | 个 | 资源表.md:215 | 高
CYW43439无线 | PIO指令数 | 5 | 条 | 资源表.md:215 | 高
PIO总计 | 已用块数 | 3/3 | 块 | 资源表.md:216 | 高
PIO总计 | 已用SM数 | 5/12 | 个 | 资源表.md:216 | 高
PIO总计 | 已用指令数 | 41/96 | 条 | 资源表.md:216 | 高
dvi_serialiser | origin固定槽位 | 0 | 槽 | 资源表.md:234-238 | 高
dvi_serialiser | 指令数 | 2 | 条 | 资源表.md:225 | 高
frank_clock | 指令数 | 2 | 条 | 资源表.md:226 | 高
spi_gap01_sample0 | 指令数 | 5 | 条 | 资源表.md:228 | 高
rp2040_sdio程序组 | 指令数 | 32 | 条 | 资源表.md:229 | 高
主核SPI链路上限 | clk_peri/2 | 公式 | 资源表.md:264 | 高
RP2350侧SPI上限 | clk_peri/2 | 公式 | 资源表.md:265 | 高
RP2040侧SPI上限(保守) | 66.5 | MHz | 资源表.md:266 | 高
链路实际带宽(保守) | 8.3 | MB/s | 资源表.md:267 | 高
RP2040侧clk_peri(超频) | ~250 | MHz | 资源表.md:278 | 高
链路实际带宽(超频) | ≈15.6 | MB/s | 资源表.md:279 | 高
RP2350规格主频上限 | 150 | MHz | 资源表.md:274 | 高
RP2350实际运行主频 | 252 | MHz | 资源表.md:274 | 高
RP2350超频倍率 | 1.68 | 倍 | 资源表.md:274 | 高
RP2040 | GPIO数量 | 30 | 个 | 资源表.md:332 | 高
RP2040 | SPI实例数 | 2 | 个 | 资源表.md:367 | 高
RP2040 | I2C实例数 | 2 | 个 | 资源表.md:374 | 高
RP2040 | DMA通道数 | 12 | 个 | 资源表.md:381 | 高
RP2040 | PIO块数 | 2 | 个 | 资源表.md:403 | 高
RP2040 | 每块PIO状态机数 | 4 | 个 | 资源表.md:403 | 高
主核预留SPI实例 | 1 | 个 | 资源表.md:315 | 高
主核预留GPIO | ~5 | 个 | 资源表.md:316 | 高
预留并行链路GPIO | 8数据+1时钟 | 个 | 资源表.md:318 | 高
实际占用GPIO32-39 | 显示子系统(DVI/HDMI) | 用途 | 资源表.md:433 | 高
实际占用GPIO47 | PSRAM片选(CS1) | 用途 | 资源表.md:434 | 高
实际占用GPIO30/31/40-43 | 存储子系统(SDIO) | 用途 | 资源表.md:435 | 高
实际占用DMA通道2,3/4,5/6,7 | 显示子系统(DVI) | 用途 | 资源表.md:436 | 高
实际占用DMA_IRQ_1 | 显示子系统(DVI) | 用途 | 资源表.md:437 | 高
实际占用PIO0_SM0-SM2 | 显示子系统(DVI) | 用途 | 资源表.md:438 | 高
实际占用PIO0指令空间 | 显示子系统(DVI) | 用途 | 资源表.md:439 | 高
实际占用PIO(SDIO用) | 存储子系统 | 用途 | 资源表.md:440 | 高
debugprobe构建SDK版本 | 2.3.0 | 版本 | debugprobe构建与后门.md:12 | 高
debugprobe构建工具链 | arm-none-eabi-gcc 13.3.1 | 版本 | debugprobe构建与后门.md:13 | 高
debugprobe构建CMake | 3.31.5 | 版本 | debugprobe构建与后门.md:14 | 高
debugprobe构建Ninja | 1.12.1 | 版本 | debugprobe构建与后门.md:14 | 高
debugprobe目标板配置 | -DPICO_BOARD=pico | 参数 | debugprobe构建与后门.md:15 | 高
FreeRTOS内核commit | 682f051 | commit | debugprobe构建与后门.md:16 | 高
基线固件大小 | 106496 | 字节 | debugprobe构建与后门.md:26 | 高
基线固件日期 | 2026-10-04 | 日期 | debugprobe构建与后门.md:26 | 高
后门命令前缀 | ESC ESC (0x1B 0x1B) | 字节 | debugprobe构建与后门.md:35 | 高
后门命令_B | 进BOOTSEL | 功能 | debugprobe构建与后门.md:39 | 高
后门命令_R | 重启(watchdog_reboot) | 功能 | debugprobe构建与后门.md:40 | 高
后门命令_? | 打印帮助 | 功能 | debugprobe构建与后门.md:41 | 高
后门版固件大小 | 108544 | 字节 | debugprobe构建与后门.md:62 | 高
后门版固件SHA256 | 1770C4D4C231074D728F409FE14C0C5B65384C06D7AB8916791F0DC625346D5D | 哈希 | debugprobe构建与后门.md:63 | 高
后门版固件路径 | C:\360安全浏览器下载\debugprobe(后门版).uf2 | 路径 | debugprobe构建与后门.md:62 | 高
基线固件路径 | C:\360安全浏览器下载\debugprobe_on_pico-原版基线.uf2 | 路径 | debugprobe构建与后门.md:64 | 高
算法镜像自测通过数 | 7/7 | 条 | debugprobe构建与后门.md:69 | 高
探针序列号 | 503558607A848D9F | 序列号 | debugprobe构建与后门.md:84 | 高
探针刷后枚举VID/PID | 2E8A:000C | ID | debugprobe构建与后门.md:86 | 高
探针CMSIS-DAP接口 | MI_00 | 接口 | debugprobe构建与后门.md:87 | 高
探针CDC串口 | COM17 (MI_01) | 端口 | debugprobe构建与后门.md:88 | 高
探针picotool复位接口 | MI_03 | 接口 | debugprobe构建与后门.md:89 | 高
DUT未受影响VID/PID | 2E8A:0009 + COM18 | 确认 | debugprobe构建与后门.md:90 | 高
后门实测_ESC_ESC_? | 帮助文本返回 | 通过 | debugprobe构建与后门.md:96 | 高
后门实测_ESC_ESC_Q | 未知命令正确处理 | 通过 | debugprobe构建与后门.md:97 | 高
后门实测_ESC_ESC_B | 串口断开出现RPI-RP2卷 | 通过 | debugprobe构建与后门.md:98 | 高
后门实测_picotool_load | 加载并立即执行恢复 | 通过 | debugprobe构建与后门.md:99 | 高
探针超频电压设置 | VREG_VOLTAGE_1_25 | 电压 | debugprobe构建与后门.md:126 | 高
探针超频目标频率 | 200000 | kHz | debugprobe构建与后门.md:128 | 高
探针超频set_sys_clock_khz参数 | false | 参数 | debugprobe构建与后门.md:128 | 高
探针实测系统时钟 | 200000 | kHz | debugprobe构建与后门.md:135 | 高
纯后门重刷步骤_DTR必须拉起 | 必须 | 要求 | debugprobe构建与后门.md:141 | 高
纯后门重刷步骤_BOOTSEL命令 | 1B 1B 42 | 字节 | debugprobe构建与后门.md:142 | 高
纯后门重刷步骤_出现RPI-RP2卷 | 1秒内 | 时间 | debugprobe构建与后门.md:142 | 高
纯后门重刷步骤_UF2拷入后恢复 | 2秒后 | 时间 | debugprobe构建与后门.md:143 | 高
超频后门版固件大小 | 121.5 | KB | debugprobe构建与后门.md:146 | 高
SWD_DPIDR | 0x4c013477 | 值 | debugprobe构建与后门.md:157 | 高
SWD支持频率范围 | 100kHz-4000kHz | 范围 | debugprobe构建与后门.md:157 | 高
目标芯片核心 | Cortex-M33 r1p0 | 型号 | debugprobe构建与后门.md:158 | 高
Flash探测大小 | 33554432 | 字节 | debugprobe构建与后门.md:160 | 高
Flash扇区数 | 8192 | 个 | debugprobe构建与后门.md:160 | 高
Flash基地址 | 0x10000000 | 地址 | debugprobe构建与后门.md:160 | 高
裸halt无效_必须用reset_halt | 是 | 结论 | debugprobe构建与后门.md:165-166 | 高
reg/mdw打印无输出_改用flash_probe/dump_image | 是 | 结论 | debugprobe构建与后门.md:167-168 | 高
运行态SWD读不到变量_固件须自行打印 | 是 | 结论 | debugprobe构建与后门.md:186-188 | 高
项目超频档位唯一值 | 252 | MHz | debugprobe构建与后门.md:192 | 高
core1_monitor_SAMP_CLK_KHZ | 252000 | kHz | debugprobe构建与后门.md:192 | 高
probe_rp2040_PROBE_CLK_KHZ | 252000 | kHz | debugprobe构建与后门.md:192 | 高
阶段1显示方式 | PIO_bitbang_DVI | 方式 | 总体架构.md:30 | 高
阶段1显示引脚 | GPIO32-39 | 引脚 | 总体架构.md:30 | 高
阶段1_Core1状态 | 被软件TMDS永久占用 | 状态 | 总体架构.md:30 | 高
阶段2显示方式 | HSTX | 方式 | 总体架构.md:30 | 高
阶段2显示引脚 | GPIO12-19 | 引脚 | 总体架构.md:30 | 高
阶段2_Core1状态 | 硬件TMDS_Core1解放 | 状态 | 总体架构.md:30 | 高
QSPI_CS0阶段1 | 16MB_Flash | 配置 | 总体架构.md:53 | 高
QSPI_CS0阶段2 | 16MB_1.8V_Flash | 配置 | 总体架构.md:53 | 高
QSPI_CS1阶段1 | 8MB_PSRAM@0x11000000 | 配置 | 总体架构.md:54 | 高
QSPI_CS1阶段2 | 16MB_1.8V_quad_PSRAM | 配置 | 总体架构.md:54 | 高
SDIO模式 | 4-bit | 模式 | 总体架构.md:55 | 高
阶段1_SPI状态 | 空闲 | 状态 | 总体架构.md:57 | 高
阶段2_SPI状态 | 空闲或给副核/射频 | 状态 | 总体架构.md:57 | 高
阶段2显示链路 | RP2350B→HSTX→HDMI→RTD2660H→LVDS/TTL→FPC→裸屏 | 路径 | 总体架构.md:64 | 高
RTD2660H_3.3V电流 | 317 | mA | 总体架构.md:68 | 高
RTD2660H_1.8V电流 | 578 | mA | 总体架构.md:68 | 高
RTD2660H备选_ITU-R_BT.656 | 8-bit数字视频输入 | 接口 | 总体架构.md:72 | 高
副核触发条件 | 设计到无法兼容的冲突 | 条件 | 总体架构.md:79 | 高
副核通信方式 | SPI | 总线 | 总体架构.md:79 | 高
SPI链路上限公式 | clk_peri/2 | 公式 | 总体架构.md:97 | 高
RP2040侧SPI上限_保守 | 66.5 MHz / 8.3 MB/s | 值 | 总体架构.md:99 | 高
控制平面带宽需求 | 几十KB/s-几MB/s | 范围 | 总体架构.md:88 | 高
数据平面带宽需求_640x480@60Hz_8bpp | 18.4 MB/s / 147 Mbit/s | 值 | 总体架构.md:89 | 高
PIO并行链路潜力 | 几十MB/s | 范围 | 总体架构.md:101 | 高
RP2350规格主频上限 | 150 | MHz | 总体架构.md:100 | 高
RP2350实际运行主频 | 252 | MHz | 总体架构.md:100 | 高
Core1归显示引擎适用阶段 | 仅阶段1 | 限制 | 总体架构.md:110 | 高
内存布局预算需两份 | 是 | 要求 | 总体架构.md:112 | 高
kres跨芯片资源也要登记 | 是 | 要求 | 总体架构.md:114 | 高
项目阶段 | 阶段1技术验证_阶段2自打板 | 阶段 | 重要-入门必读.md:18 | 高
主线任务 | DVI显示通路_2026-09-28起 | 任务 | 重要-入门必读.md:19 | 高
内核自检_内存 | 24/24 | 通过数 | 重要-入门必读.md:20 | 高
内核自检_资源账本 | 43/43 | 通过数 | 重要-入门必读.md:20 | 高
内核自检_借用 | 70/70 | 通过数 | 重要-入门必读.md:20 | 高
内核自检_fail_at | 0 | 值 | 重要-入门必读.md:20 | 高
DVI撕裂闪烁状态 | 已解决 | 状态 | 重要-入门必读.md:21 | 高
DVI重画守卫_free | 12 | 值 | 重要-入门必读.md:21 | 高
DVI重画守卫_loop | 63-64 | µs | 重要-入门必读.md:21 | 高
DVI颜色正确性 | 红绿蓝白与设计一致 | 状态 | 重要-入门必读.md:21 | 高
DVI纵向顶部裁剪 | ~12行 | 行数 | 重要-入门必读.md:22 | 高
DUT_VID_PID | 2E8A:0009 | ID | 重要-入门必读.md:23 | 高
DUT固件 | dvi_min.uf2 | 固件 | 重要-入门必读.md:23 | 高
DUT主频 | 252 | MHz | 重要-入门必读.md:23 | 高
探针_VID_PID | 2E8A:000C | ID | 重要-入门必读.md:23 | 高
探针固件 | 后门版 | 固件 | 重要-入门必读.md:23 | 高
探针主频 | 200 | MHz | 重要-入门必读.md:23 | 高
采样板_VID_PID | 2E8A:000A | ID | 重要-入门必读.md:23 | 高
采样板状态 | 今天不在线 | 状态 | 重要-入门必读.md:23 | 高
一级工具数量 | 9 | 个 | 重要-入门必读.md:43 | 高
串口与烧写互斥_共用锁 | pico_phone.lock | 锁文件 | 重要-入门必读.md:47 | 高
空闲2分钟自动关会话释放锁 | 是 | 行为 | 重要-入门必读.md:47 | 高
按键驱动固件用工具 | pico_console | 工具 | 重要-入门必读.md:48 | 高
烧写纪律_无RUN引脚_BOOTSEL是最后救援 | 是 | 事实 | 重要-入门必读.md:49 | 高
固件必须自带串口后门_B进BOOTSEL_R重启 | 是 | 要求 | 重要-入门必读.md:49 | 高
板上固件查看方式 | pico_status最后烧写_flash_ledger.jsonl | 方式 | 重要-入门必读.md:50 | 高
flash_ledger记录内容 | uf2_sha256前16位_源码commit | 内容 | 重要-入门必读.md:50 | 高
DVI顶部裁剪测试新方案_大色块 | ≥30行每块_编码行号 | 方案 | 重要-入门必读.md:71 | 高
优先怀疑垂直时序_消隐 | front/back_porch_v_active_lines | 参数 | 重要-入门必读.md:73 | 高
移动内容下移12行已被证伪 | 2026-10-06实测_用户报蓝白闪_当场撤销 | 结论 | 重要-入门必读.md:74 | 高
健康判定仅靠用户眼睛_安静态 | 是 | 要求 | 重要-入门必读.md:75 | 高
开启V遥测读取导致free=0假饥饿 | 是 | 现象 | 重要-入门必读.md:75 | 高
DSH重启使系统提示注入生效 | 是 | 要求 | 重要-入门必读.md:87 | 高
Host插件是进程级模块缓存 | 是 | 原因 | 重要-入门必读.md:87 | 高