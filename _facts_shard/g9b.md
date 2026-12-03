# 分片 g9b
固件编译器 | 实际使用的 gcc 版本 | gcc 15.2.1（toolchain 15_2_Rel1） | - | 实测数据.md:11 | 高
toolchain | 脚本声明但从未生效的值 | 13_3_Rel1 | - | 实测数据.md:13 | 高
toolchain | 仓库根 build/ 目录的历史遗留值 | 13_3 | - | 实测数据.md:13 | 高
DVI_VERTICAL_REPEAT | 修好竖条纹的取值（原 2→1） | 1 | - | 实测数据.md:26 | 高
FRANK_HDMI_LOGICAL_HEIGHT | 改动（240→480） | 480 | - | 实测数据.md:26 | 高
引脚驱动强度 | 修好大面积闪的原值→新值 | 2 mA+压摆受限 → 8 mA+SLEWFAST | - | 实测数据.md:27 | 高
PIO GPIO base | 实测 GPIOBASE 值 | 16 | - | 实测数据.md:28 | 高
DVI 引脚 | 占用 GPIO 区间 | GPIO32–39 | - | 实测数据.md:28 | 高
数据脚方向 | 修正前 init 里设置根数 | 2 | 根 | 实测数据.md:29 | 高
数据脚方向 | 修正后引脚翻转子数 | 6 | 根 | 实测数据.md:29 | 高
FRANK_HDMI_INVERT_DIFFPAIRS | 必须取值 | 1 | - | 实测数据.md:30 | 高
FRANK_HDMI_ENABLE_AUDIO | 必须取值 | 0 | - | 实测数据.md:31 | 高
音频开启副作用 | Core1 IRQ 冻结值 | 17337 | - | 实测数据.md:31 | 高
PICO_AUTO_DETECT_PSRAM | 取值 | 0 | - | 实测数据.md:32 | 高
KMEM_ARENA_CAPACITY | 原值 | 320 | KB | 实测数据.md:33 | 高
KMEM_ARENA_CAPACITY | 新值（kernel_mem.c:86） | 224 | KB | 实测数据.md:33 | 高
帧率 | 去掉 .side_set 2 前 | 3.3 | fps | 实测数据.md:34 | 高
帧率 | 去掉 .side_set 2 后 | 18.1 | fps | 实测数据.md:34 | 高
帧率 | 提升倍数（3.3→18.1） | 5.5 | 倍 | 实测数据.md:34 | 高
FRAMES | 计数窗口 | 217/12s | 帧 | 实测数据.md:34 | 高
out 指令 | RP2350 上每条约耗周期 | 13.6 | 周期 | 实测数据.md:35 | 高
位流 | 每字周期拆解 | 292 周期/字 ÷ 20 条/字 | - | 实测数据.md:35 | 高
TMDS 探针 | PIO 采集 D2P/D1P/D0P/CLKP 命中率 | 99.97 | % | 实测数据.md:36 | 高
TMDS 探针 | PIO 采集 N 侧命中率 | 0.00 | % | 实测数据.md:36 | 高
instr_mem | RP2040 上读回值 | 恒 0（写-only） | - | 实测数据.md:37 | 高
DVI 帧率 | 口径一（行频 31.5 kHz） | 61.3 | fps | 实测数据.md:44 | 冲突
DVI 帧率 | 口径二（最后一轮实测） | 18.1 | fps | 实测数据.md:45 | 冲突
DVI_TCR_WAIT_GUARD | 改动（100000→100） | 100 | - | 实测数据.md:44 | 高
DVI 帧率 | 中间态散落值 | 3.3 / 5.0 / 18.2k 行每秒 / 35 / 40.1 | fps | 实测数据.md:46 | 中
探针采样 | 边沿只采到理论的 | 3.3 | % | 实测数据.md:59 | 高
探针采样 | 加 DMA 高优先级前后边沿数 | 1720 → 1705 | 次 | 实测数据.md:59 | 高
引脚驱动强度 | 可调上限（DRIVE=3） | 12 | mA | 实测数据.md:55 | 中
GDB 脚本 | 第一条必须的命令 | target extended-remote localhost:3333 | - | 实测数据.md:76 | 高
GDB 批处理 | 一条命令报错后的行为 | 后续全部不再执行（静默截断） | - | 实测数据.md:77 | 高
DMA 通道寄存器 | 通道 n 地址公式 | 0x50000000 + n*0x40 | - | 实测数据.md:79 | 高
DMA 调试区 | 通道 n 地址公式 | 0x50000800 + n*0x40（+0 dbg_ctdreq，+4 dbg_tcr） | - | 实测数据.md:79 | 高
OpenOCD flash 容量 | rp2350.cfg 声明值 | _FLASHSIZE 0x2000000（2×16MiB 上限） | - | 实测数据.md:88 | 高
OpenOCD flash 容量 | flash probe 报出字节数 | 33554432 | bytes | 实测数据.md:88 | 高
cycle.ps1 | 内置等待 | sleep 8000 | ms | 实测数据.md:95 | 高
host_test 自检 | 账本 / 借用 / 内存管理器步数 | 43 / 70 / 24 | 步 | 实测数据.md:100 | 高
picotool | 本机崩溃退出码 | -1073741819 = 0xC0000005 | - | 实测数据.md:104 | 高
adapter speed | 建议先用值 | 100 | - | 实测数据.md:106 | 高
adapter speed | tasks.json Flash 使用值 | 5000 | - | 实测数据.md:106 | 高
空固件 | UF2 大小 | 35328 | 字节 | 实测数据.md:116 | 高
g_probe_ctrl[0] | 第 1 次 SVC 入口实测值 | 1 | - | 实测数据.md:139 | 高
g_probe_ctrl[2] | 应用运行期间实测值 | 1 | - | 实测数据.md:140 | 高
g_probe_ctrl[3] | SYS_EXIT 之后实测值 | 0 | - | 实测数据.md:141 | 高
g_probe_mpu_type | 实测值（8 区域） | 0x800 | - | 实测数据.md:142 | 高
g_probe_svc_n | 实测值 | 4 | - | 实测数据.md:146 | 高
g_sys_calls | 实测值 | 3 | - | 实测数据.md:146 | 高
g_sys_denied | 实测值 | 1 | - | 实测数据.md:146 | 高
g_sys_last_no | 实测值 | 4 | - | 实测数据.md:146 | 高
g_sys_done_magic | 实测值 | 0x5AFE0001 | - | 实测数据.md:147 | 高
CFSR/HFSR | 实测值 | 0/0 | - | 实测数据.md:147 | 高
PSRAM 片选 | 实测所在脚 | GPIO47 | - | 实测数据.md:151 | 高
PSRAM | KGD 实测值 | 0x5D（APS6404 Known Good Die） | - | 实测数据.md:151 | 高
PSRAM | EID 实测值 | 0x46 | - | 实测数据.md:151 | 高
PSRAM | 容量 | 8 | MiB | 实测数据.md:151 | 高
PSRAM | 候选脚 {0,8,19} 应答 KGD | 0x00 | - | 实测数据.md:152 | 高
QMI | M1 时序 timing 实测值 | 0x60242202 | - | 实测数据.md:153 | 高
QMI | clkdiv 实测值 | 2（75 MHz） | - | 实测数据.md:153 | 高
QMI | rxdelay 实测值 | 2 | - | 实测数据.md:153 | 高
QMI | max_sel 实测值 | 18（≈7.68 µs） | - | 实测数据.md:154 | 高
QMI | min_desel 实测值 | 2 | - | 实测数据.md:154 | 高
PSRAM 连续写入 | 挂死阈值 | 16 B 通过（6 µs）/ 256 B 挂死 | - | 实测数据.md:155 | 高
PSRAM 写入 | 256 B 四线制 QSPI 时钟数 | 512 | 个 | 实测数据.md:160 | 高
PSRAM 写入 | 256 B 四线制耗时 | 6.8 | µs | 实测数据.md:160 | 高
PICO_AUTO_DETECT_PSRAM_CS | 默认值 | 1（= PICO_AUTO_DETECT_PSRAM） | - | 实测数据.md:166 | 高
内核内存 | SRAM 竞技场实测大小与地址 | 128 KiB @ 0x20020000 | - | 实测数据.md:172 | 高
内核内存 | 声明容量 | 320 | KB | 实测数据.md:172 | 高
内存管理器自检 | 步数与 fail_at | 24/24、fail_at=0 | 步 | 实测数据.md:173 | 高
KMEM_ENABLE_PSRAM | 默认值 | 0（默认关闭） | - | 实测数据.md:174 | 高
SRAM 用量 | 主 RAM 合计 | 约 144 KB（.data 24K + .syspage 4K + .bss 106K + heap 2K） | - | 实测数据.md:179 | 高
SRAM 用量 | 顶部 scratch 大小 | 8 | KB | 实测数据.md:180 | 高
SRAM 用量 | 空闲 | 约 376 | KB | 实测数据.md:180 | 高
HSTX | 硅片硬连引脚 | GPIO12..19 | - | 实测数据.md:193 | 高
本板 DVI | 实际引脚区间 | GPIO32..39 | - | 实测数据.md:193 | 高
DVI 引脚映射 | CLK/D0/D1/D2 | CLK=38, D0=36, D1=34, D2=32 | - | 实测数据.md:195 | 高
DVI 时钟 | 系统时钟配置 | 252 MHz（set_sys_clock_khz(252000) + FRANK_HDMI_SM_CLKDIV=1）+ VREG_VOLTAGE_1_25 | - | 实测数据.md:196 | 高
DVI 时钟 | 库 README 推荐但禁用值 | 504 | MHz | 实测数据.md:197 | 高
DVI 帧缓冲 | 每像素位宽 / 编码器位宽 | 8bpp / 16bpp | - | 实测数据.md:198 | 高
dvi_scanline_dma_list | 槽数 | 同步 6 槽、另两通道 7 槽（非音频只填前 4 / 前 2 段） | - | 实测数据.md:202 | 高
DVI 有效像素段 | 长度与时宽 | 320 字 ≈ 25.4 µs（frank_dvi.c:454 拨回第 0 段） | - | 实测数据.md:203 | 高
DVI 音频 | 开 / 关音频的帧数 | 107 帧 / 1 帧 | - | 实测数据.md:206 | 高
frank_dvi.c | 死等循环加上限的位置 | frank_dvi.c:384 | - | 实测数据.md:208 | 高
DVI 残留 | lane2 控制寄存器值 | CTRL=0x00008606 | - | 实测数据.md:224 | 高
RP2350 | SHA-256 硬件加速器 | 存在（hardware_regs/.../sha256.h、rp2_common/hardware_sha256/） | - | 实测数据.md:249 | 高
RP2350 | SHA-256 挂 DMA 的 API | sha256_set_dma_size() / sha256_get_write_addr() / sha256_wait_valid_blocking() | - | 实测数据.md:250 | 高
RP2350 | TRNG | 存在（hardware_regs/.../trng.h） | - | 实测数据.md:251 | 高
安全启动 | 用户 2026-09-29 决定 | 现在不开 | - | 实测数据.md:258 | 高
RP2350B | 封装与脚距 | QFN-80、0.4 mm | - | 实测数据.md:266 | 高
RTD2660H | 封装 | TQFP-128 | - | 实测数据.md:266 | 高
主机自检 | 工具链 | MSVC 14.44、x64 | - | 实测数据.md:281 | 高
主机自检 | 调度统计 | 撞忙 24 · 入队 22 · 转交成功 5 · 超时 1 · 队列满拒绝 1 | 次 | 实测数据.md:282 | 高
仓库分家 | 两个 clone 与分支 | DeepSeekCode（deepseek_bunch）/ UserCode（main，不许动） | - | 实测数据.md:293 | 高
空固件 | 内部含旧目标名 | SPI_PICO_TEST（35328 B，不重建） | - | 实测数据.md:298 | 高
SWD 探针 | 序列号（能用 / 曾判不能用） | 50031519508C631C / 503558607A848D9F | - | 实测数据.md:311 | 高
SWD | DPIDR 实测值 | 0x4c013477 | - | 实测数据.md:312 | 高
探针固件 | debugprobe_on_pico.uf2 | RP2040，family e48bff56 | - | 实测数据.md:323 | 高
探针固件 | debugprobe_on_pico2.uf2 | RP2350，family e48bff59 | - | 实测数据.md:324 | 高
SWD 读内存 | mdw 0x10000000 4 返回 | 20082000 1000015b 1000011b ... | - | 实测数据.md:340 | 高
SWD 写内存 | 0xdeadbeef 写 0x20000000 | 读回一致，同址 flash 未变 | - | 实测数据.md:341 | 高
SWD program | 速率与耗时 | 1000 kHz、ELF 约 7 秒 | - | 实测数据.md:342 | 高
g_kmem_selftest_status / _steps | 板上读数 | 1 / 24 | - | 实测数据.md:349 | 高
g_kmem_sram_arena_size | 板上读数 | 0x20000 | - | 实测数据.md:350 | 高
g_kmem_psram_detected / _size | 板上读数 | 1 / 0x800000 | - | 实测数据.md:351 | 高
g_kres_selftest_status / _steps | 板上读数 | 1 / 43 | - | 实测数据.md:352 | 高
g_kresb_selftest_status / _steps | 板上读数 | 1 / 70 | - | 实测数据.md:353 | 高
g_kres_selftest_fail_at | 板上读数 | 0 | - | 实测数据.md:354 | 高
g_probe_marks | 正常跑到主循环信标 | 300 | - | 实测数据.md:355 | 高
g_probe_marks | 崩在第 29 步时停在 | 116（steps=29、status=0、fail_at=0） | - | 实测数据.md:361 | 高
断言现场 | 崩溃断言位置与表达式 | claim.c:51 hw_claim_clear() assert(hw_is_claimed(bits, bit_index)) | - | 实测数据.md:368 | 高
目标板 USB | 应用态未出现的枚举名 | PID_0009 / COM7 | - | 实测数据.md:378 | 高
TMDS 差分占空 | D2P / D2N | 46.1% / 55.2% | % | 实测数据.md:411 | 高
TMDS 差分占空 | D1P / D1N | 53.5% / 47.3% | % | 实测数据.md:411 | 高
TMDS 差分占空 | D0P / D0N | 42.8% / 56.8% | % | 实测数据.md:411 | 高
TMDS 时钟占空 | CLKP / CLKN | 50.3% / 50.0% | % | 实测数据.md:411 | 高
TMDS 探针 | 采样到的边沿次数 | 7469 | 次 | 实测数据.md:411 | 高
探针采样 | 无 DMA 高优先级：边沿/理论/连续度/gaps>10 | 1720 / 52429 / 3.3% / 12.3% | - | 实测数据.md:419 | 高
探针采样 | 加 DMA 高优先级：边沿/理论/连续度/gaps>10 | 1705 / 52429 / 3.3% / 14.6% | - | 实测数据.md:420 | 高
探针采样 | 测量条件 | clkdiv=4 ⇒ 63 MSa/s、窗口 1.04 ms | - | 实测数据.md:422 | 高
探针采样 | 有采样间隔中位数 / 理论值 | 2 采样 / ≈1.25 采样 | - | 实测数据.md:428 | 高
探针采样 | 最大空洞 | 6190 采样 ≈ 98 µs | - | 实测数据.md:430 | 高
DMA 期望搬运率 | 判据值 | 15.75 | Mwords/s | 实测数据.md:435 | 高
DVI 像素时钟 | 实测值（tools/TMDS_SAMPLED_REPORT.md §0） | 25.20 | MHz | 实测数据.md:442 | 高
DVI 像素时钟 | 640×480p60 理论值与实测偏差 | 25.175 MHz / +0.09% | - | 实测数据.md:442 | 高
DVI 像素时钟 | 作废的旧估值 | 31.5 | MHz | 实测数据.md:439 | 冲突
固件 m | c64 实测吞吐 | 984,500 | words/s | 实测数据.md:461 | 高
固件 m | SM 时钟（252e6/64） | 3,937,500 | Hz | 实测数据.md:461 | 高
in pins, 8 | 每字周期与位宽 | 4.0 周期/字 ⇒ 8 位/周期（同周期并行读，无跨周期偏斜） | - | 实测数据.md:462 | 高
采样比 | cap_os_dut250_probe64 的 samples/CLK周期 | 39（3.9 采样/位） | - | 实测数据.md:468 | 高
亚位相位偏移 | D0P 位边界偏移 | ≈ +2.3 | 采样 | 实测数据.md:473 | 高
亚位相位偏移 | D1P 位边界偏移 | ≈ +0.7 | 采样 | 实测数据.md:474 | 高
亚位相位偏移 | D2P 位边界偏移 | ≈ 0（对齐） | 采样 | 实测数据.md:475 | 高
亚位相位偏移 | D0 偏移折算位周期 | 0.6 | 位周期 | 实测数据.md:477 | 高
解码 clean-bit | D0 / D1 / D2 实测 | 0.20 / 0.94 / 0.71 | - | 实测数据.md:481 | 高
lane 跳变次数 | D0 vs D1 | 13422 vs 4153 | 次 | 实测数据.md:480 | 高
字节序 | 正确顺序 | 高字节 = 先采到的（tmds_decode_oversampled.py:140-143） | - | 实测数据.md:491 | 高
CLKP 周期 | 正确字节序下 | 39 采样（占 94%）、<10 采样间距 0.0% | - | 实测数据.md:493 | 高
backdoor_only | 默认主频 | 150 | MHz | 实测数据.md:506 | 高
backdoor_only_oc | 编译宏与电压 | -DBACKDOOR_OC_KHZ=252000、vreg 1.25V | - | 实测数据.md:507 | 高
SWD 直调 | adapter speed | 1000 | - | 实测数据.md:516 | 高
OpenOCD | 脚本目录版本 | %USERPROFILE%\.pico-sdk\openocd\0.12.0+dev\scripts | - | 实测数据.md:521 | 高
SWD 三点对照 | 150 MHz 安静态读数 | DPIDR 0x4c013477、两核 succeed、串口 sysclk=150000 kHz | - | 实测数据.md:534 | 高
SWD 三点对照 | 252 MHz 安静态读数 | DPIDR 0x4c013477、两核 succeed、串口 sysclk=252000 kHz | - | 实测数据.md:535 | 高
SWD 三点对照 | 252 MHz 满负载（dvi_min）读数 | DPIDR 0x4c013477、两核 succeed、free=0/1443 loop=72µs | - | 实测数据.md:536 | 高
SWD 归因 | 252 MHz 会搞坏调试口（旧结论） | 曾报 cannot read IDR 并搞坏调试口 | - | 实测数据.md:81 | 冲突
SWD 归因 | 252 MHz 会搞坏调试口（2026-10-07 复测） | 复现不出来，判为错误归因 | - | 实测数据.md:83 | 冲突
dvi_min.uf2 | 镜像指纹 | sha256_16 dff1c5e8d0e1b620 | - | 实测数据.md:544 | 高
规矩 1 | 改动必须开的新分支名 | deepseek_bunch | - | 工作守则.md:36 | 高
规矩 4 | 已删除的安全点分支与提交号 | sdioSDtest @ 6db5532（2026-10-01 晚删，本地+远端） | - | 工作守则.md:39 | 高
规矩 10 | 本机共地线数 | 5 条，算上电脑 USB 内部共地 6 条 | 条 | 工作守则.md:55 | 高
规矩 24 | 文档数量硬上限（旧"不许超过 8 份"已废弃） | 不设硬上限；三判据：①独立读者 ②独立更新频率 ③独立检索键 | - | 工作守则.md:86 | 高
规矩 25 | 子智能体办法 | 不再新建、复用已有的；新会话须新建时首轮只给只读指令 | - | 工作守则.md:87 | 高
规矩 25 | 实测唯一跑通的模型 | deepseek-official/deepseek-flash | - | 工作守则.md:87 | 高
规矩 27 | 空固件做法 | 源文件全注释、只留 int main(){} | - | 工作守则.md:89 | 高
规矩 28 | 仓库根目录 | C:\Users\Chen\Desktop\Pico\PicoPhone\ | - | 工作守则.md:90 | 高
分支变动 | 默认分支 / 改名 / 删除与本地备份 | 默认 main；test1 改名 backup；master 已删、本机留 archive-master | - | 工作守则.md:90 | 高
规矩 29 | UserCode 里 AI 只许做的操作 | 轻量 git 对齐（fetch --prune、remote set-head） | - | 工作守则.md:91 | 高
规矩 30 | "提交"的含义 | 本地 commit + git push | - | 工作守则.md:92 | 高
规矩 31 | 子会话 approvalPolicy | 恒为 'never'（永不弹审批） | - | 工作守则.md:93 | 高
规矩 31 | 沙箱快照机制的源码位置 | dsh-subagent/lib/index.js:535-562、dsh-sandbox-policy/lib/index.js:141-156 | - | 工作守则.md:93 | 高
规矩 32 | 锚点差集核对要抽的四类 token | 带 :行 的路径锚点 / 0x… 读数 / 4 位以上数字 / 7~8 位提交号 | - | 工作守则.md:95 | 高
拆册事故 | 丢失读数处数与残文件行数 | 8 处读数（6 个代码块留空 + 2 处误删）、残文件 222 行 | - | 工作守则.md:95 | 高
DVI攻坚流水 拆分 | 索引与四册行数 | 索引 268 行 + 阶段1~4 共 2259 行 = 2527 行 | 行 | 工作守则.md:111 | 高
工作模式 | 三种模式的编号与名字 | 1 实时交流提问暂停 / 2 自主挖掘探索构造 / 3 总结准备暂停重启 | - | 工作守则.md:157 | 高
压缩前置 | 顺序不能换的四步 | 更新实测数据.md → 更新当前状态.md → commit+push → 确认工作树干净 | - | 工作守则.md:199 | 高
编译器版本证据 | 必填格式（toolchain 目录名 + gcc 版本） | tc 15_2_Rel1 / gcc 15.2.1 | - | 工作守则.md:174 | 高
文档维护阈值 | 单文档触发维护的行数 | ~300 | 行 | 工作守则.md:213 | 高
git 历史 | 本分支曾有的提交条数 | 259 | 条 | 工作守则.md:250 | 高
git 精简 | 触发条件 | 提交数 > 30 条 / 时间跨度 > 1 周 / 大量来回提交 | - | 工作守则.md:261 | 高
git 精简 | 内容不变判据 | git diff --quiet <备份> HEAD 退出码 = 0 | - | 工作守则.md:265 | 高
git 精简 | 顶端提交标题前缀与正文格式 | [已精简] ；[已精简: <日期>, <原条数> -> <新条数>；旧历史见本地分支 <备份名>] | - | 工作守则.md:270 | 高
git 精简 | 备份分支命名 | pre-split-<日期> | - | 工作守则.md:274 | 高
tools/build_sub.ps1 | 立规矩当天手打次数 | 6 次以上 | 次 | 工作守则.md:325 | 高
显示芯片 | 目标分辨率与刷新 | 720P 60Hz+ | - | 手稿转录.md:28 | 高
整机 | 总功耗上限 | 10 | W | 手稿转录.md:30 | 高
触摸 | 需要一颗芯片解析电容屏 | 输出 I2C 等单片机可解析波形 | - | 手稿转录.md:31 | 高
待机 | 目标电池容量与待机天数 | 1000 mAh、几天 | - | 手稿转录.md:57 | 高
电池汇入 | 无电荷泵方案的器件替代 | 主降压器升级成升降压器，或直接给 3.3V 和 1.8V 降压器 + 5V 升压器反向供电 | - | 手稿转录.md:62 | 高
电池汇入 | 电荷泵方案 | 直接汇入主升降压器 | - | 手稿转录.md:64 | 高
充电芯片 | 使能条件与调流手段 | 电源接入时使能；PWM 电位点调整（也可用 I2C/SPI） | - | 手稿转录.md:68 | 高
PIO 代码包 | 链路 | [代码块] → 打包 → [代码包] → 编译 → [PIO 指令包] | - | 手稿转录.md:78 | 高
软件底层 | 组网与连接方式 | 蓝牙组网 + WiFi 连接中心服务器、Git 合并方式传消息 | - | 手稿转录.md:95 | 高
手稿照片 | 页序与特写 | 页01 / 页02_左下特写（纸 A）、页03–页06（纸 B） | - | 手稿转录.md:7 | 高
ClawsTerm 桌面通道 | 入口与地址 | openHostView → wss://6080-<instanceId>.sandbox.dormice.clawsgo.cn/ | - | ClawsTerm-安卓端.md:12 | 高
ClawsTerm 终端通道 | 入口与地址 | createTerminalTicket → wss://api.clawsgo.cn/terminal/ws?ticket=… | - | ClawsTerm-安卓端.md:13 | 高
ClawsTerm 隧道 | 目标容器端口 | 127.0.0.1:3080 | - | ClawsTerm-安卓端.md:15 | 高
API | 查主机在线 | POST /api/getHosts {teamId} | - | ClawsTerm-安卓端.md:19 | 高
API | 唤醒主机取凭据 | POST /api/openHostView {hostId} | - | ClawsTerm-安卓端.md:20 | 高
API | 取一次性 ticket | POST /api/createTerminalTicket {hostId, direct:false} | - | ClawsTerm-安卓端.md:21 | 高
终端 WS | 帧格式 | {t:'input',d:base64} / {t:'data',d:base64} | - | ClawsTerm-安卓端.md:22 | 高
容器内执行 | TCP⇄base64 助手启动命令 | stty -echo raw; node /tmp/t.js | - | ClawsTerm-安卓端.md:23 | 高
容器内执行 | DSH 启动命令与端口 | nohup dsh web --port 3081 --no-open > /tmp/dsh3081.log | - | ClawsTerm-安卓端.md:24 | 高
token 抓取 | 正则 | grep -oE 'token=[A-Za-z0-9_-]+' | - | ClawsTerm-安卓端.md:25 | 高
App 本地监听 | 地址端口 | 127.0.0.1:8080（ServerSocket） | - | ClawsTerm-安卓端.md:26 | 高
WebView 入口 | URL | http://127.0.0.1:8080/?token=… | - | ClawsTerm-安卓端.md:27 | 高
APK 源码 | 单文件路径 | tools/android/app/src/com/claws/term/MainActivity.java | - | ClawsTerm-安卓端.md:31 | 高
Android 清单 | minSdk / targetSdk / 明文流量 | 27 / 28 / usesCleartextTraffic=true | - | ClawsTerm-安卓端.md:32 | 高
APK 构建链 | 工具顺序 | aapt2 → javac → d8 → zipalign → apksigner（不用 Gradle/Android Studio） | - | ClawsTerm-安卓端.md:34 | 高
APK 产物 | 构建日期与路径 | 2026-11-01、tools/android/ClawsTerm.apk | - | ClawsTerm-安卓端.md:46 | 高
APK 产物 | 大小 | 16 | KB | ClawsTerm-安卓端.md:46 | 高
APK 签名 | SHA-256 与 DN | 96ef1b30…5b3、CN=Android Debug（debug keystore） | - | ClawsTerm-安卓端.md:47 | 高
APK 内置 | clawsgo_token 长度 | 77 | 字符 | ClawsTerm-安卓端.md:48 | 高
构建工具链 | 版本 | jdk/jdk-17.0.13+11、sdk/platforms/android-28、sdk/build-tools/33.0.2 | - | ClawsTerm-安卓端.md:49 | 高
构建踩坑 | sdkmanager 在 JDK17 下报错 | Failed to find package ⇒ 改下 platform-28_r06.zip、build-tools_r33.0.2-windows.zip | - | ClawsTerm-安卓端.md:55 | 高
构建踩坑 | d8.bat 不可用的原因与替代 | 内部带 -Djava.ext.dirs，JDK17 不支持 ⇒ java -cp lib/d8.jar com.android.tools.r8.D8 | - | ClawsTerm-安卓端.md:57 | 高
构建踩坑 | javac @argfile 的坑 | 把 \ 当转义符 ⇒ 用正斜杠或不用 argfile | - | ClawsTerm-安卓端.md:58 | 高
构建踩坑 | PowerShell 单结果标量问题 | 只有一个结果时是标量字符串，+= 会拼接 ⇒ 必须 @(...) 强制数组 | - | ClawsTerm-安卓端.md:59 | 高
ClawsTerm 已知限制 | 代理范围 | 只代理 HTTP，WebSocket 长连接未代理 | - | ClawsTerm-安卓端.md:39 | 高
ClawsTerm 已知限制 | token 存放方式 | 硬编码在 APK 里，过期需重打 | - | ClawsTerm-安卓端.md:40 | 高
