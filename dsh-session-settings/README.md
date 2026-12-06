# dsh-session-settings

会话设置页的独立插件：**只搬 UI 与设置文件读写**，权限相关的东西一件没搬。

## 从哪来

从 `dsh-plugins/dsh-admin-gate` 拆出：

- 迁移过来：会话设置页（身份 / 子智能体 / 网页搜索 / Agent 循环 / 终端 / 智能体团队）、
  会话菜单里的「设置」入口、设置页的 `settings.section` 入口、
  以及 `%DSH_HOME%\session-settings\<sessionId>.json` 的读写。
- 留在 admin-gate：`pm_grant` / `pm_revoke` / `pm_who`、全部权限判定与审计、
  以及会话设置的**执行**（身份注入、单步工具上限、子代理并发拦截）——
  它继续读同一批文件，所以拆开后行为不变。

## 文件格式

```
%DSH_HOME%/session-settings/
├── <sessionId>.json     # 只存用户显式覆盖的键（没覆盖 = 跟随默认）
└── _defaults.json       # 新会话默认值
```

```jsonc
{
  "identity": "worker",            // manager | worker | other
  "identityPrompt": "",            // ≤4000 字，注入该会话的系统提示
  "maxToolCallsPerStep": 0,        // 0 = 不限制
  "subagentModels": [],            // "provider/model" 数组，最多 32 条
  "maxSubagents": 3                // 1–10
}
```

## HTTP 接口（同源 fetch）

前缀 `/.dsh-session-settings`：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/session-settings?id=<sid>` | 读覆盖/合并值/默认值 |
| POST | `/session-settings.set` | 写覆盖；`clearKeys` 删键 |
| POST | `/session-settings.defaults` | 存为新会话默认 |
| GET | `/session-settings.global` | 全局设置快照（读不到返回 null） |
| GET | `/session-settings.models` | 可用 provider/model 清单 |
| GET | `/archived` | 已归档会话 id（隐藏菜单入口用） |

## UI

UI 对齐官方 `dsh-client-ui-settings-subagent`：行结构用 13px/1.5 标题 + 12px/1.5 三级灰字说明、
行内 padding 12px、分隔线 .5px；模型列表改为官方那种「提供方分组 + 每行一项（勾选框 + 名称 + 灰色 route 副标题）」，
外层 .5px 边框、内边距 10px、分组间 .5px 分隔线。模型数据仍来自 `/session-settings.models` 实时目录，不写死。

## 自测

```powershell
node test\settings.test.mjs
node test\isolation.test.mjs
```

全部用临时目录，不碰真实 `DSH_HOME`，也不写 `dsh-plugins\`。
