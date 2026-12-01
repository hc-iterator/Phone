#Requires -Version 5.1
<#
  install.ps1 -- 一键安装「三件套」插件：admin-gate / approval-router / restart
                （也可以装 dsh-plugins\ 下任何插件，用 -Plugins 指定短名）

  它做四件事，顺序固定：
    1) 在 <ProfileDir>\node_modules\@local\<包名> 建目录 junction 指向本目录下的插件源码；
       已存在且指向正确就跳过（幂等，重复跑不会重复建）。
    2) 检查 <ProfileDir>\cordis.patch.yml 里有没有对应的挂载行；
       没有就【只打印】要加的 YAML 片段 —— 绝不自动改用户的 patch。
    3) 跑插件自测（根目录下的 selftest*.mjs / smoke-test.mjs / *.test.mjs），用 node 执行。
    4) 打一张结果表。

  用法：
    .\install.ps1                                     # 装默认三件套到当前 profile
    .\install.ps1 -DryRun                             # 只打印将要做什么，不动磁盘
    .\install.ps1 -Plugins admin-gate,restart         # 只装这两件
    .\install.ps1 -ProfileDir D:\tmp\fakeprofile      # 装到别的 profile（自测/演示用）
    .\install.ps1 -SkipTests                          # 跳过自测

  注意：
    * 装完要 **重启 DSH** 才生效（插件模块是进程级缓存，改一行也得重启）。
    * 本脚本不碰 3080、不重启任何进程、不改 profile 的 package.json。
    * junction 要在同一台机器的 NTFS 上；跨盘符也能建（junction 支持绝对路径）。
#>
[CmdletBinding()]
param(
    # 插件短名（对应本目录下的 dsh-<短名> 文件夹）；逗号分隔
    [string[]]$Plugins = @('admin-gate', 'approval-router', 'restart'),

    # 目标 profile 目录。默认取 $env:DSH_PROFILE_DIR
    [string]$ProfileDir = '',

    # 插件源码根目录。默认就是本脚本所在目录（dsh-plugins\）
    [string]$RepoRoot = '',

    # 只打印，不执行
    [switch]$DryRun,

    # 跳过自测
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'

# ── 解析路径 ────────────────────────────────────────────────────────────────
if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
}
if (-not (Test-Path $RepoRoot)) { throw "插件源码目录不存在: $RepoRoot" }

if ([string]::IsNullOrWhiteSpace($ProfileDir)) {
    if ([string]::IsNullOrWhiteSpace($env:DSH_PROFILE_DIR)) {
        throw "没给 -ProfileDir，环境变量 DSH_PROFILE_DIR 也是空的。请显式指定，例如：`n  .\install.ps1 -ProfileDir C:\path\to\.dsh\profiles\web"
    }
    $ProfileDir = $env:DSH_PROFILE_DIR
}
$ProfileDir = (Resolve-Path $ProfileDir -ErrorAction Stop).Path
$patchPath = Join-Path $ProfileDir 'cordis.patch.yml'
$nmDir = Join-Path $ProfileDir 'node_modules'

Write-Host ''
Write-Host "插件源码: $RepoRoot" -ForegroundColor DarkGray
Write-Host "目标profile: $ProfileDir" -ForegroundColor DarkGray
if ($DryRun) { Write-Host '模式: DRY-RUN（只打印，不建链接、不跑自测）' -ForegroundColor Yellow }
Write-Host ''

$logDir = Join-Path ([System.IO.Path]::GetTempPath()) 'dsh-plugin-install'
if (-not $DryRun -and -not $SkipTests) { New-Item -ItemType Directory -Force $logDir | Out-Null }

# node 的位置：先问 PATH，再兜底常见安装路径（受限环境里 PATH 可能被裁）
$nodeExe = ''
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { $nodeExe = $cmd.Source }
if ([string]::IsNullOrWhiteSpace($nodeExe) -and $env:ProgramFiles) {
    $cand = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path $cand) { $nodeExe = $cand }
}
if ([string]::IsNullOrWhiteSpace($nodeExe)) { $nodeExe = 'node' }

# ── 小工具 ──────────────────────────────────────────────────────────────────
function Resolve-PluginDir {
    param([string]$Short)
    foreach ($cand in @("dsh-$Short", $Short)) {
        $p = Join-Path $RepoRoot $cand
        if (Test-Path (Join-Path $p 'package.json')) { return $p }
    }
    return $null
}

function Get-JunctionTarget {
    param([string]$Path)
    $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
    if (-not $item) { return $null }
    $t = $item.Target
    if ($t -is [array]) { $t = $t[0] }
    if ([string]::IsNullOrWhiteSpace($t)) { return '' }   # 存在但不是链接
    $t = [string]$t
    # 不同 PowerShell 版本显示不一致：有的带 "Global\" 或 "\\?\" 前缀，统一剥掉再比
    $t = $t -replace '^Global\\', '' -replace '^\\\\\?\\', ''
    try { return ([System.IO.Path]::GetFullPath($t)).TrimEnd('\') } catch { return $t.TrimEnd('\') }
}

# ── 主循环 ──────────────────────────────────────────────────────────────────
$results = @()
Push-Location
try {
    foreach ($short in $Plugins) {
        $short = $short.Trim()
        if ([string]::IsNullOrWhiteSpace($short)) { continue }

        $row = [ordered]@{
            Plugin = $short; Version = ''; Link = ''; Patch = ''; Test = ''; Note = ''
        }

        $dir = Resolve-PluginDir $short
        if (-not $dir) {
            $row.Link = '跳过'; $row.Patch = '-'; $row.Test = '-'
            $row.Note = "找不到插件目录（找过 dsh-$short\ 和 $short\）"
            $results += [pscustomobject]$row
            continue
        }

        $pkg = Get-Content (Join-Path $dir 'package.json') -Raw | ConvertFrom-Json
        $pkgName = $pkg.name                       # 例如 @local/dsh-admin-gate
        $row.Version = [string]$pkg.version
        $scope = '@local'
        if ($pkgName.StartsWith('@')) { $scope = $pkgName.Split('/')[0] }
        $leaf = $pkgName.Split('/')[-1]
        $linkPath = Join-Path (Join-Path $nmDir $scope) $leaf
        $targetDir = (Resolve-Path $dir).Path.TrimEnd('\')

        # 1) junction
        $current = Get-JunctionTarget $linkPath
        if ($null -eq $current) {
            if ($DryRun) { $row.Link = '将新建' }
            else {
                New-Item -ItemType Directory -Force (Split-Path $linkPath -Parent) | Out-Null
                New-Item -ItemType Junction -Path $linkPath -Target $targetDir | Out-Null
                $row.Link = '已建'
            }
        }
        elseif ($current -eq '') {
            $row.Link = '冲突'
            $row.Note = "$linkPath 存在但不是链接（不覆盖）"
        }
        elseif ($current -eq $targetDir) {
            $row.Link = '已存在'
        }
        else {
            $row.Link = '冲突'
            $row.Note = "$linkPath 指向 $current（不覆盖）"
        }

        # 2) patch 是否已有挂载行
        $patchText = ''
        if (Test-Path $patchPath) { $patchText = Get-Content $patchPath -Raw -ErrorAction SilentlyContinue }
        if (-not $patchText) {
            $row.Patch = '无patch'
            $row.Note = "$patchPath 不存在，见下方片段自己新建"
        }
        elseif ($patchText.Contains($pkgName)) {
            $row.Patch = '已有'
        }
        else {
            $row.Patch = '缺行'
        }

        # 3) 自测：插件根目录 + 一级 test/ 子目录里，名字带 selftest / smoke-test / .test. 的 .mjs
        $testFiles = @()
        if (-not $SkipTests) {
            $searchDirs = @($dir)
            $searchDirs += @(Get-ChildItem $dir -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match '(?i)^tests?$' } | ForEach-Object { $_.FullName })
            foreach ($sd in $searchDirs) {
                $rel = if ($sd -eq $dir) { '' } else { (Split-Path $sd -Leaf) + '\' }
                $testFiles += @(Get-ChildItem $sd -File -ErrorAction SilentlyContinue |
                    Where-Object { $_.Name -match '(?i)\.mjs$' -and $_.Name -match '(?i)(selftest|smoke-test|\.test\.)' } |
                    Sort-Object Name |
                    ForEach-Object { [pscustomobject]@{ Rel = ($rel + $_.Name); Name = $_.Name } })
            }
        }
        if ($SkipTests) {
            $row.Test = '跳过'
        }
        elseif ($testFiles.Count -eq 0) {
            $row.Test = '无自测'
        }
        elseif ($DryRun) {
            $row.Test = "将跑 $($testFiles.Count) 个"
        }
        else {
            $fails = @()
            foreach ($tf in $testFiles) {
                # ★ 这段【不能】抽成函数：实测本机受限环境里，函数内启动 cmd 会被命名管道策略
                #   拒绝（"pipe LOCAL\dotnet_... denied"），放在脚本顶层就正常。
                $safe = ($tf.Rel -replace '[\\/]', '-') -replace '\.mjs$', ''
                $out = Join-Path $logDir ("{0}-{1}.out.txt" -f (Split-Path $dir -Leaf), $safe)
                $codeFile = Join-Path $logDir ("{0}-{1}.code.txt" -f (Split-Path $dir -Leaf), $safe)
                if (Test-Path $codeFile) { Remove-Item $codeFile -Force -ErrorAction SilentlyContinue }

                $oldEap = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'   # EAP=Stop 时 PS 会为原生程序建管道抓 stderr，会被拒
                Push-Location $dir
                try {
                    # 退出码由 cmd 自己写文件（/v:on + !errorlevel!）：本机取子进程退出码的
                    # Start-Process / .NET 两条路都拿不到值或要建管道，只有 cmd 文件重定向能过。
                    cmd /v:on /c ("`"$nodeExe`" `"$($tf.Rel)`" > `"$out`" 2>&1 & echo !errorlevel! > `"$codeFile`"")
                }
                finally {
                    Pop-Location
                    $ErrorActionPreference = $oldEap
                }

                $exit = -1
                if (Test-Path $codeFile) {
                    $raw = Get-Content $codeFile -Raw -ErrorAction SilentlyContinue
                    if ($null -ne $raw -and $raw.Trim() -match '^-?\d+$') { $exit = [int]$raw.Trim() }
                }
                if ($exit -ne 0) { $fails += "$($tf.Rel)(exit=$exit)" }
            }
            if ($fails.Count -eq 0) { $row.Test = "$($testFiles.Count)/$($testFiles.Count) 通过" }
            else { $row.Test = "失败: $($fails -join ', ')" }
        }

        $results += [pscustomobject]$row

        # 缺 patch 行时把该插件自带的 cordis.patch.yml 原样打印出来
        if ($row.Patch -eq '缺行' -or $row.Patch -eq '无patch') {
            $own = Join-Path $dir 'cordis.patch.yml'
            Write-Host ''
            Write-Host "── 需要加到 $patchPath 的片段（$pkgName）─────────────" -ForegroundColor Yellow
            if (Test-Path $own) {
                Get-Content $own | ForEach-Object { Write-Host "  $_" }
            } else {
                Write-Host "  - insert:"
                Write-Host "      - id: $leaf"
                Write-Host "        name: '$pkgName'"
            }
            Write-Host '── 以上片段本脚本不会自动写入 ─────────────────────────' -ForegroundColor Yellow
            Write-Host ''
        }
    }
}
finally {
    Pop-Location
}

# ── 结果表 ──────────────────────────────────────────────────────────────────
Write-Host ''
Write-Host '================ 安装结果 ================' -ForegroundColor Cyan
$results | Format-Table -AutoSize -Property Plugin, Version, Link, Patch, Test, Note

$bad = @($results | Where-Object { $_.Link -eq '冲突' -or $_.Test -like '失败*' -or $_.Patch -eq '跳过' })
$needPatch = @($results | Where-Object { $_.Patch -in @('缺行', '无patch') })

Write-Host ''
if ($DryRun) {
    Write-Host 'DRY-RUN 结束：没有改动任何文件。' -ForegroundColor Yellow
} else {
    Write-Host '安装动作完成。' -ForegroundColor Green
}
if ($needPatch.Count -gt 0) {
    Write-Host ("还有 {0} 个插件缺 profile patch 挂载行，按上面打印的片段手动加。" -f $needPatch.Count) -ForegroundColor Yellow
}
Write-Host '⚠ 生效前提：重启 DSH（插件模块是进程级缓存，热改无效）。' -ForegroundColor Yellow

if ($bad.Count -gt 0) { exit 1 } else { exit 0 }

