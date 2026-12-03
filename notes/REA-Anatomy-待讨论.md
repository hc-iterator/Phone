# 待讨论：REA 与 Anatomy

> 用户 2026-10-20：*"Anatomy 似乎也不错，记一下，晚点讨论"*
> 本文只做记录，**不做决定**；结论等讨论后写进 `docs/需求.md` 或相应文档。

## 1. REA（已克隆，未注册）

- 仓库：<https://github.com/morluto/rea> ｜ 站点：<https://rea.tools>
- 定位：**Reverse Engineer Anything** —— 一个面向逆向工程的 MCP 服务器 + 工作流指令；桥接 **Ghidra / Cutter / Hopper / pwndbg / pwntools / mitmproxy / Android / native / nativeaot**（`bridge/` 目录）。
- 实时数据（2026-10-20 取 GitHub API）：★343,625 ｜ fork 86,631 ｜ issues 1,405 ｜ TypeScript ｜ MIT ｜ 创建 2026-04-14 ｜ 最后 push 2026-10-20 12:54 ｜ 体积 89,033 KB。
- 最新 release：`rea-agents-6.7.0`（2026-10-18）；上一个 6.6.0（同日）、6.5.0（10-14）。
- **本地副本**：`_third_party/rea`（`git clone --depth 1`，73.6 MB / 4807 文件，v6.7.0）。
- **对 DSH 的原生支持**（源码证据）：
  - `src/application/SupportedClients.ts` 的 `format` 枚举里有 `"dsh"`；
  - `src/application/DshCordisPatch.ts`：`DSH_ENTRY_ID = "rea-mcp"`、`DSH_CLIENT_PACKAGE = "@deepseek-ai/dsh-mcp-client"`；
  - `docs/client-configuration.md`：*"`rea setup --client dsh` appends (or replaces) the REA entry in the home patch `$DSH_HOME/cordis.patch.yml` … The home patch applies to every Harness profile, so the registration is written once and no per-profile edit is needed."*；`rea doctor --client dsh` 可自检；`rea uninstall` 可移除（无 `--client`）。
- 本机条件：`@deepseek-ai/dsh-mcp-client` 与 `dsh-mcp-resources` **已随 DSH 安装**（在 dsh 的 `node_modules/@deepseek-ai/` 下）；当前 profile 的 bundles 列表里**没有** mcp 相关 bundle；`C:\固态盘秘钥\.dsh\cordis.patch.yml` **尚不存在**。
- CLI 已确认（`npx -y rea-agents@latest setup --help`，37.9 s，exit 0）：`setup [--yes|-y] [--client <array>] [--all-detected] [--dry-run] [--install-hopper] …`。

**停在哪一步**：还没有执行安装。因为 `rea setup --client dsh` 会**写工作区之外**的 `$DSH_HOME\cordis.patch.yml`，并且**要重启 DSH** 才生效 —— 等用户一句确认再动（可用 `--dry-run` 先看计划）。

## 2. Anatomy（待确认对象）

- 用户只给了名字 *"Anatomy"*，**我没有验证到具体仓库**（GitHub 搜索无结果 / 未命中），**不做任何猜测性描述**。
- 待用户补：仓库链接（或作者名）、它解决什么问题、和 REA 是互补还是重叠。
- 讨论时要回答的问题：
  1. Anatomy 与 REA 的能力边界（静态 vs 动态、二进制 vs 运行时、是否有 MCP 接口）；
  2. 要不要接进 DSH（若也是 MCP，可复用同一套 `cordis.patch.yml` 注册方式）；
  3. 与 1 号任务（PvZ 逆向）的关系 —— 只用于**研究自己那份二进制**，不产出受版权保护的源码。

## 3. 相关决定（先记着）

- 任务 1（PvZ 全量源码）：**不做**（复制 PopCap 版权代码）。可做的是 clean-room 重写（2–4 周 MVP / 2–3 个月接近内容量）。
- 任务 2（超级安装包）：已交付 `out\PicoPhone-Installer-EasyX.exe` + 验收清单；剩余 5 条已知缺口见 `oneclick-installer/docs/VM-验收清单.md` §8。

## 4. Filee（用户 2026-10-20 给的链接）

- 仓库：<https://github.com/KnifeLemon/Filee> ｜ 站点：<https://filee.sh>
- 自述：*"Free, open-source file converter. Convert 244+ formats offline by drag & drop — images, PDF, Word, Excel, PowerPoint, HWP/HWPX, video, audio, e-books and archives. No upload, no Office needed."*
- 实时数据（2026-10-20 取 GitHub API）：★7,482 ｜ fork 452 ｜ issues 69 ｜ **C# / Avalonia** ｜ MIT ｜ 创建 2026-09-29 ｜ 最后 push 2026-10-20 13:16 ｜ 体积 11,573 KB ｜ 主页 `filee.sh`。
- topics：`audio-converter, avalonia, batch-conversion, converter, csharp, document-converter, docx-to-pdf, dotnet, drag-and-drop, file-conversion, file-converter, heic-converter, hwp, hwpx, image-converter, linux, macos, pdf-converter, video-converter, windows`
- 交互形态（README）：按住 <kbd>Ctrl</kbd> 拖文件 → 光标处弹出**甜甜圈菜单** → 丢到目标格式上完成转换；有命令行入口（`#command-line`）。
- 与 REA 的关系：**完全不同域**（文件格式转换 vs 二进制逆向），属于"看着好用的工具"这一类，不是同一技术栈的竞品。
- 对我们可能有用的两点（**推断，未验证**）：
  1. **Avalonia + C#** 的桌面交互（拖拽 + 光标处径向菜单 + 全离线）——和我们正在做的安装器 GUI（EasyX 自绘）是两条路，可参考其交互设计；
  2. **"244+ 格式、全离线、不依赖 Office"** 的实现思路（大概率是外挂 LibreOffice/ffmpeg 之类的便携引擎）——若以后要打包"全离线工作站"，这种"引擎 + 薄壳"的结构值得借鉴。
- 待办：要不要 clone 看实现（当前未 clone，体积 11.5 MB，可 `--depth 1`）。