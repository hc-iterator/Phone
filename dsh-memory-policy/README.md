# dsh-memory-policy（记忆管理 V1.2：按身份定策略）

中心思想来自用户手稿：**由身份确定方案**。本插件不自己存身份，只读
`dsh-admin-gate` 提供的 `sessionSettings.get(agentId, 'identity')`。

## 策略表

| 身份 | 策略 | 到阈值时的动作 |
|---|---|---|
| `manager` | 压缩 | 项目 + 墓碑 + 序，墓碑带一行索引 |
| `approver` | 压缩 | 同上 |
| `worker` | 摘要 | 触发一次摘要：保留自选段落，其余压成一小段；**没有好经验的直接丢弃** |
| `tester` | 摘要 | 同上 |
| 其它 / 缺失 / 越权 | 压缩 | 回落默认，不崩 |

## 会话级豁免

- 整段会话**只有**投票（轮询插件 / 权限插件拉起的）→ 下一轮直接替换成 `xxx投票`；
- 混合会话里的投票块同样折叠成 `xxx投票`；
- 带 `agent_bus`（`source: 'agent-bus'` / `agent-message`）或 `userinput` 的块**不进墓碑**，原样保留。

## 墓碑收纳与查询

- 墓碑超过 `tombstoneLimit`（默认 20）→ **收纳一次**，老条目折成一条
  「更早的 N 条墓碑已收纳：请调用 memory_query 分页查询，正文用 memory_recall 按 id 取」，新条目保留；
- `memory_query(page, size)` **默认分页 10 条（最多 50）**，只返回索引 + 一行摘要；
- `memory_recall(id)` 按 id 取正文，不会一次把全部墓碑倒出来。

## 工具

| 工具 | 作用 |
|---|---|
| `memory_status` | 显示本会话身份 → 策略，以及墓碑条数/上限 |
| `memory_query(page?, size?)` | 分页查墓碑索引 |
| `memory_recall(id)` | 取一条墓碑正文 |

## 存储

```
%DSH_HOME%\memory-policy\
├── tombstones.jsonl   墓碑索引（一行一条，JSON）
└── bodies\<id>.txt    墓碑正文（按需 recall）
```

## 配置

```yaml
pageSize: 10        # 查询默认每页条数
tombstoneLimit: 20  # 墓碑上限，超了收纳一次
summaryKeep: 3      # worker 摘要时保留的自选段落数
```

## 自测

```powershell
node test\memory-policy.test.mjs    # 24/24
```
