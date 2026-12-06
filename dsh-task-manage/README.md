# dsh-task-manage（V1.6 核心）

任务卡 + 状态机。依据 `DeepSeekCode\docs\手稿\2026-12-02-记忆层级与插件完善\转写.md` 的**丙**（任务流控 V1.6）与**丁**（字段表 + 状态机）。

只做核心：**不做 UI、不做熔断的自动执行、用户话 token 先占位。**

## 九个字段

| 字段 | 规则 | 谁能看 |
|---|---|---|
| `name` | 1–20 字，必填 | 全体 |
| `goal` | **50–200 字**，必填（写不清 = 没目标） | 全体 |
| `steps` | 数组，每项 <200 字 | Worker / Manager（Tester 不看） |
| `checks` | 数组，每项 <50 字 | 全体（Tester 的主战场） |
| `urgency` | 1–10 字，缺省「一般」 | Manager / Worker（**Tester 不看**） |
| `fuse` | `{time, money, token}`，**隐藏键** | **任何人都不回显** |
| `status` | 3 阶段 × 未开始/运行中/已完成 | 全体 |
| `board` | 数组，每条 <100 字 | Worker ↔ Tester 传技术思想 |
| `userTokens` | 先占位（空数组） | 只给计数 |

## 状态机（丁页原文 → 代码）

- **Worker**：可推进 `exploring` / `coding`；
- `exploring` 未完成时，`coding` **不能**置已完成（对任何人都成立，返回 `exploring_incomplete`）；
- `coding` 完成 → 事件 `tester_wake`（唤醒 Tester）；
- Worker 可回退：`exploring` 回退 → `coding`、`testing` **自动置未开始**（`cascade` ×2）；`coding` 回退 → `testing` 置未开始 + `tester_pause`；
- **Tester**：可推进 `testing`，可回退**任意**阶段；`testing` 完成 → `manager_notify`；
- **门禁**：非本项目成员（`outsider`）改状态一律拒绝——本版按"roles/members 里的会话 id = 成员"简化。

## 旧工具（5 个兼容别名，仍可调用）
共 10 个工具名 = 下列 5 个旧工具 + 后面「新五工具」5 个行动路由工具。

| 工具 | 作用 |
|---|---|
| `task_create` | 建卡（校验九字段；`fuse` 只存不显） |
| `task_update` | 改字段（同样校验长度） |
| `task_status` | 推进 / 回退（`start`/`complete`/`rollback`） |
| `task_board` | 留言（≤100 字） |
| `task_list` | 列出任务（按角色裁剪视图） |

## 新五工具（task_* 的 action 路由层）

| 工具 | 动作 |
|---|---|
| `task_manage` | `list` / `find` / `create` / `update` / `state` / `status` / `stop` / `cancel` |
| `task_worker` | `create` / `move` / `list` / `find` / `state` / `stop` / `cancel` |
| `task_round` | `state` / `next` / `ahead` / `back` |
| `task_board` | `create` / `list` / `find` / `delete` |
| `task_repo` | `attach` / `list` / `checkpoint` / `rewind` / `log` |

**参数口径（2026-12-05 冻结）**：五个工具的**任务定位参数统一为 `name`**，`task` 仅为兼容别名（用了会在返回里提示「task 参数已废弃，请用 name」）；worker 会话用 `session`（`worker` 为旧别名）。`task_worker.create` 形如 `create name <任务名> session <会话id> card <卡>`。只有 `task_board.delete` 用 `id`。

工具名全部满足 `^[a-zA-Z0-9_-]+$`。

## 存储

`%DSH_HOME%\dsh-task-manage\tasks.json`（tmp→rename 原子写；坏文件改名 `.corrupt-<ts>` 留证）。

## 回执与可观测（v0.2，来自真实使用者反馈）

这五条都是同一个问题——**"我写进去了没有？"**：

1. `task_create` 回执带字段完整性摘要：名称、目标字数、步骤条数、检查条数、紧迫度、成员数，
   熔断只回 `fuse_set` / `fuse_dims`（**数值永不出现**）；
2. `task_status` 回迁移前后 `from→to`、时间、操作者、**当前允许的下一步**（成功与失败都给，
   失败时尤其有用——不用反复试错）；
3. `task_list` 每行带目标前 30 字预览、`urgency`、`fuse_set`、`updated_at`，支持
   `status=running|completed|exploring|exploring:running` 过滤；
4. 熔断可观测：任何视图都带 `fuse_set: true/false` + `fuse_dims: ["time","money","token"]` 里
   已设置的维度名，数值依旧隐藏；
5. 以上第 1 条最优先——没有回执，状态机与 fuse 的验证全都失去基准。

## 自测

```
node test/task-manage.test.mjs      → RESULT: 51/51 passed
```

覆盖：字段校验（名称超长/goal 过短/steps 超长）、exploring 未完成不能完成 coding、coding 完成唤醒 Tester、
exploring 回退级联、coding 回退通知暂停、testing 完成通知 Manager、非成员拒绝、
熔断字段任何视图都不出现、Tester 看不到 urgency/steps、留言上限、工具层整链落盘、工具名合规。

## 还没做（下一版）

- 熔断的真正执行（现在只有 `fuseHits()` 判定函数，没人调用它强杀）；
- `userTokens` 与用户原话的真实映射；
- 与 `dsh-agent-bus` 的联动（唤醒/通知目前只作为事件返回，不实际发消息——门禁另派）。

## 任务维持（keepAlive）与暂停

用户口径（2026-12-04）：**管理员建了任务，插件就负责维持 Worker 活跃**，直到任务暂停 / 完成 / 被停。

- **维持条件**：`keepAlive: true`（默认 **false**）+ 任务未暂停 + 三阶段未全完成 + 已指派 `members`；
- **唤醒节奏**：每 20 秒一轮，`maxRetries`（默认 **10**）为上限；固定提示一句话；
- **冻结即清账**：`task_status` 的 `pause` 动作、任务全部完成、`task_stop` 三者都会**立刻**删掉维持台账并停止唤醒；
- **工具**：`task_stop(id, reason?)` 只认 manager —— 中断该任务所有成员当前回合 + 清账；
- **与 ack 的关系**：`report_ack` 留在 agent-bus 作记账接口；维持判定已搬到本插件，agent-bus 不再自行唤醒。

自测：`node test/keepalive.test.mjs` → `RESULT: 21/21 passed`。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-task-manage"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-task-manage` 一次装好 junction 与挂载行。
