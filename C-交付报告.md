# 构建锁C · 交付报告（§11 第 1、2 步）

> plugins `agent/a0path` @ 50bd6bf（merge cee45cb）· scripts `agent/a0path-ds` @ 14686eb（merge 5fee22a 已最新）
> 未真构建、未重启、未改生效位置、未 push、未合并。

## 1. diff --stat / sha

```
[agent/a0path 50bd6bf] 2 files changed, 265 insertions(+), 74 deletions(-)
  _c2_selftest.mjs         | 87 +++++++++
  dsh-picophone/index.js   | 252 +++++---（其中 74 行删除是 CRLF→LF 行尾变化；忽略行尾为 +104/−0）
[agent/a0path-ds 14686eb] 2 files changed, 68 insertions(+)
  tools/build.cmd          | 24 ++
  tools/build_sub.ps1      | 44 ++
```
两棵树 `git status --porcelain` 均为空。

## 2. C-1 脚本侧（阶段状态文件）

- 写：进入 configure 写一次，进入 ninja 写一次；结束/异常清理（build.cmd 在两次退出前 `call :clear_state`；build_sub.ps1 用 `try/finally`）。
- 路径：`%DSH_HOME%\picophone-build\<repo key>.json`；key = SHA256(小写、`/` 分隔的绝对 repo 路径) 前 16 位 hex（与插件 `buildRepoKey` 同一算法）。
- 字段：`{repo, buildDir, phase, sessionId, pid, startedAt, pinned:[]}`；tmp→rename 原子覆盖；Unicode 路径实测通过（路径含「测试仓库」）。
- 验证入口：`PICOPHONE_BUILD_STATE_DRYRUN=configure|1|cleanup`（只到写状态即退出，不跑 cmake/ninja）。

实测（`DSH_HOME=%TEMP%\c1-dsh`，`DSH_SESSION_ID=session-c1-test`）：
```
build.cmd -Repo <…\c1-测试仓库>   → exit 0
FILE=9142b6b834c5a297.json
{"pinned":[],"buildDir":"…\\c1-测试仓库\\build","repo":"…\\c1-测试仓库","sessionId":"session-c1-test","startedAt":1797337403127,"phase":"configure","pid":8332}
（mode=1 后）phase 变为 "ninja"；（mode=cleanup 后）状态文件数 = 0

build_sub.ps1 probe_rp2040 -Repo <同仓库>：
configure → phase "configure"，buildDir "…\\c1-测试仓库\\probe_rp2040\\build"
1 → phase "ninja"；cleanup → 状态文件数 = 0
```
插件读回同一文件（集成实测）：`phase=ninja`、`sessionId=session-c1-int`、`pinned=[]`，文件名同上。

## 3. C-2 插件侧（状态表 + 重叠判定）

- `dsh-picophone/index.js` 新增：`buildStateDir / normalizeBuildPath / buildRepoKey / buildStateFile / pathsOverlap / writeBuildState（tmp→rename）/ removeBuildState / listBuildStates / findBuildConflict`，并挂进 `pico_status`（`== 构建状态（C-2） ==` + `json.builds`）。
- 冲突规则：buildDir 前缀重叠 → 冲突；任一方 configure 且 repo 重叠 → 冲突；源码共享（pinned）不冲突。

`node _agents\a0path-plugins\_c2_selftest.mjs` → **19/19**：
- 嵌套 build 目录冲突、同一 build 目录冲突；
- 源码共享 + buildDir 不同 → 不冲突；同源码双 ninja 不冲突；configure 期间同 repo 冲突；
- build 与 build2 不重叠（按路径段）；状态文件按 repo 键、读/覆盖/删/坏文件跳过。
- A0 回归 `_a0_selftest.mjs` → 18/18；`node --check` 通过；`build_sub.ps1` PowerShell 解析通过。

## 4. 未做 + 拍板

- **未做**：§11 第 3 步 `ninja -n` 待编集合（`pinned` 恒为 `[]`）、第 4 步 ToolGuard、第 5 步指纹/tainted、opBuild/opFlash 语义改动——按卡「这轮不做」。
- 未真构建（按卡）；build.cmd 纯 ASCII（0 个非 ASCII）。
- `pico_build` 仍调用 runtime 副本；本次未同步运行本，所以生效前需走审批/pico_amend。
- **拍板点**：① 确认 `PICOPHONE_BUILD_STATE_DRYRUN` 这个自测开关名/语义；② 受限环境下 build.cmd 的 `pid` 可能是写状态 PowerShell 的 pid（CIM 查父进程被拒时回落），是否接受；③ 是否把 buildDir 归一化基准（repo 绝对路径）固定为这份口径供他人复用。
