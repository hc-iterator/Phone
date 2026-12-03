#requires -Version 5.1
<#
  pack-local.ps1 —— 【构建机】把本机现成的便携件打成载荷（不下载），并写入 manifest.lock.json。
  目前收三样：
    · ninja.exe        ← ~\.pico-sdk\ninja\v1.13.2\ninja.exe（1.1 MB）
    · dsh-prefix.zip   ← %APPDATA%\npm 下的 dsh 全局安装（node_modules\@deepseek-ai\dsh + shim）
    · dsh-profile.zip  ← %USERPROFILE%\.dsh\profiles\web（只含 profile，不含会话与凭据）
  用法: powershell -NoProfile -ExecutionPolicy Bypass -File build\pack-local.ps1 [-SkipProfile] [-SkipDsh]
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [switch]$SkipProfile,
  [switch]$SkipDsh
)
$ErrorActionPreference = 'Stop'
$Payloads = Join-Path $Root 'payloads'
$LockFile = Join-Path $Payloads 'manifest.lock.json'
New-Item -ItemType Directory -Force -Path $Payloads | Out-Null

function Log($m) { Write-Host ('[pack] ' + $m) -ForegroundColor Cyan }
function Hash($f) { (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() }
function Add-Entry($entry) {
  $lock = $null
  if (Test-Path $LockFile) { $lock = Get-Content $LockFile -Raw -Encoding UTF8 | ConvertFrom-Json }
  if (-not $lock) { $lock = [pscustomobject]@{ schema = 1; generatedAt = (Get-Date).ToString('s'); generatedOn = $env:COMPUTERNAME; payloads = @() } }
  $list = @($lock.payloads | Where-Object { $_.id -ne $entry.id })
  $list += [pscustomobject]$entry
  $lock.payloads = $list
  $lock.generatedAt = (Get-Date).ToString('s')
  ($lock | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $LockFile -Encoding UTF8
  Log ('  记入 lock: ' + $entry.id + '  ' + [math]::Round($entry.bytes / 1MB, 2) + ' MB')
}

# ---------- 1) ninja ----------
$ninjaSrc = @(Get-ChildItem (Join-Path $env:USERPROFILE '.pico-sdk\ninja') -Recurse -Filter ninja.exe -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending | Select-Object -First 1)
if ($ninjaSrc.Count -eq 0) { Log '跳过 ninja（本机 .pico-sdk 里没找到）' } else {
  $src = $ninjaSrc[0]
  $ver = Split-Path (Split-Path $src.FullName -Parent) -Leaf
  $dst = Join-Path $Payloads ('ninja-' + $ver + '.exe')
  Copy-Item -LiteralPath $src.FullName -Destination $dst -Force
  Log ('ninja ' + $ver + ' ← ' + $src.FullName)
  Add-Entry ([ordered]@{
      id = 'ninja'; title = ('Ninja ' + $ver); kind = 'file'; version = $ver
      file = ('payloads\ninja-' + $ver + '.exe'); sha256 = (Hash $dst); bytes = (Get-Item $dst).Length
      source = ('local:' + $src.FullName)
      install = [ordered]@{ type = 'copy-file'; target = '%ProgramFiles%\ninja'; pathEntry = '%ProgramFiles%\ninja' }
      verify = [ordered]@{ exe = 'ninja'; args = @('--version') }
    })
}

# ---------- 2) DSH 全局 prefix ----------
if ($SkipDsh) { Log '跳过 dsh（-SkipDsh）' } else {
  $npmHome = Join-Path $env:APPDATA 'npm'
  $dshPkg = Join-Path $npmHome 'node_modules\@deepseek-ai\dsh'
  if (-not (Test-Path $dshPkg)) { Log ('跳过 dsh（找不到 ' + $dshPkg + '）') } else {
    $stage = Join-Path $env:TEMP 'dsh_prefix_stage'
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    $stagePkg = Join-Path $stage 'node_modules\@deepseek-ai\dsh'
    New-Item -ItemType Directory -Force -Path (Split-Path $stagePkg -Parent) | Out-Null
    Log '复制 DSH 包树（可能要 1-2 分钟）…'
    Copy-Item -LiteralPath $dshPkg -Destination $stagePkg -Recurse -Force
    foreach ($shim in @('dsh.cmd', 'dsh.ps1', 'dsh')) {
      $s = Join-Path $npmHome $shim
      if (Test-Path $s) { Copy-Item -LiteralPath $s -Destination (Join-Path $stage $shim) -Force }
    }
    $zip = Join-Path $Payloads 'dsh-prefix.zip'
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    Log '压缩 dsh-prefix.zip …'
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
    Add-Entry ([ordered]@{
        id = 'dsh'; title = 'DeepSeek Harness（全局 CLI，本地打包）'; kind = 'file'; version = 'local'
        file = 'payloads\dsh-prefix.zip'; sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
        source = ('local:' + $dshPkg)
        install = [ordered]@{ type = 'zip-to'; target = '%ProgramFiles%\dsh'; pathEntry = '%ProgramFiles%\dsh' }
        verify = [ordered]@{ exe = 'dsh'; args = @('--version') }
      })
  }
}

# ---------- 3) DSH profile 种子 ----------
if ($SkipProfile) { Log '跳过 profile（-SkipProfile）' } else {
  $prof = Join-Path $env:USERPROFILE '.dsh\profiles\web'
  if (-not (Test-Path $prof)) { Log ('跳过 profile（找不到 ' + $prof + '）') } else {
    $sz = (Get-ChildItem $prof -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum)
    Log ('profile 体积 ' + [math]::Round($sz.Sum / 1MB, 1) + ' MB / ' + $sz.Count + ' 文件')
    $zip = Join-Path $Payloads 'dsh-profile-web.zip'
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    Log '压缩 dsh-profile-web.zip …'
    Compress-Archive -Path (Join-Path $prof '*') -DestinationPath $zip -CompressionLevel Optimal
    Add-Entry ([ordered]@{
        id = 'dsh-profile'; title = 'DSH web profile 种子（含 node_modules）'; kind = 'file'; version = 'seed'
        file = 'payloads\dsh-profile-web.zip'; sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
        source = ('local:' + $prof)
        install = [ordered]@{ type = 'zip-to'; target = '%USERPROFILE%\.dsh\profiles\web' }
        verify = [ordered]@{ exe = 'dsh'; args = @('--version') }
      })
  }
}

Log '完成。payloads 现状：'
Get-ChildItem $Payloads -File | Sort-Object Name | ForEach-Object { '  ' + $_.Name.PadRight(40) + [math]::Round($_.Length / 1MB, 2) + ' MB' }
