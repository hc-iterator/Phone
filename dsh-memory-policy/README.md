# dsh-memory-policy（记忆管理 V1.6：按身份定三档策略）

> 手稿原话（丙页）：「`dsh-memory` 中「项目、墓碑、库」三层压缩**既不适合 Worker 这种耗材，
> 也不适合 Manager 不干活的**」。
> ⇒ 所以这里不是"三层"，是**三档**：同一个"上下文到阈值了"的时刻，不同身份得到**完全不同的处理**。

本插件不自己存身份，只读 `dsh-admin-gate` 的 `sessionSettings.get(agentId, 'identity')`；
身份拿不到就按 manager 档回落，不崩。

## 三档策略表

| 身份 | 档位 | 到阈值时做什么 | 留下什么 |
|---|---|---|---|
| `manager` | **compress** | 正常压缩：块 → 墓碑（一行索引）+ 库，受墓碑上限约束 | 索引 + 可 recall 的正文 |
| `approver` | **compress** | 同 manager | 同 manager |
| `worker` | **discard** | **过程直接丢**，只留"事实 + 经验"两张卡 | 1~2 张 120 字内的卡 |
| `tester` | **discard** | 同 worker | 同 worker |
| 其它 / 缺失 / 越权 | **compress** | 回落 manager 档，不崩 | 同 manager |

代码里就是一张表，改档位只改 `IDENTITY_TIER`：

```js
export const IDENTITY_TIER = {
  manager: 'compress',
  approver: 'compress',
  worker: 'discard',
  tester: 'discard',
};
export function policyFor(identity) { /* 未知 ⇒ 'compress' */ }
```

### 为什么 worker/tester 是「丢」而不是「压」

**记忆价值为负**：Worker 是耗材，它这一轮干了什么，对下一轮没有复用价值；
而"压缩过程"要把过程存成墓碑 + 正文 —— 等于**花钱把垃圾存起来**，还占墓碑名额、挤掉真有用的索引。

真正值钱的两样东西：

| 卡 | 字段 | 是什么 | 例子 |
|---|---|---|---|
| 事实 | `keyFacts` | 结论性的、可复用的客观事实 | "构建产物在 `build\PicoPhone.uf2`，80 KB" |
| 经验 | `lessons` | 下次别踩的坑、为什么 | "沙箱里 cmake configure 会挂死在 ABI 探测，得借现成旗标直连 gcc" |

`discardProcessForWorker()` 的行为很硬：**给定多少块就丢多少块**（`dropped = blocks.length`），
只按传入的 `pick.fact` / `pick.lesson` 保留两张卡（各截到 120 字）。**过程一个字节都不进存储。**

## 块重载（甲页：二级有损压缩）

换出 = 删掉"位置"，不是删掉"内容"：

1. `evictBlocks()`：每块记下原位 `index`，原位放墓碑，正文写进 `bodies\<id>.txt`；
   **`pinned` 的块永不换出**（哪怕到阈值）。
2. `memory_recall(id)`：把正文读回到**上下文末端**（不插回原位 —— 原位已经是墓碑了），
   同时给这块累计 `recalled` 次数与 `recalledAt`。
3. 下次整理 `reorganizeBlocks()`：
   - 这轮被 recall 过（`recalled > 0`）⇒ **移回原位替代墓碑**，恢复成整块正文；
   - 这轮没人打捞 ⇒ 清掉，墓碑一并消失。

## 墓碑收纳与分页查询

- 墓碑超过 `tombstoneLimit`（默认 20）⇒ 收纳一次：老条目折成一条
  「更早查询，请调用 `memory_query`」，新条目保留；
- `memory_query(page?, size?)` **默认分页 10 条（上限 50）**，只返回索引 + 一行摘要；
- `memory_recall(id)` 按 id 取正文 —— 查询接口**永远倒不出全部墓碑正文**。

## 会话级豁免

- 整段会话**只有**投票（轮询插件 / 权限插件拉起的）⇒ 下一轮直接替换成 `xxx投票`；
- 混合会话里的投票块同样折叠成 `xxx投票`；
- 带 `agent_bus`（`source: 'agent-bus'` / `agent-message`）或 `userinput` 的块**不进墓碑**，原样保留。

## 工具

| 工具 | 作用 |
|---|---|
| `memory_status` | 本会话身份 → 档位、阈值动作，以及墓碑条数/上限、可重载块数 |
| `memory_query(page?, size?)` | 分页查墓碑索引（只给索引 + 一行摘要） |
| `memory_recall(id)` | 按 id 取回一条正文（并计入 recall，影响下次整理回不回原位） |

## 存储

```
%DSH_HOME%\memory-policy\
├── tombstones.jsonl   墓碑索引（一行一条，JSON）
├── blocks.json        可重载块索引（含 index / recalled / recalledAt）
└── bodies\<id>.txt    墓碑正文（按需 recall）
```

## 配置

```yaml
pageSize: 10        # 查询默认每页条数（上限 50）
tombstoneLimit: 20  # 墓碑上限，超了收纳一次
summaryKeep: 3      # 旧 v1.2 摘要路径保留的参数，仅兼容旧配置用
```

## 自测

```powershell
node test\v16.test.mjs            # 40/40  V1.6 全量（三档 / 重载回原位 / 收纳 / 分页 / 未知回落 / 超预算 / pinned）
node test\memory-policy.test.mjs  # 24/24  v1.2 旧接口回归
```

## 已知遗留（不是设计，是兼容层）

- `summarizeForWorker()`（v1.2 的"摘要后保留前 N 段"）仍然导出，只有**旧自测**在用它；
  它**不在运行时路径上**，worker 档走的是 `discardProcessForWorker()`。
  留着是为了旧配置/旧调用不报错 —— 但**别把它接回 worker 档**，那等于把过程又存回来了。
- 真正的"到阈值就动作"的**触发点不在本插件**：这里只给判断（`decideAtThreshold`）与动作（换出/重载/收纳），
  由上层（记忆整理流程）按需调用。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-memory-policy"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-memory-policy` 一次装好 junction 与挂载行。
