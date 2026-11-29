# 补丁：dsh-wechat-plugin 恢复 `/switch all <编号>`

> 背景：2026-11-11 用户把微信插件从 **0.36.5** 升级到 **0.47.0**。新版把命令改成两级（`/list all` 先列会话夹 → 回复编号进入 → `/switch <编号>`），
> 用户要求**尽可能小的改动**恢复旧语法 `/switch all <编号>`。

## 改动位置

| 文件 | 位置 | 说明 |
|---|---|---|
| `dist/core/lib/router.js` | `case '/switch'`（约 L223） | 新增 `all` 分支：空参打印跨工作区清单；带参走 `#switchTo` 并传入扁平编号池 |
| `dist/core/lib/router.js` | 新增方法 `#flatAllRows()`（约 L515） | 把各工作区会话拼成一张去重的、最新在前的清单 |

备份：同目录 `router.js.bak-<时间戳>`（本次为 `router.js.bak-20261111-172550`）。

## 行为

| 输入 | 结果 |
|---|---|
| `/switch all` | 打印**全部工作区**的会话清单（编号连续），与后续切换用的编号一致 |
| `/switch all <编号>` | 按这份清单的编号切换；也支持 `all: 12`、`all 12` 写法 |
| `/switch <编号>`（原有） | 不变（本工作区/当前清单） |
| `/list all`（新版） | 不变 |

## 依赖的内部函数（均为包内已有，未改动）

`#gateway.listSessions()`、`#ownSessions()`、`#folders()`、`#rowsIn()`、`#switchTo()`、`renderSessionScreen()`、`compareSessionsNewestFirst`。

## 验证

1. `node --check dist/core/lib/router.js` → 通过；
2. 差异行数：**+49 / −2**；
3. 重启 DSH 后，在微信里发 `/switch all` 应看到跨工作区清单；发 `/switch all 2` 应切到第 2 条。

## 注意

- **升级插件会覆盖此补丁**（node_modules 里改的）。升级后按本文件重放即可（3 处：`case '/switch'` 分支、`#flatAllRows()` 方法）。
- 如果上游以后把 `/switch all` 做回来，这个补丁就可以删掉。

---

# 补丁（2026-11-14）：转发「思考 / 工具调用」进度

> **已取消（2026-11-16，用户决定不实现）。以下是设计记录，不执行。**
> 补丁从未落盘：脚本只写在工作区，写入 `node_modules` 的提权被用户拒绝后即停手；
> 插件目录未被我改过一个字节（用户自己把 `services.js` 回滚到 `services.js.bak-20261116-213439`，
> `host.js` 未改动）。未落盘的脚本与临时副本已丢弃。

## 一、为什么要补

插件原来的 `lib/services.js#readStreamFrame()` **只把 `text-delta` 当正文**，其余 chunk 一律丢弃：

```js
switch (item.type) {
  case 'text-delta': return {...文本};
  default: return observed;   // reasoning-delta / tool-call-delta 全被丢掉
}
```

实测到的 chunk 词汇表（来自 `%DSH_HOME%\wechat\boot.log`）：
`block-start`、`reasoning-delta`、`block-end`、`text-delta`、`tool-call-delta`、`usage`、`finish`。

所以手机上表现为：**模型长时间没输出时，微信里一片安静**，直到最终答案才出现。

## 二、行为规范（用户定稿）

### 2.1 符号

| 场景 | 文案 |
|---|---|
| 思考进行中 | `🧠 思考（进行中）` |
| 思考完成（≤10s） | `🧠 思考（2.3s）` |
| 思考完成（>10s） | `🧠 思考（完成，12s）` |
| 工具进行中 | `⚙️ read_file（进行中）` |
| 工具完成（≤10s） | `✅ read_file（2.3s）` |
| 工具完成（>10s） | `✅ read_file（完成，12s）` |

- **思考恒用 `🧠`**；工具进行中 `⚙️`、完成 `✅`；
- **全程不出现扳手 🔧**，也不加 🟢 之类多余符号；
- `2.3s`：十秒内保留一位小数；`12s`：十秒以上取整。

### 2.2 时序规则

1. **≤10 秒就返回**：不预发；返回时直接发**一条**，括号里是**实际耗时**；
2. **>10 秒还没返回**：到第 10 秒**立刻**发一条 `（进行中）`；
3. 这类超时的活动，返回时是否再发"完成"由开关 `notifyOnFinish` 决定（默认 `true`，即**发**）；
4. 一次只允许一个活动进行：思考与工具互斥，开始新的会把上一个收尾；
5. 只有**回合结束**（`end` 帧）才清空整轮状态；`finish` / `block-end` 仍然**不算**回合结束
   （一个带工具的回合有多个 step，按 `finish` 切会把一条答案拆成好几条微信）。

### 2.3 纯文本约束（实测教训）

`✅` 如果被包进反引号 / `**加粗**` / 代码块，微信里会退化成黑白字形。因此：

- 状态消息**整行裸文本**发送：不反引号、不加粗、不代码块、不列表符号；
- **每条状态 = 一条独立消息**，不拼进正文的 Markdown，也不和正文同条发出；
- 源码里那几行的反引号只是 JS 模板字符串语法，**不进入字符串内容**（单测专门断言了这一点）。

## 三、设置项（都从现有 settings 读，没有写死）

| 键 | 默认 | 作用 |
|---|---|---|
| `forwardThinking` | `true` | 是否转发思考 |
| `forwardToolCalls` | `true` | 是否转发工具调用 |
| `notifyOnFinish` | `true` | 超过 10 秒的活动，完成后是否再补一条 |

两个开关全关时，行为与未打补丁**完全一致**（单测 G 组覆盖）。
阈值 `PRE_NOTICE_MS = 10_000` 是常量，不开放配置。

## 四、改哪几个文件

### 4.1 `lib/services.js`

- `readStreamFrame()` 增加两条分支：
  - `reasoning-delta` → 返回 `reasoning`（候选字段名依次尝试：`text` / `delta` / `textDelta` / `content` / `reasoning` / `thinking` / `value`）；
  - `tool-call-delta` → 返回 `toolCall: { name, argsDelta, toolId }`（候选名同上思路）；
  - 两者都额外返回 `chunkShape`：**一次性**记录该 chunk 的字段名与值前 80 字符，用来确认真实字段，而不是猜第二次。
- **`text-delta` 分支一字不改**（正文缓冲、settle 窗口、配额全挂在这条路上）。
- 新增 `ActivityTracker`（纯逻辑、无 I/O、可注入时间）：决定"发什么、什么时候发"。

### 4.2 `lib/host.js`

| 位置 | 改动 |
|---|---|
| 顶部 import | 引入 `ActivityTracker`、`PRE_NOTICE_MS`，并建两张模块级 Map（trackers / timers） |
| `onAssistantFrame()` | 解构新字段；打一次 `chunkShape` 日志；**不再因为"没有正文"提前返回**（否则纯思考回合会被丢掉） |
| `#forwardProgress()`（新增） | 把 `text/reasoning/toolCall/completed` 喂给 tracker，拿到文案后逐条发送 |
| `#armProgressTimer()`（新增） | 活动可能**静默**（工具挂住不再来 delta），所以第 10 秒这一刀必须靠定时器，不能靠"下一条 delta" |
| `#sendNotices()`（新增） | 每条状态各发一条消息（走 `#reply`，与正文同一套配额/回复令牌） |
| `readSettingsPatch()` | 接收 `forwardThinking` / `forwardToolCalls` / `notifyOnFinish` 三个布尔 |

### 4.3 `dist/core/lib/state.js`

三处都要加（该文件注释写明：**加了设置不加 validator 会导致重启后设置丢失**）：

1. `DEFAULT_SETTINGS`：三个键默认 `true`；
2. `resolveSettings()`：`stored.x ?? DEFAULT_SETTINGS.x`；
3. `SETTING_VALIDATORS`：布尔校验。

## 五、如何应用

### 5.1 一条命令（推荐）

```powershell
pwsh -File C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\tools\patch_wechat_progress.ps1
```

脚本做的事（每步都有断言，改不到就整体中止、绝不半改）：

1. 三个文件各备份成 `<文件>.bak-<yyyyMMdd-HHmmss>`；
2. 整体写入新的 `lib/services.js`；
3. 对 `lib/host.js`、`dist/core/lib/state.js` 做**定点替换**，每处断言"恰好命中 1 次"；
4. 三个文件跑 `node --check`。

**权限**：只写这三个文件，普通用户权限即可（不需要管理员）。
**生效**：需要重启 DSH（**由 PicoMode 统一发**，本补丁自己不动重启）。

### 5.2 回滚

```powershell
cd C:\固态盘秘钥\.dsh\profiles\web\node_modules\dsh-wechat-plugin
Copy-Item lib\services.js.bak-<时间戳> lib\services.js -Force
Copy-Item lib\host.js.bak-<时间戳> lib\host.js -Force
Copy-Item dist\core\lib\state.js.bak-<时间戳> dist\core\lib\state.js -Force
```

## 六、验证

### 6.1 已做（在临时副本上，不碰 `node_modules`）

```
node --check  services.js           通过
单测          36 项 / 0 失败        PROGRESS_TEST=PASS
```

单测覆盖（`tools\_tmp_progress_test.mjs`）：

| 组 | 内容 |
|---|---|
| A | `readStreamFrame` 能取到 reasoning / toolCall / toolId；`text-delta` 行为不变；`chunkShape` 有字段形状 |
| B | 思考 ≤10s：开始时**不发**，结束发 `🧠 思考（2.3s）` |
| C | 思考 >10s：9.999s 不发、10s 发 `（进行中）`、不重复发、结束发 `（完成，12s）` |
| D | 工具 ≤10s：发 `✅ read_file（2.3s）`；同一 `toolId` 的后续 delta 不重开活动 |
| E | 工具 >10s：发 `⚙️ read_file（进行中）`，完成发 `✅ read_file（完成，12s）` |
| F | `notifyOnFinish=false`：仍发"进行中"，完成后**不补发** |
| G | 两个开关全关：任何情况都不发（与未打补丁一致） |
| H | 换工具：前一个立刻收尾、后一个开启 |
| I | 阈值确实是 10000 |
| 全组 | 每条状态消息断言：无反引号 / 无加粗 / 无代码块 / 无列表符 / 单行 |

### 6.2 落盘后还要做的

1. 重启后跑一轮"只有思考、没有正文"的回合 → 微信应收到 `🧠` 那几条，且正文照旧；
2. 跑一个耗时长（>10s）的工具 → 先 `⚙️ …（进行中）`，完成 `✅ …（完成，12s）`；
3. 查 `boot.log` 里的一次性日志 `chunk shape reasoning-delta: …` / `chunk shape tool-call-delta: …`，
   **确认真实字段名**与代码里候选列表一致（若不一致，改候选列表即可，其余逻辑不动）。

## 七、已知不确定（老实话）

1. **真实字段名尚未在真机确认**：`reasoning-delta` / `tool-call-delta` 的具体键名是照常见命名写的候选列表，
   靠 `chunkShape` 一次性日志兜底；这也是为什么先记日志、而不是把某个名字写死。
2. **工具的"结束"是推断的**：流里没有明确的 tool-result 帧，本补丁以「换工具 / 出现正文 / 回合结束」
   作为收尾信号。若某个工具跑完很久才出正文，耗时会偏大——这是数据源限制，不是逻辑错。
3. **思考 >10s 的完成文案是外推**：用户只给了工具的 `（完成，12s）` 样式，思考按同样形状写成
   `🧠 思考（完成，12s）`；若要不同文案，改 `ActivityTracker#finish` 一处即可。
4. **同一工具被连续调用两次**：只要 `toolCallId` 稳定就不会合并错；若该字段缺失，退化为"按工具名"判同一次，
   连续两次调同一工具会被合并成一次（少发一条，不会多刷屏）。

## 八、经验记录（本任务已取消，只留结论）

1. **chunk 词汇表是实测的**：`block-start / reasoning-delta / block-end / text-delta / tool-call-delta / usage / finish`；
   只认 `text-delta` 当正文，就会把思考与工具调用整体漏掉（手机上表现为长时间静默）。
2. **10 秒分档要分两路**：≤10s 不预发、完成时发一条带真实耗时；>10s 必须在第 10 秒由**定时器**弹"进行中"——
   活动经常是静默的（工具挂住后不再来 delta），靠"下一条 delta"永远等不到那一刻。
3. **emoji 只有裸文本才彩色**：`✅` 被反引号 / 加粗 / 代码块包住就退化成黑白字形，
   所以状态消息必须整行纯文本、每条单独一条，不能拼进正文 Markdown。
4. **patch 锚点极易失效**：`node_modules` 里的包一升级，行号与原文都会变。
   每处替换必须断言"恰好命中 1 次"，改不到就整体中止（绝不半改），并先落 `.bak-<时间戳>` 备份。
5. **落盘先确认权限**：写 `node_modules` 属工作区外写入，会触发提权；
   用户拒绝时**不得绕过**，改为报给上级定夺、或让用户自己执行脚本。
