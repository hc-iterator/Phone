# dsh-task-memory（A 阶段）

任务级记忆压缩：**任务边界就是压缩单元**。开任务 → 干活 → 关任务，关的那一刻把过程压成一张
保留卡；过程原文写外部日志，上下文里只留卡 + 指针，需要细节时 `task_recall` 读回。

## 状态

- **A 阶段（本次）**：任务边界、三层保留卡、外部原文指针、注入、门控、pin、自测。
- 未做（下一轮）：按 60/70/80% 自动换出、召回预算/冷却/LRU、墓碑合并成分层索引、KV cache 分区。
- 也**没碰** `dsh-auto-compact`。

## 工具

| 工具 | 作用 |
|---|---|
| `task_open(goal, level?, scope?)` | 开任务。同一会话已有活跃任务时，新任务自动成为它的**子任务**。`level` 取 `L0/L1/L2/L3`（默认 L1）。 |
| `task_close(result, lessons?, keyFacts?, openQuestions?)` | 关当前活跃任务并写卡。`lessons` 可传字符串数组，也可传 `{symptom, cause, fix, nextCheck}`；`keyFacts` 一律 pin。 |
| `task_list(limit?)` | 活跃任务 + 最近关闭卡的一行索引、token 估算、指针。 |
| `task_recall(id, rawLimit?)` | 读回整张卡，可选带最后 N 条原文。 |
| `task_pin(id, on?)` | pin / 取消 pin：pin 的卡永远不被预算挤掉。 |
| `task_exempt(reason, toolName?)` | **单次豁免**：没有活跃任务时，放行下一次（匹配工具名的）调用，一次即作废。 |

## 单次豁免（B 阶段）

只在门控打开（`requireActiveTask: true`）时才有意义：没开任务时，`task_open`/`task_exempt`
之外的调用会被拒；`task_exempt` 可以换出**一次**调用机会。

**状态机（严格）**

```
grant（未消费、未过期）
  ├─ 首次命中「同会话 + 工具名匹配」的调用 ──▶ consumed（终态，不能再用）
  ├─ 超过 TTL（默认 60s） ─────────────────▶ expired（终态）
  └─ 命中危险操作 ─────────────────────────▶ 拒绝（不消费；另记一条 deny 台账）
```

- **不能续期**（过期就是过期，要重新 `task_exempt`）；
- **不能批量**（每次申请只覆盖一次调用）；
- **不能跨会话**（`sessionId` 不同一律不认）；
- **不能覆盖危险操作**：`plugin_manager` / `plugin_load` / `plugin_unload` / `dsh_restart*` /
  `gui_launch` / `gui_close` / `session_trash` / `session_gc_apply` / `blank_reaper`，
  以及 `pwsh`/`bash` 里的 `rm -rf`、`Remove-Item -Recurse`、`Stop-Process` 等，
  和写 `DSH_HOME` 或工作区外的文件——**有豁免也拒**，提示走 `gate_request` 审批。

**台账**：`%DSH_HOME%\task-memory\exemptions.jsonl`，只追加不改写，每行固定字段：

```jsonc
{ "at": "ISO", "kind": "grant|consume|deny-dangerous", "sessionId": "…",
  "id": "ex-…", "reason": "…", "toolName": "pwsh|null",
  "consumedAt": null, "consumedTool": null }
```

`task_list` 会列出当前会话**未消费**的豁免及剩余秒数。


## 存储

```
%DSH_HOME%\task-memory\
├── tasks\<id>.json      保留卡（下面这份 schema）
├── raw\<id>.jsonl       过程原文：每行一条 {t, tool, args(截断)}
└── index.json           墓碑：一行一条索引（id/类型/token/摘要/指针）
```

卡 schema：

```jsonc
{
  "id": "tm-<base36时间>-<6位随机>",
  "kind": "task-card",
  "level": "L0|L1|L2|L3",
  "goal": "一句话目标",
  "scope": "可选：涉及的文件/模块",
  "sessionId": "session-…",
  "parentId": "tm-…|null",          // 父任务
  "childIds": ["tm-…"],             // 父卡只存子卡 id，不存子任务细节
  "status": "open|closed",
  "openedAt": "ISO", "closedAt": "ISO|null",
  "card": {
    "result": "事实性结果：最终命令/配置/路径/版本/验证结论",   // 第一层
    "lessons": ["现象 → 原因：… → 修复：… → 下次先查：…"],       // 第二层
    "keyFacts": ["自写代码/配置/决策/约束"],                     // 第三层（永不裁剪）
    "openQuestions": ["未决问题"],
    "pointers": [{ "kind": "raw", "path": "task-memory/raw/<id>.jsonl", "lines": 12 }]
  },
  "tokens": { "card": 137 },        // 估算：中日韩 1 token/字，其它 4 字符/token
  "pinned": false,
  "truncated": false                // 写卡时是否因预算被裁过
}
```

预算：按等级 `L0 120 / L1 160 / L2 200 / L3 200`，再与 `cardMaxTokens` 取小。
裁剪顺序：未决问题 → 教训压成一行 → 结果截断；**`keyFacts` 永远不动**。

## 注入

`agent/created` 时按 agent 注册一次 `systemPrompt.context`，`text` 是函数（每次装配求值），
`order: 900` 放在靠后位置 —— 前面的内容保持稳定，只有卡变化时这一段才变。

## 配置

```yaml
requireActiveTask: false   # 门控：打开后，没有活跃任务时禁止调用非 task_* 工具
maxClosedCards: 5          # 注入里最多带几张已关闭卡（pin 的另行保留）
cardMaxTokens: 200         # 单卡 token 上限
rawDigestChars: 200        # 原文里单条参数摘要上限
```

## 自测

```powershell
node test\task-memory.test.mjs
```

覆盖：卡字段完整 / 父卡不含子细节 / 预算裁剪且 keyFacts 保住 / 存储与 recall 读回 /
pin 不被换出 / 墓碑一行索引 / 渲染只留摘要不含过程 / 门控四种组合。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-task-memory"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-task-memory` 一次装好 junction 与挂载行。
