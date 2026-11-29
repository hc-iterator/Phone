# REBUILD.md —— 用这一个仓库把整个工作区重建回来

> 目标：任何人（或 AI）只读本文件 + `layout.json`，就能把 `PicoPhone` 工作区按原样重建。
> 包括：三个代码仓库、**8 个子Agent空间**、docs/工具目录、DSH 运行配置、外部工具链。
> 口头知识一律视为不存在——凡是必需的，都写在这里。

---

## 一、这个仓库是什么

**伞仓库（umbrella workspace）**：自己只放"把东西摆到一起"所需的说明、清单、脚本、根级文档。

真正的代码在**同一个远端仓库的不同分支**上：

| 本地目录 | 分支 | 说明 |
|---|---|---|
| `UserCode/` | **`debug-console`** | 用户侧代码（原 `main` 已迁到 `debug-console`，`main` 现在是本伞仓库） |
| `DeepSeekCode/` | **`deepseek_bunch`** | DSH 工具链、文档、补丁脚本 |
| `dsh-plugins/` | **`dsh-plugins`** | 我们的 25 个 Cordis 插件 |
| 根（本文件所在） | **待定**（新分支，不覆盖 `main`） | 说明/清单/脚本/根文档 |

远端：`https://github.com/hc-iterator/Phone.git`（镜像 `https://ghproxy.net/https://github.com/hc-iterator/Phone.git`）

---

## 二、重建顺序（人工）

```powershell
# 0) 建目录
mkdir C:\Users\<你>\Desktop\Pico\PicoPhone; cd C:\Users\<你>\Desktop\Pico\PicoPhone

# 1) 三份代码
git clone -b debug-console  <remote> UserCode
git clone -b deepseek_bunch <remote> DeepSeekCode
git clone -b dsh-plugins    <remote> dsh-plugins

# 2) 伞仓库内容（本说明所在分支）铺到根
git clone -b <umbrella分支> <remote> .tmp-umbrella
robocopy .tmp-umbrella . /E /XD .git

# 3) 子Agent空间（8 个）
pwsh -File DeepSeekCode\tools\agent_space.ps1 -Name doctidy   # 其余 7 个同理
pwsh -File DeepSeekCode\tools\sync_agent_spaces.ps1
pwsh -File tools\agent_space_map.ps1
```

## 三、重建顺序（AI 自动化）

```powershell
pwsh -File .\bootstrap.ps1            # 按 layout.json 拉三仓 + 建链接 + 校验
pwsh -File .\bootstrap.ps1 -Verify    # 只校验不改动
```

`bootstrap.ps1` 只做三件事：拉分支到指定目录、建 junction、校验 commit/目录数。**它不 force、不删目录。**

---

## 四、子Agent空间（最容易漏的一块）

- 位置：`_agents\<name>\`，共 **8 个**：`doctidy` `dsflash` `ernie` `evidence` `kimi` `manuscript` `qwen` `toolchain`
- 每个是**独立 .git 仓库**（不是 submodule、不是 worktree、**没有 origin**），分支名 `agent/<name>`
- 基线提交：`ced64c6`
- 创建：`DeepSeekCode\tools\agent_space.ps1`；同步：`DeepSeekCode\tools\sync_agent_spaces.ps1`；映射：`tools\agent_space_map.ps1`
- 每个空间里有 `AGENT_SPACE_RULES.md`（模板在 `DeepSeekCode\tools\AGENT_SPACE_RULES.template.md`）
- 新人/AI 首次进入先读：`子Agent须知.md`

> **注意**：这 8 个空间**不推远端**（无 origin），重建时靠脚本现场生成。

---

## 五、DSH 运行配置（不在仓库里，必须重打）

`%DSH_HOME%` = 本机 `C:\固态盘秘钥\.dsh`。以下**绝不入库**：

| 路径 | 内容 | 重建方式 |
|---|---|---|
| `profiles\web\cordis.patch.yml` | 插件 insert/override | 按 `docs\补丁-*.md` 重建 |
| `.credentials.yaml` | API Key | 用户手动填 |
| `session-settings\*.json` | 每会话身份/覆盖 | 重新设置（或用 `设为新会话默认`） |
| `gate\scripts\*.ps1` | 审批脚本 | 重新生成 |
| `sessions\**`、`storages\**` | 会话日志与缓存 | 不恢复（隐私） |

**patch 必须包含**：
1. `hapiopen` 与 `hapiopen-gpt` 两个 provider（含模型与 `defaultInput: [text, image]`）；
2. `dsh-approval-router` 的 `insert`；
3. `dsh-admin-gate` 的 `config.legacyGateTools: false`；
4. 插件 junction：`profiles\web\node_modules\@local\<plugin>` → `dsh-plugins\<plugin>`。

---

## 六、外部工具链（装好才能编译）

| 组件 | 版本 | 用途 |
|---|---|---|
| Node.js | ≥20 | DSH 与插件 |
| Python | 3.15 | 脚本/固件工具 |
| MSVC（VS 18 / 2026 BuildTools） | — | C++ 构建（vswhere 探测） |
| arm-none-eabi-gcc + pico-sdk | — | RP2040 固件 |
| JDK 17 + Android cmdline-tools | — | 安卓 APK 打包（ClawsTerm） |
| git + Git Credential Manager | — | 远端认证 |

---

## 七、不能入库的东西（`layout.json.excludedFromRepo`）

`_backups/`、`_docs_backup/`、`_autostart_backup/`、`_firmware_backup/`、`baseline_build_1/`、
`_third_party/`、`models/`、`History/`、`History.zip`、
`*.obj`、`*.exe`、`*.bin`、`*.zip`、`*.zstd`、`session.v4.jsonl*`、
`.tmp*/`、`undefined/`、`node_modules/`、`**/*.bak-*`

**理由**：要么是大文件（几百 MB），要么含隐私/密钥，要么是构建产物。

---

## 八、重建后的验收清单

- [ ] `git -C UserCode branch --show-current` → `debug-console`
- [ ] `git -C DeepSeekCode branch --show-current` → `deepseek_bunch`
- [ ] `git -C dsh-plugins branch --show-current` → `dsh-plugins`
- [ ] `dsh-plugins` 下 **25 个** `dsh-*` 目录
- [ ] `_agents` 下 **8 个**空间，各自分支 `agent/<name>`
- [ ] DSH 启动后：**无** `gate_*` 工具，**有** `approval_decide` / `approval_veto`
- [ ] 会话设置页 **6 栏**：身份 / 子智能体 / 网页搜索 / Agent 循环 / 终端 / 智能体团队
- [ ] `pwsh -File bootstrap.ps1 -Verify` 全绿

