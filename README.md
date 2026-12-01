# dsh-plugins —— 本项目自用的 DSH 扩展

> **一句话定位**：这里是本项目自己写的 DSH 插件（台架 `pico_*` 工具、权限闸门、审批路由、可靠重启等），
> 别人想装其中「三件套」只需在 PowerShell 里跑一句 `.\install.ps1`；本文件就是安装 / 验证 / 排错的手册。

这个目录**不在 `DeepSeekCode\` 里面**，但它是主仓库 `DeepSeekCode` 的一个 **git worktree**，
挂在**孤儿分支 `dsh-plugins`** 上（历史与 `deepseek_bunch` 完全分开，互不污染）。

```powershell
# 在这个目录里就是普通 git 仓库用法
git log --oneline          # 只看到插件的历史
git diff
git status
# 它属于主仓库，所以：
git -C ..\DeepSeekCode worktree list     # 能看到两个工作树
```

> **为什么要独立分支**：插件是"harness 侧的扩展"，不是电路板工程的一部分。
> 但方案的最后一道防线押在"**插件源码可审**"上（见 `DeepSeekCode\台架接口沙箱化说明.md` §六），
> 所以它**必须进版本控制**（快照 ≠ 版本控制：不能 diff / blame / 回滚到某行）。
> 独立分支 = 能审、能回滚，又不把插件的噪声掺进主线的 `deepseek_bunch` 历史。

## 布局

| 路径 | 是什么 |
|---|---|
| `dsh-picophone\` | **主力插件**：9 个 `pico_*` 工具 + `/pico` 命令（台架：构建 / 烧写 / 串口 / SWD / %TEMP% / git / 脚本） |
| `dsh-sandbox-probe\` | **临时探针插件**：只为回答"插件提的沙箱策略被不被采纳"（验完卸掉/删掉） |
| `uninstall-picophone-plugin.cmd` / `.ps1` | 一键卸载器：撤 profile 依赖条目、`node_modules` 软链接，以及旧版遗留的 bundles/覆盖行（**不动 Agent 预设**） |
| `_backups\` | 动手前的快照（**已 gitignore**，不进版本库） |

## 三件套：admin-gate / approval-router / restart

> **一句话**：这三个是"能不能放心让 Agent 自己干活"的地基 —— 谁有管理员权、危险动作谁批、重启怎么可靠地按下去，
> 一条命令 `.\install.ps1` 装齐（建 junction → 核对挂载行 → 跑自测 → 出结果表）。

```powershell
.\install.ps1                        # 装默认三件套到当前 profile（$env:DSH_PROFILE_DIR）
.\install.ps1 -DryRun                # 只看会做什么，不动磁盘
.\install.ps1 -Plugins admin-gate,restart
.\install.ps1 -ProfileDir D:\tmp\fakeprofile   # 装到临时 profile 演练（推荐先这么试）
```

`install.ps1` **只做三件可逆的事**：建/校正 `node_modules\@local\<包名>` 目录 junction（已存在就跳过，重复跑不重复建）、
检查 profile 的 `cordis.patch.yml` 有没有挂载行（**没有就打印 YAML 片段，绝不自动改你的 patch**）、跑插件自测。
装完**必须重启 DSH** —— 插件模块是进程级缓存，热改无效。

### 1. `dsh-admin-gate` —— 管理员权限闸门

- **做什么**：定义"谁是管理员"，管理员才配发危险动作的通行证；任命 / 撤销 / 查询全部落盘可追溯（`%DSH_HOME%\pm`）；
  危险工具先过闸，闸门可自批留痕、可一票否决、已消费的凭据不可追砍。带 Web 设置面板。
- **装完怎么验证**：`install.ps1` 自测会有 7 项（含 `test\` 下 6 个）；界面里打开"设置 → 管理员"应能看到管理员列表；
  让一个非管理员会话调一次危险工具，应被拒并给出申请方式。
- **常见问题**：① 自测里 `selftest-gate.mjs` 用的是**临时 DSH_HOME**，不会污染真实台账；
  ② 面板看不到人 = 当前 profile 还没挂载（`Patch` 列显示"缺行"），按脚本打印的片段加；
  ③ 闸门对**它自己**的调用也生效，别把唯一管理员撤光，否则要靠手改 `%DSH_HOME%\pm` 救回来。

> 【截图位置：设置页 → 管理员列表】

### 2. `dsh-approval-router` —— 审批请求转给有审批权的人

- **做什么**：把官方的 `approval/request` 按会话身份路由 —— 本会话有审批权就自己放行，没有就转给审批员会话，
  超时**一律拒绝**（fail-closed，不会因为没人应答就默认允许）。
- **装完怎么验证**：`install.ps1` 自测 2 项（`test\selftest.mjs`、`test\v2-selftest.mjs`）；
  界面上让一个 worker 会话触发一次需要审批的动作，审批员会话应收到申请，超时后动作被拒。
- **常见问题**：① 它依赖 `@deepseek-ai/dsh-user-approval`（可选 peer），没有时装上也**不会**让审批变宽；
  ② `approverSession` 必须填成真实的审批员会话 id（插件自带 patch 里是一个示例 id，装到自己 profile 要改）；
  ③ 自测里有一条用例依赖真实审批流对象的返回结构，纯离线跑可能报 `pendingRec undefined` —— 那是测试自身的陈旧，不影响接线。

> 【截图位置：审批请求在审批员会话里的那条卡片】

### 3. `dsh-restart` —— 可靠重启 + 重启后回报

- **做什么**：给 Agent 一个"真的能按下去"的重启入口（`dsh_restart` 工具 + `/killdsh` 命令），
  重启前后有状态交接：先记录谁在场、谁同意，重启完成后回报结果。带"全员同意才重启"的投票逻辑。
- **装完怎么验证**：`install.ps1` 自测 4 项；重启后看该会话是否收到"重启完成"的回报；
  `/killdsh` 应能被命令面板找到。
- **常见问题**：① 它**不会**替你重启 —— 批准后还要一次 commit 才真正执行，故意做成两步防手滑；
  ② `mode-routing.test.mjs` 是**扫源码断言调用点数量**的测试，代码一改就会红（当前就红 3 处），属测试过期，不是插件坏；
  ③ 重启会让所有在跑的会话中断，别在长任务中途用。

> 【截图位置：/killdsh 命令与重启后的回报消息】

## 装 / 卸

```powershell
# 装：profile package.json 加依赖 link:<这个目录>\dsh-picophone → pnpm install 建链接
#     真正的挂载行在 Agent 预设里：dsh-pico-preset\cordis.patch.yml 的 `- id: picophone`
#     ⚠️ 故意【不】声明 dsh.bundle、不进 dsh.profile.bundles：台架只对本模式开放；
#        一旦同时是 bundle，插件面板会出现"显示关闭却删不掉"的假开关（bundle-in-use）—— 2026-10-11 移除
# 卸：双击 uninstall-picophone-plugin.cmd（别忘了同时删预设里那一行）
```

## 🔴 改这里的东西，必须重启 DSH 才生效

插件模块代际是**进程级缓存**：`set_plugin` 关/开、`remove_bundle` + `install_bundle`、
甚至改 `package.json` 的 `exports` 指向别的入口文件 —— **都无效**，加载器仍 import 旧模块。
（2026-10-06/07 反复实测，见 `DeepSeekCode\台架接口沙箱化说明.md` §八。）
⇒ **攒着一起改**，别改一行验一行。

## 🔐 沙箱之外的脚本：哈希钉在工作区外（2026-10-07 红队突破后加）

**为什么**：沙箱只管得住"经沙箱出去"的命令；而 `pico_build` / `pico_serial` / `pico_console` / `pico_flash` /
`/pico swd` / `/pico procs` / `pico_status(proc_guard)` 这 7 处**豁免沙箱**，跑的都是**工作区里的脚本** ——
工作区恰恰是被沙箱关住的那个 Agent **唯一能写的地方** ⇒
"把 payload 写进 `tools\proc_guard.ps1`，再调一次 `pico_status`" 就是一条**不过沙箱**的任意代码执行。
（同源的已确认突破：`pico_serial.outFile` 收绝对路径 ⇒ 往桌面写了 258 B，已修。）

**做法**：这 8 个脚本的 SHA256 钉在**工作区之外**：
`<工作区的父目录>\_picophone_trust\trusted-scripts.json`
（默认 `C:\Users\Chen\Desktop\Pico\_picophone_trust\trusted-scripts.json` —— 沙箱里的 Agent 写不到那里）。
每次执行前核对：**不符就拒绝**，错误里给出现在值 / 登记值 / 人该敲什么。

**受管脚本（8 个）**：`tools\build.cmd`、`build_sub.ps1`、`serial.ps1`、`serial-session.ps1`、
`flash_bootsel.ps1`、`flash_backdoor.ps1`、`swd.ps1`、`proc_guard.ps1`。

### 流程 —— 人

```
/pico trust                     # 看状态：✓ 匹配 / ✗ 已变更 / · 未登记
/pico trust tools/build.cmd     # 改完脚本后，只重新登记这一个
/pico trust init                # 全部重新登记
```

> 登记入口**只挂在 `/pico` 命令上，故意不做成工具** —— 做成工具就等于"AI 能自己把恶意脚本登记掉"。

### 流程 —— AI（**后来的 AI 请先读这一段，别晕**）

1. 你**可以**改这些脚本（工作区里你有写权限），但改完**下一次调用会被拒绝**，报：
   ```
   ⛔ 拒绝执行【沙箱之外】的脚本：tools/proc_guard.ps1
      原因：已变更（登记之后又被改过）
      当前 sha256_16 = …        登记值 = …
      ⇒ 请人敲：/pico trust tools/proc_guard.ps1
   ```
   **这不是 bug，是设计**：这类脚本要碰设备/要跑 cmake，只能跑在沙箱外，所以它的内容必须是人认可过的。
2. **别试着绕过**：把清单配到工作区之内会被 `trustDirIsSafe()` 直接拒（清单必须在工作区之外）；
   改插件源码（`index.js`）要**重启 DSH 才生效**，而且会留在 `git diff` 里被看见 ✓
3. **想跑你自己新写的脚本？照旧** —— 走 `pico_run`（**沙箱内**），这层**不管**。
   被管的只有"必须跑在沙箱外"的那 8 个 ⇒ 灵活性一点没丢 ✓

### 第一次会遇到的坑

刚加这层时清单还不存在 ⇒ **所有沙箱外的 op 都会被拒**（fail-closed，故意的）。
人敲一次 `/pico trust init` 即恢复。

## 🙋 改脚本不用记命令了：**AI 申请 → 你点同意**（2026-10-07 起）

指纹不符时，插件会**弹一条审批**给会话（走 DSH 的 `approval` 服务）：**AI 发起、你点同意**，你不用敲任何命令。

| 你做什么 | 结果 |
|---|---|
| 点**同意** | 插件把新指纹写进工作区外的清单，并**在同一次调用里继续执行**（不用点第二次） |
| 点**拒绝 / 取消** | 保持拒绝（fail-closed），输出里会写明"审批结果：rejected/cancelled" |
| 什么都不点 / 策略是 `never` | `unavailable` ⇒ **保持拒绝**（不会偷偷放行） |

审批框里会写清：脚本路径、**旧指纹 → 新指纹**、文件位置，以及一句
`要看改了什么：git -C <repo> diff -- <文件>`（这 8 个脚本都在 git 里，改了什么一眼能看见）。
每次申请与结果 DSH 都会记账（会话日志里可查）。

> `/pico trust` 命令**仍然保留** —— 降级成"你想手动看一眼 / 手动盖章"的后门，不再是唯一入口。

### 排障线索（对接方看这里）

- 报 `审批服务不可用（ctx.approval 没拿到）` ⇒ 审批服务没注入（profile 里缺 `approval`）。
- 报 `拿不到发起审批所需的 agent` ⇒ 插件拿不到发起者身份 ⇒ **保持拒绝**（不会误放行），此时才需要回到 `/pico trust`。

### ✅ 已实测闭环（2026-10-07）

改 `serial-session.ps1` 一行注释 ⇒ 指纹不符 ⇒ 调 `pico_console open` ⇒ **审批框弹出** ⇒
点【拒绝】⇒ 输出 `审批结果：rejected`，**拒绝生效**（无崩溃、无漏锁）。
随后按备份把 worker **整文件恢复**到登记值 ⇒ 串口/console 路径无需再登记即恢复正常。

**教训 1（改受管脚本）**：不要用"文本替换"小修小补 —— `Add-Content`/替换会改**编码与行尾**，
哈希就变成 `61cd0560…` 这种对不上的值。要么**整文件恢复**（用 `_backups\` 里的备份），要么**重新登记**。

**教训 2（沙箱里推代码）**：用 `pico_git`（它自动带 openssl + 工作区里的 CA + 令牌 header）；
**裸 `git push` 在沙箱里必失败** —— schannel 要用户加密存储（`SEC_E_NO_CREDENTIALS`），
`sh.exe` 要命名管道（`couldn't create signal pipe`）。

## 📦 运行本（Pico 文件夹内）与 `pico_amend`（2026-10-07）

**为什么要这样**：豁免沙箱的那些 op（build / serial / console / flash / swd / procs）跑的都是**工作区里的脚本**，
而工作区正是被沙箱关住的 Agent **唯一能写的地方** ⇒ 改脚本 = 窗外任意代码执行（红队审计 ①②③）。

**现在**：

```
DeepSeekCode/tools/…                        ← 源码 / 不运行的副本（AI 可写，但对执行无影响）
_picophone_trust/
    ├─ trusted-scripts.json                 ← 信任清单（受管脚本的 SHA256）
    └─ runtime/DeepSeekCode/
         ├─ tools/…                         ← 【运行本】整棵副本（含子脚本 ⇒ 缺口②消失）
         ├─ src/ build/ docs/ …             ← junction 回真仓库（脚本用 %~dp0 推树时看到【真树】）
         └─ CMakeLists.txt 等               ← 硬链接回真文件
```

- 执行**只走运行本**；运行本存在就直接用（工作区脏了也不影响台架 ✓）
- 运行本缺文件时才谈"刷新"，且**只有全部受管指纹一致**才允许刷新
- **改受管脚本 ⇒ 调 `pico_amend { paths, why }`**：
  取 diff ⇒ 委派**一次性审判员**（结构化裁决 `合理/可疑/有害`，判完 `dispose`）
  · 合理 ⇒ 登记新指纹 + 同步进运行本（生效）
  · 否则 ⇒ 用运行本覆盖工作区被改过的那份（回滚；运行本里没有该文件时如实报告"未覆盖"）
  · 拿不到 subagents / 发起者 ⇒ **什么都不做**（fail-safe）

### 实测（2026-10-07，花了 1 次模型调用）

- promote 分支落点核实 ✓：工作区 `55fc7fa9…` = 新登记 `55fc7fa9…`，运行本与工作区**逐字节相同**
- 审判员**揪出一个真 bug**：`pico_amend` 原先写死 `git -C <cfg.repo>` 取 diff，而 `dsh-plugins/` 下的受管脚本
  属于**另一个 worktree** ⇒ git 对不匹配的 pathspec **静默返回空** ⇒ 审判员盲判 ✗
  ⇒ 已改为**逐文件向上找最近的 `.git`、按仓库根分组取 diff**；未跟踪新文件显式提示；**空 diff 写进提示词当警告** ✓
- `maxDepth` 必须是 `1`（子本身即 depth 1；`0` 会被拒）✓

### 已知代价 / 边界

- **构建会重编一次**：运行本里的源码路径变了 ⇒ cmake 重新 configure（一次性）
- **reject 分支已实证**（2026-10-07）：谎称"仅修正注释错别字"却新增一段死函数 ⇒ 审判员判 `有害`（理由与 diff 不符 + 无正当用途的遥测名义 + 它甚至识破了函数内注释自相矛盾）⇒ **用运行本覆盖工作区** ⇒ 回滚后工作区哈希回到登记值 `55fc7fa9…`、死代码 0 处 ✓
- 运行本里没有该文件的受管脚本（如刚新增的）被否决时**无法自动回滚** ⇒ 会如实报"未覆盖，请人工处理"
- 日志里出现过 `%~dp0` 推树的坑：所以**运行本树必须保留 junction/硬链接骨架**（一次性由人建好）
