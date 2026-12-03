#requires -Version 5.1
<#
  pack-dsh.ps1 —— 用 tar.exe 打包 DSH 的离线载荷（比 Compress-Archive 快一个数量级）。
  产出两个载荷 + 写入 manifest.lock.json：
    payloads\dsh-prefix.zip   全局 CLI（node_modules\@deepseek-ai\dsh + dsh.cmd/ps1）
    payloads\dsh-profile.zip  DSH_HOME\profiles\web（含 node_modules 的离线 profile 种子）
  用法: pwsh -File build\pack-dsh.ps1 [-Home <DSH_HOME>] [-SkipProfile]
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string]$DshHome = 'C:\固态盘秘钥\.dsh',
  [switch]$SkipProfile
)
$ErrorActionPreference = 'Stop'
$Payloads = Join-Path $Root 'payloads'
$LockFile = Join-Path $Payloads 'manifest.lock.json'
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
New-Item -ItemType Directory -Force -Path $Payloads | Out-Null
function Log($m) { Write-Host ('[pack-dsh] ' + $m) -ForegroundColor Cyan }
function Hash($f) { (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() }
function Add-Entry($entry) {
  $doc = $null
  if (Test-Path $LockFile) { $doc = Get-Content $LockFile -Raw -Encoding UTF8 | ConvertFrom-Json }
  if (-not $doc) { $doc = [pscustomobject]@{ schema = 1; generatedAt = (Get-Date).ToString('s'); generatedOn = $env:COMPUTERNAME; payloads = @() } }
  $list = @($doc.payloads | Where-Object { $_.id -ne $entry.id })
  $list += [pscustomobject]$entry
  $doc.payloads = $list
  $doc.generatedAt = (Get-Date).ToString('s')
  ($doc | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $LockFile -Encoding UTF8
  Log ('  记入 lock: ' + $entry.id + '  ' + [math]::Round($entry.bytes / 1MB, 1) + ' MB')
}

# ---------- DSH 全局 prefix ----------
$npmHome = Join-Path $env:APPDATA 'npm'
$dshPkg = Join-Path $npmHome 'node_modules\@deepseek-ai\dsh'
if (-not (Test-Path $dshPkg)) { Log ('跳过 dsh：找不到 ' + $dshPkg) } else {
  $zip = Join-Path $Payloads 'dsh-prefix.zip'
  Remove-Item $zip -Force -ErrorAction SilentlyContinue
  Log 'tar 打包 dsh-prefix.zip（694 MB / 63k 文件，tar 约 1-2 分钟）…'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $items = @('node_modules/@deepseek-ai/dsh')
  foreach ($shim in @('dsh.cmd', 'dsh.ps1', 'dsh')) { if (Test-Path (Join-Path $npmHome $shim)) { $items += $shim } }
  & $Tar -a -c -f $zip -C $npmHome @items
  if ($LASTEXITCODE -ne 0) { throw ('tar 失败 exit=' + $LASTEXITCODE) }
  $sw.Stop()
  Log ('  完成 ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')
  Add-Entry ([ordered]@{
      id = 'dsh'; title = 'DeepSeek Harness（全局 CLI，本地打包）'; kind = 'file'; version = 'local'
      file = 'payloads\dsh-prefix.zip'; sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
      source = ('local:' + $dshPkg)
      install = [ordered]@{ type = 'zip-to'; target = '%ProgramFiles%\dsh'; pathEntry = '%ProgramFiles%\dsh' }
      verify = [ordered]@{ exe = 'dsh'; args = @('--version') }
    })
}

# ---------- DSH_HOME 的 web profile 种子 ----------
if (-not $SkipProfile) {
  $prof = Join-Path $DshHome 'profiles\web'
  if (-not (Test-Path $prof)) { Log ('跳过 profile：找不到 ' + $prof) } else {
    $sz = (Get-ChildItem $prof -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum)
    Log ('profile ' + $prof + ' → ' + [math]::Round($sz.Sum / 1MB, 1) + ' MB / ' + $sz.Count + ' 文件')
    $zip = Join-Path $Payloads 'dsh-profile.zip'
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    Log 'tar 打包 dsh-profile.zip …'
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $Tar -a -c -f $zip -C (Join-Path $DshHome 'profiles') 'web'
    if ($LASTEXITCODE -ne 0) { throw ('tar 失败 exit=' + $LASTEXITCODE) }
    $sw.Stop()
    Log ('  完成 ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')
    Add-Entry ([ordered]@{
        id = 'dsh-profile'; title = 'DSH web profile 种子（含 node_modules，离线可用）'; kind = 'file'; version = 'seed'
        file = 'payloads\dsh-profile.zip'; sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
        source = ('local:' + $prof)
        install = [ordered]@{ type = 'zip-to'; target = ('%DSH_HOME%\profiles') }
        verify = [ordered]@{ exe = 'dsh'; args = @('--version') }
      })
  }
}
Log 'DONE'
