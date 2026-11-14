# Bambu Studio 改版记录 · 规范

> 目的：官方升级时，能在**不重读旧对话**的情况下，把我们的全部改动重放一遍。
> 原则：**每一次代码改动 = 一条 patch 记录 + 一个可重放的 diff + 一个验证方法**。

## 一、目录结构

```
docs/BambuStudio-改版记录/
├── README.md            ← 本文件（规范）
├── INDEX.md             ← 所有 patch 的总表（谁、改哪、状态）
├── TEMPLATE.md          ← 每个 patch 的模板
├── patches/
│   ├── P01-self-intersection.md
│   ├── P02-post-boolean-cleanup.md
│   └── …
└── diffs/
    ├── P01-self-intersection.patch     ← `git format-patch` 产出
    └── …
```

## 二、什么时候写一条 patch 记录

**只要动了 `src/` 下的任何一行**，就必须有对应记录。包括：

- 改参数/常量（例如 `throw_on_self_intersection`）；
- 加函数、加文件；
- 改 CMake；
- 改 UI 文本。

**不算 patch 的**：本仓库里的文档、脚本、我们自己的独立工具（那些在别的目录，有自己的 git）。

## 三、每条记录必须写清（见 TEMPLATE.md）

1. **上游基线**：基于哪个 commit / 哪个 tag（版本号）；
2. **动机**：解决什么问题（一句话 + 现象）；
3. **改动位置**：文件 + 函数 + 行号（行号会漂，函数名必须写）；
4. **改动内容**：diff 摘要（大改动贴到 `diffs/`，记录里留路径）；
5. **验证方法**：怎么证明它有效（命令 / 用例 / 预期输出）；
6. **上游冲突点**：升级时哪些地方大概率冲突，怎么处理；
7. **回滚方法**：怎么撤销这一条。

## 四、命名与提交约定

- patch 编号 `P01`、`P02`…（按落地顺序，不按重要度）；
- git 提交信息统一前缀：`patch(P01): 关闭自交抛异常`，方便 `git log --grep '^patch('` 一次列出全部改动；
- 每个 patch **一个提交**（不混做），这样 `git format-patch` 能直接出干净补丁；
- 远程不用 push；本地 tag：`base-<上游tag>` 标基线，`patched-<日期>` 标我们的状态。

## 五、升级时的复刻流程（写死，避免临场想）

```powershell
# 1) 拉新的上游
git fetch origin --tags
git checkout -b upgrade/<新版本> origin/master

# 2) 打基线 tag
git tag base-<新版本>

# 3) 依次重放我们的 patch（按 INDEX 顺序）
Get-ChildItem diffs\*.patch | Sort-Object Name | ForEach-Object {
    git am --3way $_.FullName    # 冲突就停下来人工处理
}

# 4) 编译 + 跑回归
.\build.ps1
.\tests\run-regression.ps1

# 5) 打我们的状态 tag
git tag patched-<日期>
```

## 六、验收（每个 patch 落地时必须全绿）

| 项 | 要求 |
|---|---|
| 能编译 | `build.ps1` 成功 |
| 记录齐全 | 记录里的 7 项都填了 |
| diff 可重放 | 在新分支上 `git am` 该 patch 无冲突（或冲突已记录） |
| 验证命令可跑 | 记录里给的命令别人照抄能出同样结果 |

## 七、为什么这么较真

- 这次要做的事（修复服务、布尔清理、倒角）**全部动核心**；
- 官方一年好几个版本，**每次升级都要重放**；
- 没有这套记录，半年后连"当初为什么改这一行"都答不上来。
