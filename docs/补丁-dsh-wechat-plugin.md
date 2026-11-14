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
