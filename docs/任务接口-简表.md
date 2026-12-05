# 任务接口（定稿简表 · 2026-12-04）

> 与用户口述同格式（`quote:ee` / `quote:ef`）。详细规则见 `任务接口-设计稿.md`（v3）。
> 通例：`name` 在该 PM 下辖唯一；`task_id` 内部用、不进参数；括号内为权限或默认值。

## 1. task_manage（仅 PM / Approver）

- **list/find** condition（名称关键词、任务目标关键词、任务分类 `category`）
- **create** name、goal(50–200)、category(≤10)、steps[]、checks[]、urgency(默认「一般」)、fuse{time,money,token}、members[]、roles{}
- **state** name｜stage（只读）· action 仅 `pause` / `resume`
- **stop** name、reason?、scope?（默认本卡；`all` = 全局刹车，仅 PM）
- **cancel** name、reason?
- **rename** name、new_name（旧名 alias 30 天）
- **budget** name、token?、money?、time?、warnAt?(0.8)、onExceed?、reason!（降阈值须留收尾余量：0.5 元 / 1000 万 token / 5 分钟）

## 2. task_worker（仅 PM / Approver）

- **create** task name card + session（**PM 建会话时绑定**，写入 `bound_session`）
- **move** from(task) to(task) card(new)（**特例**：任务有连续性/相关性、旧记忆仍有用时）
- **list/find** condition（task / worker）— 只查
- **state** name（只查）
- **stop** name
- **cancel** name
  （**无认领接口**：不鼓励自领，统一由 PM 绑定）

## 3. task_round（阶段推进/回退——唯一改阶段的入口）

- **state**（return: exploring:state, coding:state, testing:state）
- **next** PIO state(new) message｜填「已完成」**不产生实质效果，只通知签发 PM**
- **ahead** PIO｜**仅 PM**，批准该阶段结束（唯一"完成权"）
- **back** {PIO, message} × 1–3｜**阶段回退**（PIO 往回退）｜**会新开一轮**（`round += 1`），上一轮存档｜谁都能干｜**回退 `exploring` 时才唤醒 PM，其余阶段不通知 PM**

## 4. task_board

- **create** message（return: id, state）
- **delete** id（**only for PM**；Worker 调用回「action 不合法」，审计记真相）
- **list/find** condition（task、keyword?、limit? 默认 10/上限 50）

---

## 通例补充

| 项 | 规则 |
|---|---|
| 阶段状态 | 只能经 `task_round` 改变；`task_manage.state` 不改阶段 |
| 闸门 | **= 项目管理员**：机械规则只 PIO 三条；其余由 PM 批 `ahead` 时判断（判据写 `checks`） |
| 熔断数字 | **只有 PM 能看**；Worker 侧零数字 |
| 余量预警 | 到阈值前（默认 80%）给 Worker 报**真实余量**（最接近上限的那项）；**到点准时杀**，无宽限 |
| 默认阈值 | 单任务成本 ×4（1–2 倍属断崖区） |
| 旧名兼容 | `task_create/update/status/list/board/stop` 保留别名 30 天，到期由 PM 手动删 |
| 待实现 | ① exploring 阶段 Worker 禁写 ② 项目内禁 Agent-Bus |

## 5. task_repo（仓库与轮次管理 · **仅 PM**；Worker 看不到）

- **list** name（列本卡的分支与轮次：r1/r2/r3… 及对应 commit）
- **checkpoint** name、commit!、message!（打检查点：**必须先 git commit，commit 参数必填**；系统不推导 HEAD，避免打出还原不了的点）
- **rewind** name、to(轮次号 或 commit)、include_memory?、message!（从目标点**开新分支** `task/<name>/r<N>` 继续；旧分支保留）
- **log** name、round?（看某轮的提交与变更摘要）