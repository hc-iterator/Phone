# agent_space_map.ps1 —— 刷出"工作区有哪些仓库 / _agents 空间各是什么状态"
# 只读；不碰任何仓库的索引或工作树。
# 为什么绕这么一圈：在 DSH 沙箱里 PowerShell 捕获 native 命令输出会失败
# （表现为 AuthorizationManager check failed），所以全部走 Start-Process + 重定向文件。

$root = Split-Path -Parent $PSScriptRoot
$git = 'C:\Program Files\Git\cmd\git.exe'
if (-not (Test-Path $git)) { $git = 'git.exe' }
$tmp = Join-Path $env:TEMP ("agentmap_" + $PID)
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

function GitText([string]$repo, [string[]]$gitArgs) {
    $o = Join-Path $tmp "o.txt"; $e = Join-Path $tmp "e.txt"
    Start-Process -FilePath $git -ArgumentList (@('-C', $repo) + $gitArgs) `
        -RedirectStandardOutput $o -RedirectStandardError $e -Wait -NoNewWindow | Out-Null
    $t = (Get-Content $o -ErrorAction SilentlyContinue) -join ' '
    Remove-Item $o,$e -ErrorAction SilentlyContinue
    return $t.Trim()
}

Write-Host "`n=== 仓库 ===" -ForegroundColor Cyan
$repos = Get-ChildItem $root -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path (Join-Path $_.FullName '.git') }
foreach ($r in $repos) {
    $br = GitText $r.FullName @('rev-parse','--abbrev-ref','HEAD')
    $head = GitText $r.FullName @('log','-1','--format=%h %s')
    $dirty = GitText $r.FullName @('status','--porcelain')
    $n = if ($dirty) { ($dirty -split '  +').Count } else { 0 }
    "{0,-16} {1,-14} {2}" -f $r.Name, $br, $head
    if ($dirty) { "                 (有未提交改动)" -f $null }
}

Write-Host "`n=== _agents 空间 ===" -ForegroundColor Cyan
$agents = Get-ChildItem (Join-Path $root '_agents') -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path (Join-Path $_.FullName '.git') }
$mainHead = GitText (Join-Path $root 'DeepSeekCode') @('rev-parse','HEAD')
foreach ($a in $agents) {
    $br = GitText $a.FullName @('rev-parse','--abbrev-ref','HEAD')
    $head = GitText $a.FullName @('rev-parse','HEAD')
    $dirty = GitText $a.FullName @('status','--porcelain')
    # 是否与 DeepSeekCode 同步：它的 HEAD 提交对象能不能在主仓库里找到
    $inMain = ''
    if ($head) {
        $probe = GitText (Join-Path $root 'DeepSeekCode') @('cat-file','-e',"$head^{commit}")
        $inMain = if ($LASTEXITCODE -eq 0 -or $probe -eq '') { '（提交在主仓库里）' } else { '（主仓库没有这个提交）' }
    }
    $sync = if ($head -eq $mainHead) { '与 DeepSeekCode 同点' } else { '落后/不同' }
    "{0,-10} {1,-16} {2,-10} {3} {4}" -f $a.Name, $br, $head.Substring(0, [Math]::Min(8, $head.Length)), $sync, $(if ($dirty) { '有改动' } else { 'clean' })
}

Write-Host "`n=== 非仓库目录 ===" -ForegroundColor Cyan
Get-ChildItem $root -Directory -ErrorAction SilentlyContinue |
    Where-Object { -not (Test-Path (Join-Path $_.FullName '.git')) -and $_.Name -ne '_agents' } |
    ForEach-Object { "  " + $_.Name }

Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

