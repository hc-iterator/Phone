#requires -Version 5.1
<#
  setup.ps1 —— 【目标机·离线】校验载荷 → 静默安装全部组件 → 刷新 PATH → 自检。
  绝不联网：缺件或 sha256 不符一律拒绝安装（fail closed）。

  用法:
    setup.cmd                      # 双击/提权安装
    setup.cmd -Check               # 只核对载荷与计划，不动系统
    setup.cmd -Force               # 已存在也重装
    setup.cmd -Root D:\bundle      # 指定解包后的根目录
#>
[CmdletBinding()]
param(
  [switch]$Check,
  [switch]$Force,
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [switch]$AllowMissing
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$Payloads = Join-Path $Root 'payloads'
$LockPath = Join-Path $Payloads 'manifest.lock.json'
# 干跑（-Check）时日志写在工作区内，避免动系统盘；正式安装才写 ProgramData
$LogDir = if ($Check) { Join-Path $Root 'out\logs' } else { Join-Path $env:ProgramData 'PicoPhone-Oneclick\logs' }
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir ('setup-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '.log')

function Log($m) {
  $line = '[' + (Get-Date).ToString('HH:mm:ss') + '] ' + $m
  Write-Host $line
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}
function Step($m) { Log ('== ' + $m) }
function Warn($m) { Log ('!! ' + $m) }
function Die($m) { Log ('XX ' + $m); Log '安装中止（详见上面的 XX 行）'; exit 1 }

# ---------- 提权 ----------
if (-not $Check) {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $pr = New-Object Security.Principal.WindowsPrincipal($id)
  if (-not $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Log '需要管理员权限，正在重新以管理员启动…'
    $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-Root', ('"' + $Root + '"'))
    if ($Force) { $argv += '-Force' }
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argv | Out-Null
    exit 0
  }
}

Log ('PicoPhone one-click installer  日志: ' + $LogFile)
Log ('模式: ' + $(if ($Check) { 'Check（只核对，不安装）' } else { '安装' }) + '  根目录: ' + $Root)

# ---------- 读锁文件 ----------
if (-not (Test-Path $LockPath)) { Die ('找不到 ' + $LockPath + '（这份包不完整，或 fetch.ps1 没跑过）') }
$lock = Get-Content $LockPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $lock.payloads -or $lock.payloads.Count -eq 0) { Die 'manifest.lock.json 里没有载荷' }
Log ('锁文件生成于 ' + $lock.generatedAt + '（' + $lock.generatedOn + '），' + $lock.payloads.Count + ' 个载荷')

# ---------- 校验载荷（离线保证）----------
Step '校验载荷（存在 + sha256）'
$totalBytes = 0
$missing = 0
foreach ($p in $lock.payloads) {
  $f = Join-Path $Root $p.file
  if (-not (Test-Path $f)) { if ($Check -and $AllowMissing) { Warn ('缺件（Check 放行）: ' + $p.file); $missing++; continue } else { Die ('缺件: ' + $p.file) } }
  $actual = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $p.sha256) { Die ('sha256 不符: ' + $p.file + ' 期望 ' + $p.sha256 + ' 实际 ' + $actual) }
  $totalBytes += $p.bytes
  Log ('  OK ' + $p.id + '  ' + [math]::Round($p.bytes / 1MB, 1) + ' MB  ' + $actual.Substring(0, 12) + '…')
}
Log ('载荷合计 ' + [math]::Round($totalBytes / 1GB, 2) + ' GB')

# ---------- 检测已装 ----------
function Test-Exe($exe, $argsArr) {
  # 免安装 MSVC：cl 不在 PATH 上，直接验文件（vcvars.cmd 才把它加进 PATH）
  if ($exe -eq 'cl') {
    $clp = Join-Path $env:ProgramFiles 'PicoPhone\msvc\tools\bin\Hostx64\x64\cl.exe'
    return @{ ok = (Test-Path $clp); text = $clp }
  }
  try {
    $cmd = Get-Command $exe -ErrorAction Stop
    $out = & $cmd.Source @argsArr 2>&1 | Select-Object -First 1
    return @{ ok = $true; text = (($out | Out-String).Trim()) }
  } catch { return @{ ok = $false; text = '' } }
}
function Test-Installed($p) {
  if ($p.verify -and ($p.verify.PSObject.Properties.Name -contains 'file')) { return (Test-Path (Expand-Target $p.verify.file)) }
  switch ($p.id) {
    'vs-buildtools' {
      $vw = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
      if (-not (Test-Path $vw)) { return $false }
      $path = & $vw -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
      return [bool]$path
    }
    'cmake' { return (Test-Exe 'cmake' @('--version')).ok }
    'python' { return (Test-Exe 'python' @('--version')).ok }
    'node' { return (Test-Exe 'node' @('-v')).ok }
    'ninja' { return (Test-Path (Join-Path $env:ProgramFiles 'ninja\ninja.exe')) }
    'dsh' { return (Test-Exe 'dsh' @('--version')).ok }
    'dsh-profile' { return (Test-Path (Join-Path $env:USERPROFILE '.dsh\profiles\web\package.json')) }
    default { return $false }
  }
}

function Get-DshHome {
  if ($env:DSH_HOME) { return $env:DSH_HOME }
  return (Join-Path $env:USERPROFILE '.dsh')
}
function Expand-Target($t) {
  $t = $t -replace '%ProgramFiles%', [regex]::Escape($env:ProgramFiles)
  $t = $t -replace '%USERPROFILE%', [regex]::Escape($env:USERPROFILE)
  $t = $t -replace '%DSH_HOME%', [regex]::Escape((Get-DshHome))
  return [Environment]::ExpandEnvironmentVariables($t)
}

function Ensure-MachinePath($dir) {
  $cur = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $parts = $cur -split ';' | Where-Object { $_ -ne '' }
  if ($parts -contains $dir) { Log ('  PATH 已有 ' + $dir); return }
  $new = ($cur.TrimEnd(';') + ';' + $dir)
  [Environment]::SetEnvironmentVariable('Path', $new, 'Machine')
  Log ('  已加入机器 PATH: ' + $dir)
}

function Install-One($p) {
  $f = Join-Path $Root $p.file
  switch ($p.kind) {
    'vs-layout' {
      $inner = Join-Path (Join-Path $Root $p.layoutDir) 'vs_BuildTools.exe'
      if (-not (Test-Path $inner)) { Die ('layout 里缺 vs_BuildTools.exe: ' + $inner) }
      $args = @('--quiet', '--wait', '--norestart', '--nocache',
        '--installPath', ('"' + (Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\2022\BuildTools') + '"'))
      foreach ($a in $p.add) { $args += @('--add', $a) }
      Log '  vs_BuildTools --quiet（3~15 分钟，无进度条）…'
      $proc = Start-Process -FilePath $inner -ArgumentList $args -NoNewWindow -Wait -PassThru
      Log ('  exit=' + $proc.ExitCode)
      if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) { Die ('VS Build Tools 安装失败 exit=' + $proc.ExitCode) }
    }
    'file' {
      $inst = $p.install
      switch ($inst.type) {
        'msi' {
          $a = @('/i', ('"' + $f + '"'), '/qn', '/norestart') + $inst.args
          Log ('  msiexec ' + ($a -join ' '))
          $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList $a -NoNewWindow -Wait -PassThru
          Log ('  exit=' + $proc.ExitCode)
          if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) { Die ($p.id + ' 安装失败 exit=' + $proc.ExitCode) }
        }
        'exe' {
          Log ('  ' + (Split-Path -Leaf $f) + ' ' + ($inst.args -join ' '))
          $proc = Start-Process -FilePath $f -ArgumentList $inst.args -NoNewWindow -Wait -PassThru
          Log ('  exit=' + $proc.ExitCode)
          if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) { Die ($p.id + ' 安装失败 exit=' + $proc.ExitCode) }
        }
        'copy-file' {
          $target = Expand-Target $inst.target
          New-Item -ItemType Directory -Force -Path $target | Out-Null
          $dest = Join-Path $target (Split-Path -Leaf $f)
          Copy-Item -LiteralPath $f -Destination $dest -Force
          Log ('  已复制到 ' + $dest)
          if ($inst.pathEntry) { Ensure-MachinePath (Expand-Target $inst.pathEntry) }
          if ($inst.env) {
            foreach ($k in @($inst.env.PSObject.Properties.Name)) {
              $v = Expand-Target $inst.env.$k
              [Environment]::SetEnvironmentVariable($k, $v, 'Machine')
              Log ('  机器环境变量 ' + $k + '=' + $v)
            }
          }
        }
        'zip-to' {
          $target = Expand-Target $inst.target
          New-Item -ItemType Directory -Force -Path $target | Out-Null
          Log ('  解压到 ' + $target)
          Expand-Archive -LiteralPath $f -DestinationPath $target -Force
          if ($inst.pathEntry) { Ensure-MachinePath (Expand-Target $inst.pathEntry) }
          if ($inst.env) {
            foreach ($k in @($inst.env.PSObject.Properties.Name)) {
              $v = Expand-Target $inst.env.$k
              [Environment]::SetEnvironmentVariable($k, $v, 'Machine')
              Log ('  机器环境变量 ' + $k + '=' + $v)
            }
          }
        }
        default { Die ('未知安装类型: ' + $inst.type) }
      }
    }
    default { Die ('未知载荷类型: ' + $p.kind) }
  }
}

# ---------- 计划 ----------
Step '安装计划'
$plan = @()
foreach ($p in $lock.payloads) {
  $have = Test-Installed $p
  $skip = ($have -and -not $Force)
  $plan += [pscustomobject]@{ id = $p.id; title = $p.title; installed = $have; skip = $skip }
  Log ('  ' + $p.id.PadRight(14) + ' 已装=' + $have + '  ' + $(if ($skip) { '跳过' } else { '将安装' }))
}
if ($Check) {
  Log 'Check 模式结束：载荷齐全、校验通过，计划如上。'
  exit 0
}

# ---------- 执行 ----------
foreach ($p in $lock.payloads) {
  $row = $plan | Where-Object { $_.id -eq $p.id } | Select-Object -First 1
  if ($row.skip) { Step ($p.id + ': 已安装，跳过'); continue }
  Step ($p.id + ': ' + $p.title)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Install-One $p
  $sw.Stop()
  Log ('  用时 ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + ' s')
  # 刷新本进程 PATH，后续组件能立刻看到
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# ---------- 免安装 MSVC：生成 vcvars.cmd ----------
$msvcRoot = Join-Path $env:ProgramFiles 'PicoPhone\msvc'
$toolsDir = Join-Path $msvcRoot 'tools'
$sdkDir = Join-Path $msvcRoot 'sdk'
if ((Test-Path (Join-Path $toolsDir 'bin\Hostx64\x64\cl.exe')) -and (Test-Path (Join-Path $sdkDir 'Include'))) {
  $sdkVer = Get-ChildItem (Join-Path $sdkDir 'Include') -Directory | Sort-Object Name -Descending | Select-Object -First 1
  $vcvars = @"
@echo off
rem 由 PicoPhone one-click installer 生成（免安装 MSVC + Windows SDK）
set "MSVC=%msvcRoot%\tools"
set "SDK=%msvcRoot%\sdk"
set "SDKVER=$($sdkVer.Name)"
set "PATH=%MSVC%\bin\Hostx64\x64;%PATH%"
set "INCLUDE=%MSVC%\include;%SDK%\Include\%SDKVER%\ucrt;%SDK%\Include\%SDKVER%\um;%SDK%\Include\%SDKVER%\shared;%SDK%\Include\%SDKVER%\winrt"
set "LIB=%MSVC%\lib\x64;%SDK%\Lib\%SDKVER%\ucrt\x64;%SDK%\Lib\%SDKVER%\um\x64"
"@
  $vcvars = $vcvars.Replace('%msvcRoot%', $msvcRoot)
  Set-Content -LiteralPath (Join-Path $msvcRoot 'vcvars.cmd') -Value $vcvars -Encoding ASCII
  Log ('已生成 ' + (Join-Path $msvcRoot 'vcvars.cmd') + '（cl = ' + (Join-Path $toolsDir 'bin\Hostx64\x64\cl.exe') + '）')
} else {
  Log '未装免安装 MSVC（msvc-tools / winsdk 不在本次载荷里），跳过 vcvars.cmd'
}

# ---------- 自检 ----------
Step '自检'
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$results = @()
foreach ($p in $lock.payloads) {
  if (-not $p.verify) { continue }
  if ($p.verify.PSObject.Properties.Name -contains 'file') {
    $fp = Expand-Target $p.verify.file
    $okf = Test-Path $fp
    $results += [pscustomobject]@{ id = $p.id; ok = $okf; out = $fp }
    Log ('  ' + $p.id.PadRight(14) + ' ' + $(if ($okf) { 'OK' } else { 'FAIL' }) + '  ' + $fp)
    continue
  }
  $r = Test-Exe $p.verify.exe $p.verify.args
  $results += [pscustomobject]@{ id = $p.id; ok = $r.ok; out = $r.text }
  Log ('  ' + $p.id.PadRight(14) + ' ' + $(if ($r.ok) { 'OK' } else { 'FAIL' }) + '  ' + $r.text)
}
$bad = @($results | Where-Object { -not $_.ok })
if ($bad.Count -gt 0) {
  Warn ('自检失败 ' + $bad.Count + ' 项: ' + (($bad | ForEach-Object { $_.id }) -join ', '))
  Log '提示：刚装完的 PATH 变更需要新开一个终端才对孩子进程生效。'
  exit 2
}
Log '全部组件自检通过。'
Log ('下一步：新开终端执行  dsh web --no-open   （首次运行需配置 API key）')
exit 0
