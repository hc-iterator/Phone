# 云端备份索引（2026-12-06）

**去重**：`main`（全量，184.6MB）与 `dsh-plugins`（全量，0.6MB）两棵独立树；
`deepseek_bunch` 只存**增量 git bundle**（相对 main，9.9MB）。

## 还原

1. `Phone-main.exe` 解压 → 主仓库树（main 分支内容）
2. `Phone-dsh-plugins.exe` 解压 → 插件仓库树（独立仓库，30 个插件）
3. `Phone-deepseek_bunch.exe` 解压得 `.bundle` → 在基线仓库里 `git fetch <bundle> "deepseek_bunch"`

## 说明

- 原 `rain-2026-12-05` / `rain-2026-12-05-plugins` 是 2026-11-28 的旧快照，内容与 main/dsh-plugins 历史重叠，**未单独打包**；
- 其余远端分支已按要求销毁，云端只保留本 `backup` 分支。

生成时间：2026-12-06 17:56
