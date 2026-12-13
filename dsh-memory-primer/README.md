# @local/dsh-memory-primer

把「记忆底稿」自动汇总后注入系统提示。**数据全部来自真实库，不读任何手写文件。**

## 数据从哪几处读（全部只读）

| 内容 | 位置 | 读法 |
|---|---|---|
| 事件时间线 | `%DSH_HOME%\projectdb\project.db` 表 `events` | `node:sqlite` readOnly |
| 高危事件 | 同库 `events` where `kind='incident'` | 同上 |
| 高危事实 | 同库 `facts` where `confidence='高'` and 未删除 | 同上 |
| 任务卡 | `%DSH_HOME%\task-memory\tasks\*.json`（pinned 或 status=open） | readFileSync |
| 墓碑索引 | `%DSH_HOME%\task-memory\index.json`（kind=tombstone） | readFileSync |

**不读** `memory-primer.md` 之类的手写文件——底稿是**自动生成**的，不需要人手写。

## 刷新触发条件

1. **定时器**：默认每 5 分钟（`refreshMs` 可配）；
2. **装配时指纹比对**：`text()` 同步返回内存字符串，顺手用 `mtime+size` 指纹比一次数据源；变了就 `setImmediate` 后台刷新，**本次仍用旧值**（保证同步契约）；
3. **启动**：`setImmediate` 先刷一次。

## 契约

来自 `cordis_inspect` 实查：`systemPrompt.context({ name, order, text })`，`text` **必须同步**。所以 `text()` 只读内存缓存，绝不在装配路径上查库。

## 配置

```yaml
- insert:
    - id: dsh-memory-primer
      name: '@local/dsh-memory-primer'
      config:
        maxChars: 4000
        order: 20
        refreshMs: 300000
        events: 12
        incidents: 5
        facts: 8
        cards: 6
        tombstones: 8
```

## 自测

```
node _agents/mem-primer/dsh-memory-primer/test/primer.test.mjs
→ RESULT: 19/19 passed
```

## 真实数据样例（本机 2026-12-13）

counts = `{incidents:5, events:12, facts:8, cards:2, tombstones:4}`，原文 4901 字，按 4000 字截断并标注。注入片段：

```
## 记忆底稿（自动汇总·只读）
### 高危事件（kind=incident）
- [2026-12-04 13:58] DSH 会话日志全空事故：task-manage 的 wakeMember() steer 消息缺 source，写出非法 v4 事件…
### 最近事件时间线
- [2026-12-13 11:32] milestone｜手稿P19-P21归档：…
### 高危事实（confidence=高）
- 项目治理.3080 task_* 冻结令 = 2026-12-05 10:07 解禁…
### 活跃任务卡
- tm-…［L2］…
### 墓碑索引（过程已换出，可用 task_recall 读回）
- tm-… [L1] 100t …
```
