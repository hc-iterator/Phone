# 分片 g2b
模型选择 | 历史精简提交数 | 148 → 33 | | 模型选择.md:4 | 高
模型选择 | 精简前提交备份分支 | pre-cleanup-1005 | | 模型选择.md:5 | 高
模型选择 | 最后校准日期 | 2026-10-04 | | 模型选择.md:12 | 高
模型选择 | 可用性与价格实测日期 | 2026-10-03 | | 模型选择.md:12 | 高
模型选择 | 现网子智能体 provider 数 | 4 | 个 | 模型选择.md:24 | 高
模型选择 | 现网子智能体目录模型数 | 33 | 个 | 模型选择.md:24 | 高
模型选择 | our-free-model 模型数 | 28 | 个 | 模型选择.md:28 | 高
模型选择 | our-free-model-region 模型数 | 1 | 个 | 模型选择.md:29 | 高
模型选择 | moonshotai-cn 模型数 | 2 | 个 | 模型选择.md:30 | 高
模型选择 | moonshotai-cn 试验金 | 15 | 元 | 模型选择.md:30 | 高
模型选择 | deepseek-official 模型数 | 2 | 个 | 模型选择.md:31 | 高
模型选择 | 全场最便宜模型（声明） | glm-5.3-flash（0.8 / 2.8） | | 模型选择.md:48,242 | 低
模型选择 | subagent 工具 modelSelectionSettings | true | | 模型选择.md:58 | 高
模型选择 | 宿主设置 subagent-model-selection 默认值 | enabled: false + 空白名单 | | 模型选择.md:59 | 高
模型选择 | 策略固化时机 | 会话创建时 | | 模型选择.md:74 | 高
模型选择 | allowedModels 条目数 | 6 | 条 | 模型选择.md:85 | 高
deepseek-official/deepseek-flash | 价格 空闲（输入/输出） | 1 / 4 | 元每百万token | 模型选择.md:89 | 高 | 冲突
deepseek-official/deepseek-flash | 价格 空闲（输入/输出） | 0.3 / 1.2 | 元每百万token | 模型选择.md:257 | 中 | 冲突
deepseek-official/deepseek-flash | 价格 高峰（输入/输出） | 2 / 8 | 元每百万token | 模型选择.md:89 | 高
deepseek-official/deepseek-flash | 缓存读价 | 0.006 | 元每百万token | 模型选择.md:257 | 高
deepseek-official/deepseek-v4-pro | 价格（输入/输出/缓存读） | 1.32 / 3.96 / 0.044 | 元每百万token | 模型选择.md:258 | 高
qianfan/deepseek-v4.1-flash | 价格（输入/输出） | 1.2 / 4.8 | 元每百万token | 模型选择.md:90 | 高
qwen-token-plan-cn/deepseek-v4.1-flash | 价格 空闲/高峰（输入/输出） | 1 / 4 · 2 / 8 | 元每百万token | 模型选择.md:91 | 高
qianfan/glm-5.3-flash | 价格（输入/输出） | 0.8 / 2.8 | 元每百万token | 模型选择.md:92,210 | 高
qianfan/glm-5.3-flash | 相对千帆 1.2/4.8 降幅 | −33% / −42% | | 模型选择.md:92 | 中
qwen-token-plan-cn/qwen3.8-flash | 价格（输入/输出） | 0.8 / 2.7 | 元每百万token | 模型选择.md:93 | 高
qianfan/ernie-4.5-turbo-128k | 价格（输入/输出） | 0.8 / 3.2 | 元每百万token | 模型选择.md:94,237 | 高
模型选择 | 最便宜模型相对 V4 Flash 官方空闲价降幅 | 20%~33% | | 模型选择.md:106-107 | 高
模型选择 | 最便宜模型相对千帆价降幅 | 33%~44% | | 模型选择.md:107 | 高
deepseek-official | 端点 | api.deepseek.com | | 模型选择.md:120 | 高
deepseek-official | 凭据引用 | DEEPSEEK_API_KEY | | 模型选择.md:120 | 高
qwen-token-plan-cn | 端点 | dashscope.aliyuncs.com/compatible-mode/v1 | | 模型选择.md:121 | 高
qwen-token-plan-cn | 凭据引用 | QWEN_TOKEN_PLAN_CN_API_KEY | | 模型选择.md:121 | 高
moonshotai-cn | 端点 | api.moonshot.cn/v1 | | 模型选择.md:122 | 高
moonshotai-cn | 凭据引用 | KIMI_CODING_API_KEY | | 模型选择.md:122 | 高
qianfan | 端点 | qianfan.baidubce.com/v2 | | 模型选择.md:123 | 高
qianfan | 凭据引用 | QIANFAN_API_KEY | | 模型选择.md:123 | 高
qwen-token-plan-individual | 端点 | token-plan.cn-beijing.maas.aliyuncs.com | | 模型选择.md:124 | 高
qwen-token-plan-individual | 实测错误码 | 401 | HTTP 状态码 | 模型选择.md:126 | 高
qianfan | /models 返回模型数（本账号） | 34 | 个 | 模型选择.md:223 | 高
qianfan | pricing 为 0 的模型数 | 0 | 个 | 模型选择.md:226 | 高
模型选择 | 端点无此模型时的错误码 | UNKNOWN_MODEL | | 模型选择.md:158,225 | 高
模型选择 | 目录声明有但端点不提供的 id | glm-5.1、glm-5、kimi-k2.5、deepseek-v4-pro-0813 | | 模型选择.md:158 | 高
模型选择 | 实测会话数 | 36 | 个 | 模型选择.md:163 | 高
模型选择 | 累计未命中输入 | 16.4M | token | 模型选择.md:163 | 高
模型选择 | 累计输出 | 1.25M | token | 模型选择.md:163 | 高
模型选择 | 累计缓存读 | 147.0M | token | 模型选择.md:163 | 高
模型选择 | 同批量 deepseek-flash 空闲档成本 | ≈24 | 元 | 模型选择.md:165 | 中
模型选择 | 同批量 deepseek-v4-pro 空闲档成本 | ≈113 | 元 | 模型选择.md:165 | 中
百炼/deepseek-v4-pro | 缓存读价 | 0.15 | 元每百万token | 模型选择.md:165 | 高
qwen3.8-flash | 百炼价 缓存命中/未命中/输出 | 0.1 / 0.8 / 2.7 | 元每百万token | 模型选择.md:178 | 高
qwen3.6-flash | 百炼价（≤256K）缓存命中/未命中/输出 | 0.12 / 1.2 / 7.2 | 元每百万token | 模型选择.md:179 | 高
qwen3.7-plus | 百炼价（≤256K）缓存命中/未命中/输出 | 0.2 / 2 / 8 | 元每百万token | 模型选择.md:180 | 高
qwen3.6-plus | 百炼价（≤256K）缓存命中/未命中/输出 | 0.2 / 2 / 12 | 元每百万token | 模型选择.md:181 | 高
MiniMax-M2.5 | 百炼价 缓存命中/未命中/输出 | 0.21 / 2.1 / 8.4 | 元每百万token | 模型选择.md:182 | 高
deepseek-v4.1-flash | 百炼价 空闲/高峰 | 0.02/0.04 · 1/2 · 4/8 | 元每百万token | 模型选择.md:183 | 高
deepseek-v4-flash-0731 | 百炼价 空闲/高峰 | 0.05/0.1 · 1.5/3 · 4.5/9 | 元每百万token | 模型选择.md:184 | 高
deepseek-v3.2 | 百炼价 缓存命中/未命中/输出 | 0.4 / 2 / 3 | 元每百万token | 模型选择.md:185 | 高
deepseek-v4-pro | 百炼价 空闲/高峰 | 0.15/0.30 · 4.5/9 · 13.5/27 | 元每百万token | 模型选择.md:186 | 高
glm-5.3、glm-5.2 | 百炼价 缓存命中/未命中/输出 | 2 / 8 / 28 | 元每百万token | 模型选择.md:187 | 高
kimi-k2.6 | 百炼价 缓存命中/未命中/输出 | 1.1 / 6.5 / 27 | 元每百万token | 模型选择.md:188 | 高
kimi-k2.7-code | 百炼价 缓存命中/未命中/输出 | 1.3 / 6.5 / 27 | 元每百万token | 模型选择.md:189 | 高
qwen3.8-max、qwen3.7-max | 百炼价 缓存命中（显式/隐式）/未命中/输出 | 1 / 1.5 · 12 · 36 | 元每百万token | 模型选择.md:190 | 高
kimi-k3 | Kimi 官方价（输入/输出） | 20 / 100 | 元每百万token | 模型选择.md:151 | 中
qianfan/deepseek-v4.1-flash | 千帆价 输入/输出/缓存读 | 1.2 / 4.8 / 0.024 | 元每百万token | 模型选择.md:209 | 高
qianfan/glm-5.3-flash | 千帆价 输入/输出/缓存读 | 0.8 / 2.8 / 0.23 | 元每百万token | 模型选择.md:210 | 高
qianfan/ernie-5.1 | 千帆价 输入/输出 | 4.0/6.0 · 18/22 | 元每百万token | 模型选择.md:211 | 高
qianfan/ernie-5.1 | 分档界线 | 32k | token | 模型选择.md:211 | 高
qianfan/ernie-5.0 | 千帆价 输入/输出 | 6.0/10.0 · 24/40 | 元每百万token | 模型选择.md:212 | 高
qianfan/glm-5.3 | 千帆价 输入/输出/缓存读 | 4.8 / 16.8 / 1.2 | 元每百万token | 模型选择.md:213 | 高
qianfan/qwen3.5-397b-a17b | 千帆价 输入/输出 | 1.2/3.0 · 7.2/18 | 元每百万token | 模型选择.md:214 | 高
qianfan/deepseek-v4-pro | 千帆价 输入/输出/缓存读 | 12 / 24 / 1.0 | 元每百万token | 模型选择.md:215 | 高
qianfan/glm-5.2-fast | 千帆价 输入/输出/缓存读 | 16 / 56 / 4.0 | 元每百万token | 模型选择.md:216 | 高
ernie-4.5-turbo-32k | prompt_tokens | 27648 | token | 模型选择.md:236 | 高
ernie-4.5-turbo-32k | max_tokens | 12288 | token | 模型选择.md:236 | 高
ernie-4.5-turbo-128k | prompt_tokens | 125952 | token | 模型选择.md:237 | 高
ernie-4.5-turbo-128k | max_tokens | 12288 | token | 模型选择.md:237 | 高
ernie-4.5-turbo-vl | prompt_tokens / max_tokens | 125952 / 16384 | token | 模型选择.md:238 | 高
ernie-5.0、ernie-5.1 | prompt_tokens / max_tokens | 121856 / 65536 | token | 模型选择.md:239 | 高
ernie-4.5-turbo-32k/128k | 千tokens 价 输入/输出 | 0.0008 / 0.0032 | 元每千token | 模型选择.md:236-237 | 高
qianfan/ernie-4.5-turbo | 输出上限 | 12288 | token | 模型选择.md:246 | 高
moonshotai-cn/kimi-k2.7-code | 价格 输入/输出/缓存读 | 0.95 / 4 / 0.19 | 元每百万token | 模型选择.md:254 | 高
moonshotai-cn/kimi-k2.6 | 价格 输入/输出/缓存读 | 0.95 / 4 / 0.16 | 元每百万token | 模型选择.md:255 | 高
moonshotai-cn/kimi-k3 | 报错原文 | Not found the model kimi-k3 or Permission denied | | 模型选择.md:256 | 高
moonshotai-cn | 该账号实际模型数 | 2 | 个 | 模型选择.md:260 | 高
moonshotai-cn | 目录声明上下文 | 262k | token | 模型选择.md:260 | 高
子智能体派活 | Kimi 带工具失败现象 | subagent run failed 且无收尾消息 | | 模型选择.md:267 | 高
子智能体派活 | Kimi 带工具失败计数 | 4/4 | 个 | 模型选择.md:277 | 高
src/kernel.c | 行数 | 992 | 行 | 模型选择.md:280 | 高
子智能体空间 | 数量 | 4 | 个 | 模型选择.md:295 | 高
空间 dsflash | 分支 / 起点 HEAD | agent/dsflash / 685fbcf | | 模型选择.md:300 | 高
空间 ernie | 分支 / 起点 HEAD | agent/ernie / e9eaac0 | | 模型选择.md:301 | 高
空间 kimi | 分支 / 起点 HEAD | agent/kimi / e9eaac0 | | 模型选择.md:302 | 高
空间 qwen | 分支 / 起点 HEAD | agent/qwen / a60a0c4 | | 模型选择.md:303 | 高
_agents 下跑 git | 必须带的参数 | -c safe.directory='C:/Users/Chen/Desktop/Pico/PicoPhone/*' | | 模型选择.md:309 | 高
reasoning_effort | qwen3.8-flash、qwen3.8-max 支持等级 | low / medium / xhigh（无 high） | | 模型选择.md:373 | 高
reasoning_effort | qwen3.7-plus、qwen3.7-max、qwen3.6-*、kimi-k2.6、kimi-k2.7-code | 不支持推理参数，必须显式 low 或 off | | 模型选择.md:374 | 高
reasoning_effort | glm-5.x、deepseek-v4.* 支持等级 | off / low / high / max | | 模型选择.md:375 | 高
模型选择 | max_tokens=64 测工具调用结果 | finish_reason=length 且无 tool_calls | | 模型选择.md:379-380 | 高
模型选择 | max_tokens 提到 2048 后 | ernie-5.1、ernie-5.0、kimi-k2.6 全部通过 | | 模型选择.md:381 | 高
模型选择 | 单次工具调用输出 token 耗 | 91–112 | token | 模型选择.md:381 | 高
模型选择 | 工具调用成功判据 | choices[0].finish_reason == 'tool_calls' | | 模型选择.md:399 | 高
模型选择 | 验证请求体 max_tokens | 2048 | token | 模型选择.md:398 | 高
模型选择 | 密钥存放位置 | C:\Users\Chen\.dsh\.credentials.yaml 的 refs: 段 | | 模型选择.md:409 | 高
模型选择 | 2026-10-04 实测可选路由数 | 4 | 条 | 模型选择.md:417 | 高
图形化 | 动作优先级层级数 | 3 | 级 | 图形化能力-2026-11-01.md:11-15 | 高
图形化 | UIA Invoke 是否抢焦点 | 否（不动鼠标、不改前台） | | 图形化能力-2026-11-01.md:13 | 高
图形化 | CDP click 是否抢焦点 | 否 | | 图形化能力-2026-11-01.md:14 | 高
图形化 | 坐标点击是否抢焦点 | 是 | | 图形化能力-2026-11-01.md:15 | 高
图形化 | click-at.ps1 坐标归一化基准 | 整个虚拟桌面 | | 图形化能力-2026-11-01.md:29 | 高
计算器 | UIA 控件数 | 47 | 个 | 图形化能力-2026-11-01.md:17 | 高
计算器 | 结果文本元素名 | CalculatorResults | | 图形化能力-2026-11-01.md:18 | 高
任务栏 | UIA 按钮数 | 12 | 个 | 图形化能力-2026-11-01.md:139 | 高
tools/gui | 脚本数 | 12 | 个 | 图形化能力-2026-11-01.md:24-37 | 高
tools/gui | 对应 gui_* 工具数 | 10 | 个 | 图形化能力-2026-11-01.md:39 | 高
capture-window.ps1 | cloaked 窗口退出码 | 6 | | 图形化能力-2026-11-01.md:48 | 高
capture-window.ps1 | 非前台屏幕截取退出码 | 4 | | 图形化能力-2026-11-01.md:55 | 高
Parsec VDD | 驱动版本 | 0.41 | | 图形化能力-2026-11-01.md:63 | 高
Parsec VDD | 签名状态 | 已签名（Win10 22H2 无需测试签名） | | 图形化能力-2026-11-01.md:63 | 高
Parsec VDD | 设备接口路径 | \\?\ROOT#DISPLAY#0000#{00b41627-04c4-429e-a26e-0265cf50c8fa} | | 图形化能力-2026-11-01.md:64 | 高
Parsec VDD | ioctl ADD | 0x0022e004 | | 图形化能力-2026-11-01.md:65 | 高
Parsec VDD | ioctl REMOVE | 0x0022a008 | | 图形化能力-2026-11-01.md:65 | 高
Parsec VDD | ioctl UPDATE | 0x0022a00c | | 图形化能力-2026-11-01.md:65 | 高
Parsec VDD | REMOVE index 编码 | 16 位大端 | | 图形化能力-2026-11-01.md:65 | 高
Parsec VDD | 保活 ping 间隔 | 50 | ms | 图形化能力-2026-11-01.md:31 | 中
Parsec VDD | 保活 ping 上限门限 | <100 | ms | 图形化能力-2026-11-01.md:66 | 高
Parsec VDD | 掉屏时限 | 约 1 | 秒 | 图形化能力-2026-11-01.md:31,66 | 高
Parsec VDD | 同时允许 keeper 数 | 1 | 个 | 图形化能力-2026-11-01.md:67 | 高
Parsec VDD | 虚拟屏分辨率 | 1920x1080 | 像素 | 图形化能力-2026-11-01.md:69 | 高
Parsec VDD | 虚拟屏位置 | @1920,0 | | 图形化能力-2026-11-01.md:69 | 高
虚拟屏 keeper | 启用开关文件 | %TEMP%\picophone-vdd.enable | | 图形化能力-2026-11-01.md:112 | 高
place-window.ps1 | 失败日志样例 | [place] 挪动没生效：想去 1960,40，实际 339,225 | | 图形化能力-2026-11-01.md:123 | 高
最小化启动 | 最小化窗口 rect | -32000,-32000 | | 图形化能力-2026-11-01.md:129 | 高
最小化启动 | 回退普通启动的闪烁时长 | 约 1 | 秒 | 图形化能力-2026-11-01.md:130 | 中
WinUI3 记事本 | UIA 树 Pane 数 | 2 | 个 | 图形化能力-2026-11-01.md:137 | 高
菜单下拉 | 定案日期 | 2026-11-05 | | 图形化能力-2026-11-01.md:133 | 高
verify-action.ps1 | 输出判定 | changed / unchanged | | 图形化能力-2026-11-01.md:30 | 高
cdp.mjs | 子命令 | list / tree / click / type / eval | | 图形化能力-2026-11-01.md:37 | 高
GUI 速查 | CDP 端口 | 9333 | | 图形化-用法速查.md:45 | 高
gui_capture | 示例 maxWidth | 900 | 像素 | 图形化-用法速查.md:23 | 中
gui_zoom | 示例 size / scale | 100 / 4 | | 图形化-用法速查.md:26 | 中
find-color.ps1 | 示例容差参数 | -Tolerance 20 | | 图形化-用法速查.md:75 | 高
find-color.ps1 | 示例颜色参数 | #005a9e | | 图形化-用法速查.md:75 | 高
gui_verify | 生效判定样例 | changed 0.276% | % | 图形化-用法速查.md:83 | 高
GUI 速查 | 虚拟屏 keeper 开关文件 | %TEMP%\picophone-vdd.enable | | 图形化-用法速查.md:38 | 高
PIO | WRAP 配置位段位置 | EXECCTRL 的 WRAP_TOP / WRAP_BOTTOM | | PIO-拼接与wrap-2026-10-31.md:7 | 高
PIO | 5 行程序执行周期数 | 5 | 周期 | PIO-拼接与wrap-2026-10-31.md:10 | 高
PIO | WRAP_TOP 判定方式 | 等于（==），非大于等于 | | PIO-拼接与wrap-2026-10-31.md:11 | 高
PIO | WRAP_TOP 取值要求 | 该段最后一条指令的地址 | | PIO-拼接与wrap-2026-10-31.md:11 | 高
PIO | 段内循环额外开销 | 0 | 周期 | PIO-拼接与wrap-2026-10-31.md:13 | 高
PIO | CPU 注入指令寄存器 | SMx_INSTR | | PIO-拼接与wrap-2026-10-31.md:17 | 高
PIO | CPU 注入指令 API | pio_sm_exec / pio->sm[x].instr | | PIO-拼接与wrap-2026-10-31.md:17 | 高
PIO | 一个 PIO 块 SM 数 | 4 | 个 | PIO-拼接与wrap-2026-10-31.md:25 | 高
PIO | 共享指令内存 | 32 | 条 | PIO-拼接与wrap-2026-10-31.md:25 | 高
PIO | 用 jmp 拼接的代价 | 每段多 1 周期 + 多占 1 条指令 | | PIO-拼接与wrap-2026-10-31.md:29 | 高
PIO | 严格时序 SM 上限 | 3 | 个 | PIO-拼接与wrap-2026-10-31.md:41 | 高
PIO | 零跳转段上限 | 3 | 段 | PIO-拼接与wrap-2026-10-31.md:41 | 高
PIO | 第一段实现方式 | WRAP_TOP 设到该段最后一行、段内无跳转 | | PIO-拼接与wrap-2026-10-31.md:36 | 高
PIO | 后续段接续方式 | jmp 或 CPU 注入 | | PIO-拼接与wrap-2026-10-31.md:37 | 高
PIO | 突破 3 段的硬件方案 | RP2350B 的第三个 PIO | | PIO-拼接与wrap-2026-10-31.md:46 | 高
手稿2026-10-22 | 照片张数 | 4 | 张 | 手稿\2026-10-22\README.md:3 | 高
手稿2026-10-22 | 页02/03/04 拍摄区域 | 同一页的分块近拍（左栏上、左栏下、右栏） | | 手稿\2026-10-22\README.md:4 | 高
mosaic.py | 列数参数 | 3 | 列 | 手稿\2026-10-22\README.md:19 | 高
papercrop.py | 裁边参数 | 0.01 | | 手稿\2026-10-22\README.md:20 | 高
paperize.py | 参数（强度/底色） | 0.7 / F6F0DC | | 手稿\2026-10-22\README.md:21 | 高
配准 | 页02 内点数 | 3774 | 个 | 手稿\2026-10-22\README.md:24 | 高
配准 | 页03 内点数 | 4033 | 个 | 手稿\2026-10-22\README.md:24 | 高
配准 | 页04 内点数 | 3306 | 个 | 手稿\2026-10-22\README.md:24 | 高
配准 | 脚本内点阈值 | 30 | 个 | 手稿\2026-10-22\README.md:24 | 高
配准 | 页02/03/04 覆盖率 | 21.8% / 20.7% / 28.1% | % | 手稿\2026-10-22\README.md:24 | 高
mosaic.py | 亮度增益 页02 | ≈1.18 | 倍 | 手稿\2026-10-22\README.md:34 | 高
mosaic.py | 亮度增益 页03 | ≈1.00 | 倍 | 手稿\2026-10-22\README.md:34 | 高
mosaic.py | 亮度增益 页04 | ≈1.22 | 倍 | 手稿\2026-10-22\README.md:34 | 高
手稿2026-10-22 | PD 诱骗器电压档 | 5V/9V/12V/15V，可到 20V | | 手稿\2026-10-22\README.md:14 | 高
手稿2026-10-22 | PD 诱骗器电流 | 2–3 | A | 手稿\2026-10-22\README.md:14 | 高
手稿2026-10-22 | 电荷泵变比 | 1×/1.5×/2× | | 手稿\2026-10-22\README.md:14 | 高
手稿2026-10-22 | 电荷泵输入输出对应 | 5V→5V、9V→4.5V、12V→6V、20V→5V | | 手稿\2026-10-22\README.md:14 | 高
手稿2026-10-22 | 附加稳压器输入范围 | 3–6V→5V | | 手稿\2026-10-22\README.md:14 | 高
手稿2026-10-22 | 高速差分对方案 | TMDS 已定；DVI/HDMI/DP 未定 | | 手稿\2026-10-22\README.md:14 | 高
手稿2026-10-22 | 禁止使用的稳压方案 | LDO | | 手稿\2026-10-22\README.md:14 | 高
手稿2026-10-22 | 依赖清单中的编译调试链版本 | VS 2026 | | 手稿\2026-10-22\README.md:13 | 中
