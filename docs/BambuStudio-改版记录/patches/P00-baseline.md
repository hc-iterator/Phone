# P00 · 基线与环境（无源码改动）

## 1. 上游基线
- 仓库：`https://github.com/bambulab/BambuStudio`
- 基线 commit / tag：`926a7192574bcb9b3a732e1ec59a46d79cb45466` / **`v02.08.02.61`**
- 对应安装版版本号：**`02.08.02.61`**（`version.inc` 里 `SLIC3R_VERSION "02.08.02.61"` 一致）

## 2. 动机（现象 → 目标）
- 现象：改版需要一个**与用户安装版逐字节对齐**的基线，否则改完的补丁无法在用户机器上复刻。
- 目标：源码就位、版本对齐、后续每个 patch 都能用 `git format-patch` 重放。

## 3. 改动位置
| 文件 | 函数 / 位置 | 说明 |
|---|---|---|
| 无 | — | 本记录**不改任何 `src/` 代码**，只是环境就位 |

## 4. 改动内容
```diff
# 无代码改动
```

## 5. 验证方法
```powershell
git -C "…\_third_party\BambuStudio" describe --tags --always   # 期望 v02.08.02.61
Select-String "…\_third_party\BambuStudio\version.inc" -Pattern 'SLIC3R_VERSION'
```
- 预期结果：`v02.08.02.61`、`set(SLIC3R_VERSION "02.08.02.61")`
- 失败表现：版本号不一致 ⇒ 重新 `git clone --depth 1 --branch v02.08.02.61`

## 6. 上游冲突点（升级时关注）
- 若用户升级到更高版本：先按新 tag 重克隆，再逐个 `patches/*.md` 里的 diff 重放（`git am` 或 `git apply`）。

## 7. 回滚方法
```powershell
Remove-Item "…\_third_party\BambuStudio" -Recurse -Force
git clone --depth 1 --branch v02.08.02.61 https://github.com/bambulab/BambuStudio.git "…\_third_party\BambuStudio"
```

## 8. 环境事实（本次实测）
| 项 | 值 |
|---|---|
| 克隆来源 | `https://ghfast.top/https://github.com/bambulab/BambuStudio.git`（加速器未开，走镜像） |
| 克隆耗时/体积 | 约 110 秒 / **0.47 GB**（`--depth 1` 含 .git） |
| 磁盘剩余 | **73.1 GB**（C 盘） |
| deps 估算 | 官方 Windows deps 包 **约 10–20 GB**（`deps\deps-windows.cmake` 指向预编译包）+ VS2022（约 10–20 GB 视组件）+ CMake |
| 构建入口 | `build_win.bat` / `build.py` |
| 结论 | **用 tag `v02.08.02.61`，不用 master**（tag 与用户安装版完全一致，master 更高且未验证；风险最小） |

## 9. 构建环境问题：github archive 下载失败（2026-11-11 17:33, exit 3）

**现象**：`build_win.bat -s deps -d "…\_third_party\deps_build"` 在 dep 下载步失败，退出码 3：

```
error : downloading 'https://github.com/CGAL/cgal/archive/refs/tags/v5.4.zip' failed
error : downloading 'https://github.com/Open-Cascade-SAS/OCCT/archive/refs/tags/V7_6_0.zip' failed
```

**根因**：`github.com`（archive 重定向到 codeload）在本机超时；`codeload.github.com` 与 `ghfast.top` 实测可用。

**绕法（最小侵入，两步一起做）**：
1. **预下载**到 `_third_party\downloads\`（备查/复用）：
   - `cgal-v5.4.zip`（130.9 MB）
   - `occt-V7_6_0.zip`（63.7 MB）
2. **改 URL 为镜像**（只改 `deps/`，不动 `src/`）：
   | 文件 | 行 | 原 URL → 新 URL |
   |---|---|---|
   | `deps/CGAL/CGAL.cmake` | 7 | `@github.com/CGAL/cgal/archive/refs/tags/v5.4.zip` → `@ghfast.top/https://github.com/…` |
   | `deps/OCCT/OCCT.cmake` | 12 | `@github.com/Open-Cascade-SAS/OCCT/archive/refs/tags/V7_6_0.zip` → `@ghfast.top/https://github.com/…` |

   （`@` 表示前缀 `https://`；`git status` 显示仅这两文件被改。）

**注意**：这是**构建期**改动，不进 `src/`，也不需要进最终补丁链；若上游/别人重建 deps，需要同样两处镜像替换。

**重跑**：仍用计划任务 **BambuDepsBuild**（`cmd /c _third_party\build_deps.cmd`），日志 `_third_party\BambuStudio_deps_build.log`。

### 9.1 第二轮：不止 CGAL/OCCT（一条龙换镜像）

第一轮只换 CGAL/OCCT 后重跑，**又冒出 cereal / freetype 下载失败** —— 因为它们排在 CGAL 之后，之前没轮到。

**最终做法**：把 `deps/` 下**所有** `https://github.com/<owner>/<repo>/archive/…` 统一加镜像前缀：

- 正则：`https://github\.com/(?!ghfast)[^\s"''\)]+/archive/[^\s"''\)]+` → `https://ghfast.top/` + 原串；
- 结果：**42 个文件 / 49 处 URL**（21 个源 `deps/*/*.cmake` + 21 个已生成的 `deps/build/dep_*-stamp/download-*.cmake`）；
- 复核：`(?<!ghfast\.top/)https://github\.com/` 剩余 **0**；
- 幂等：已是 `ghfast.top/...` 的会被 `(?!ghfast)` 跳过，可重复执行。

`git status deps` 显示 21 个源文件被改（生成文件被 git 忽略）。**全程不动 `src/`**。

### 9.2 两个坑（都踩过，记下来）

1. **不能重复加前缀**：第二遍用 `(?<!ghfast\.top/)https://github\.com/` 时，负向断言放在 `github.com` **前面**才有效；放在前面被写成 `https://github\.com/(?!ghfast)` 就**不生效**，结果变成 `ghfast.top/https://ghfast.top/https://github.com/…` ⇒ 403。
   - 判定/修复：`$s.Replace('ghfast.top/https://ghfast.top/','ghfast.top/')` 循环到不含双前缀为止（本次修了 42 个文件）。
2. **`GIT_REPOSITORY` 不能走文件镜像**：`FetchContent`/`ExternalProject` 的 `GIT_REPOSITORY` 是 **git 协议**，ghfast 只代理文件 ⇒ 403。
   - 只改写 `URL`（archive/releases）；`GIT_REPOSITORY` 保持 `https://github.com/...`。
   - 本次误改 4 处（`BoostFetch.cmake` ×2、`PNG.cmake` ×1 等），已还原；还原时注意**别把 `https://` 弄丢**（我丢过一次，变成 `"github.com/...`，构建会在克隆步失败）。

### 9.3 最终方案：改用 codeload（不经第三方镜像）

`github.com/.../archive/...` 只是 302 到 **`codeload.github.com`**；本机 **github.com 不通、codeload 通**。因此把 URL 换成 codeload 等价形式（**哈希不变**，因为字节完全相同；且不受第三方 429 影响）：

| 原形式 | 换成 |
|---|---|
| `https://github.com/<o>/<r>/archive/refs/tags/<t>.zip` | `https://codeload.github.com/<o>/<r>/zip/refs/tags/<t>` |
| `…/archive/refs/heads/<b>.zip` | `https://codeload.github.com/<o>/<r>/zip/refs/heads/<b>` |
| `…/archive/<sha>.zip` | `https://codeload.github.com/<o>/<r>/zip/<sha>` |
| `…/archive/refs/tags/<t>.tar.gz` | `https://codeload.github.com/<o>/<r>/tar.gz/refs/tags/<t>` |
| `…/releases/download/<v>/<f>.tar.gz` | **无法映射**（是 release 资产，字节不同）⇒ 保留 ghfast 镜像或走加速器 |

**两个实测事实**：
1. codeload **不接受** `.zip` 后缀（`/zip/refs/tags/v5.4.zip` ⇒ **404**）；`/zip/refs/tags/v5.4` ⇒ **200 `application/zip`**；
2. 没有扩展名**不影响解压**：CMake 用 `cmake -E tar xf`，按 magic 识别格式。

**重放方法**（升级后）：对 `deps/**/*.cmake` 跑一遍上面的映射替换（正则见本轮脚本），再 `git status deps` 核对。

### 9.4 教训：**不要挂"自动重启"的循环**（自己把构建打断了）

排错时我挂了一个"失败就再跑一次"的循环（每轮 `schtasks /run`）。它在后台一直活着，**每 ~13 分钟把正在跑的 deps 构建重启一次** —— 表现是：
- `BambuStudio_deps_build.log` 每隔一阵就出现新的 `[start]`（旧日志被覆盖，看起来"失败得莫名其妙"）；
- `deps_build` 体积总在 1 GB 左右徘徊（每次刚编一点就被杀）。

**正确做法**：
1. 触发构建**只做一次**；要看进度就**只读地**轮询 `schtasks /query` + 日志大小；
2. 失败要重试时，**先确认没有别的触发器**（`job_list` / `Get-Process powershell`），再手动跑一次；
3. 判定"是否在动"：看**日志字节数是否增长**，而不是只看 `Status: Running`。
