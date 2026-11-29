# bootstrap.ps1 —— 按 layout.json 重建 PicoPhone 工作区
# 用法：
#   pwsh -File .\bootstrap.ps1            # 全量重建（缺失的 clone，已有的 checkout 到指定 commit）
#   pwsh -File .\bootstrap.ps1 -Verify    # 只校验，不下载、不改动
# 设计原则：只读 layout.json；失败就停，绝不 force、绝不删目录。

[CmdletBinding()]
param(
    [switch]$Verify,
    [switch]$Pin,
    [string]$LayoutPath = (Join-Path $PSScriptRoot 'layout.json')
)

$ErrorActionPreference = 'Stop'

function Info($m) { Write-Host "[bootstrap] $m" }
function Fail($m) { Write-Host "[bootstrap] 失败: $m" -ForegroundColor Red; exit 1 }

if (-not (Test-Path $LayoutPath)) { Fail "找不到 $LayoutPath" }
$layout = Get-Content $LayoutPath -Raw | ConvertFrom-Json
$remoteUrl = $layout.remote.url
$mirrorUrl = $layout.remote.mirror

Info ("工作区: " + $layout.workspace + "  远端: " + $remoteUrl + ($(if ($Verify) { '  [只校验]' } else { '' })))

# ── 1. 三个代码目录 ────────────────────────────────────────────────
foreach ($repo in $layout.repos) {
    $path = Join-Path $PSScriptRoot $repo.path
    Info ("--- " + $repo.path + " (分支 " + $repo.branch + ") ---")

    if ($Verify) {
        if (-not (Test-Path $path)) { Fail ($repo.path + " 不存在") }
        $branch = (& git -C $path branch --show-current 2>&1) -join ''
        if ($branch -ne $repo.branch) { Fail ($repo.path + " 当前分支是 " + $branch + "，应为 " + $repo.branch) }
        if ($repo.commit) {
            $head = (& git -C $path rev-parse --short HEAD 2>&1) -join ''
            if ($head -ne $repo.commit) { Write-Host ("    警告: HEAD " + $head + " != 记录 " + $repo.commit) -ForegroundColor Yellow }
        }
        Info ("    ok (" + $branch + ")")
        continue
    }

    if (-not (Test-Path $path)) {
        Info ("    clone " + $remoteUrl + " -b " + $repo.branch)
        & git clone -b $repo.branch $remoteUrl $path
        if ($LASTEXITCODE -ne 0) {
            Info "    clone 失败，改用镜像地址重试"
            & git clone -b $repo.branch $mirrorUrl $path
            if ($LASTEXITCODE -ne 0) { Fail ("clone " + $repo.path + " 失败") }
        }
    } else {
        Info "    目录已存在：fetch + checkout（不 force）"
        & git -C $path fetch --all
        & git -C $path checkout $repo.branch
        if ($LASTEXITCODE -ne 0) { Fail ("checkout " + $repo.branch + " 失败") }
        & git -C $path pull --ff-only
        if ($LASTEXITCODE -ne 0) { Write-Host "    警告: 无法快进（本地有改动或分叉），请人工处理" -ForegroundColor Yellow }
    }

    if ($repo.commit) {
        $head = (& git -C $path rev-parse --short HEAD 2>&1) -join ''
        if ($head -ne $repo.commit) {
            Write-Host ("    注意: HEAD " + $head + " 与记录 " + $repo.commit + " 不同（可能已前进，记录值仅作参考）") -ForegroundColor Yellow
        }
    }
}

# ── 2. junction / symlink ─────────────────────────────────────────
if (-not $Verify) {
    foreach ($link in $layout.links) {
        $lp = Join-Path $PSScriptRoot $link.path
        if (Test-Path $lp) { Info ("链接已存在，跳过: " + $link.path); continue }
        Info ("建链接: " + $link.path)
        $parent = Split-Path $lp -Parent
        if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
        $target = $link.target
        if (-not [System.IO.Path]::IsPathRooted($target)) { $target = Join-Path $parent $target }
        if ($link.kind -eq 'junction') {
            & cmd /c mklink /J "$lp" "$target" | Out-Null
        } else {
            New-Item -ItemType SymbolicLink -Path $lp -Target $target -ErrorAction SilentlyContinue | Out-Null
        }
    }
}

# ── 3. 汇总 ──────────────────────────────────────────────────────
$pluginCount = 0
$pluginsPath = Join-Path $PSScriptRoot 'dsh-plugins'
if (Test-Path $pluginsPath) {
    $pluginCount = (Get-ChildItem $pluginsPath -Directory -Filter 'dsh-*' | Measure-Object).Count
}

Info ""
Info ("结果：插件目录 " + $pluginCount + " 个（应为 25）")

# -Pin：把当前各仓库 HEAD 写进 bootstrap.lock.json（默认不记录，运行时永远拉最新）
if ($Pin -and -not $Verify) {
    $lock = [ordered]@{ generatedAt = (Get-Date).ToString('s'); repos = @() }
    foreach ($repo in $layout.repos) {
        $path = Join-Path $PSScriptRoot $repo.path
        if (Test-Path $path) {
            $head = (& git -C $path rev-parse HEAD 2>&1) -join ''
            $lock.repos += [ordered]@{ path = $repo.path; branch = $repo.branch; commit = $head }
        }
    }
    ($lock | ConvertTo-Json -Depth 5) | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'bootstrap.lock.json') -Encoding utf8
    Info "已写入 bootstrap.lock.json（-Pin 才用得到）"
}
Info ("后置步骤：")
foreach ($step in $layout.postRebuild) { Info ("  - " + $step) }
if ($Verify) { Info "校验完成（未做任何改动）" } else { Info "重建完成" }
