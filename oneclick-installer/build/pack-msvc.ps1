#requires -Version 5.1
<#
  pack-msvc.ps1 —— 把本机已装的 MSVC 工具链 + Windows SDK 打成「免安装、无弹窗」的离线载荷。
  为什么不用 VS 官方引导器：它每次都要求 UI / 联网 / 区域信息确认，自动化下必然弹窗
  （用户明确要求不要再弹）。改成搬本机现成的 MSVC + SDK，装完用 vcvars.cmd 设环境。

  产物：
    payloads\msvc-tools.zip  ← VC\Tools\MSVC\<ver>\{bin,include,lib}
    payloads\winsdk.zip      ← Windows Kits\10\{Include,Lib}
    manifest.lock.json 增加 msvc-tools / winsdk 两条
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string]$VsPath = 'C:\Program Files\Microsoft Visual Studio\2022\Professional',
  [string]$SdkRoot = 'C:\Program Files (x86)\Windows Kits\10',
  [switch]$SkipSdk
)
$ErrorActionPreference = 'Stop'
$Payloads = Join-Path $Root 'payloads'
$LockFile = Join-Path $Payloads 'manifest.lock.json'
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
New-Item -ItemType Directory -Force -Path $Payloads | Out-Null
function Log($m) { Write-Host ('[pack-msvc] ' + $m) -ForegroundColor Cyan }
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

$msvcDir = Get-ChildItem (Join-Path $VsPath 'VC\Tools\MSVC') -Directory -ErrorAction SilentlyContinue |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not $msvcDir) { throw ('找不到 MSVC: ' + $VsPath) }
Log ('MSVC 版本: ' + $msvcDir.Name + '  ← ' + $msvcDir.FullName)

# ---------- MSVC ----------
$zip = Join-Path $Payloads 'msvc-tools.zip'
Remove-Item $zip -Force -ErrorAction SilentlyContinue
Log 'tar 打包 msvc-tools.zip（bin+include+lib，约 880 MB，1-3 分钟）…'
$sw = [Diagnostics.Stopwatch]::StartNew()
& $Tar -a -c -f $zip -C $msvcDir.FullName 'bin' 'include' 'lib'
if ($LASTEXITCODE -ne 0) { throw ('tar 失败 exit=' + $LASTEXITCODE) }
$sw.Stop()
Log ('  完成 ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')
Add-Entry ([ordered]@{
    id = 'msvc-tools'; title = ('MSVC ' + $msvcDir.Name + ' 工具链（免安装）'); kind = 'file'; version = $msvcDir.Name
    file = 'payloads\msvc-tools.zip'; sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
    source = ('local:' + $msvcDir.FullName)
    install = [ordered]@{ type = 'zip-to'; target = '%ProgramFiles%\PicoPhone\msvc\tools' }
    verify = [ordered]@{ exe = 'cl'; args = @() }
  })

# ---------- Windows SDK ----------
if (-not $SkipSdk) {
  if (-not (Test-Path $SdkRoot)) { Log ('跳过 SDK：找不到 ' + $SdkRoot) } else {
    $zip2 = Join-Path $Payloads 'winsdk.zip'
    Remove-Item $zip2 -Force -ErrorAction SilentlyContinue
    Log 'tar 打包 winsdk.zip（Include+Lib，几百 MB，1-3 分钟）…'
    $sw2 = [Diagnostics.Stopwatch]::StartNew()
    & $Tar -a -c -f $zip2 -C $SdkRoot 'Include' 'Lib'
    if ($LASTEXITCODE -ne 0) { throw ('tar 失败 exit=' + $LASTEXITCODE) }
    $sw2.Stop()
    Log ('  完成 ' + [math]::Round((Get-Item $zip2).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw2.Elapsed.TotalSeconds, 1) + 's')
    Add-Entry ([ordered]@{
        id = 'winsdk'; title = 'Windows SDK（免安装，供 MSVC 头文件/库）'; kind = 'file'; version = 'local'
        file = 'payloads\winsdk.zip'; sha256 = (Hash $zip2); bytes = (Get-Item $zip2).Length
        source = ('local:' + $SdkRoot)
        install = [ordered]@{ type = 'zip-to'; target = '%ProgramFiles%\PicoPhone\msvc\sdk' }
        verify = [ordered]@{ exe = 'cl'; args = @() }
      })
  }
}
Log 'DONE'
