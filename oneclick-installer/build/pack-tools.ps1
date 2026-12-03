#requires -Version 5.1
<#
  pack-tools.ps1 —— 把**本机现成**的工具打成离线载荷（本地优先，不联网）。
  处理 sources.json 里带 localPath 的组件：
    · localPath 是目录 → tar 成 payloads\<id>.zip（排除 .git/.github）
    · localPath 是文件 → 直接拷成 payloads\<文件名>
  用法: pwsh -File build\pack-tools.ps1 [-Only putty,zadig,pico-sdk,picotool,openocd]
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string[]]$Only = @()
)
$ErrorActionPreference = 'Stop'
$Payloads = Join-Path $Root 'payloads'
$LockFile = Join-Path $Payloads 'manifest.lock.json'
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
New-Item -ItemType Directory -Force -Path $Payloads | Out-Null
function Log($m) { Write-Host ('[pack-tools] ' + $m) -ForegroundColor Cyan }
function Hash($f) { (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() }
function Add-Entry($entry) {
  $doc = $null
  if (Test-Path $LockFile) { $doc = Get-Content $LockFile -Raw -Encoding UTF8 | ConvertFrom-Json }
  if (-not $doc) { $doc = [pscustomobject]@{ schema = 1; generatedAt = (Get-Date).ToString('s'); generatedOn = $env:COMPUTERNAME; payloads = @() } }
  $list = @($doc.payloads | Where-Object { $_.id -ne $entry.id })
  $list += [pscustomobject]$entry
  $doc.payloads = $list
  $doc.generatedAt = (Get-Date).ToString('s')
  ($doc | ConvertTo-Json -Depth 10) | Set-Content -LiteralPath $LockFile -Encoding UTF8
  Log ('  记入 lock: ' + $entry.id + '  ' + [math]::Round($entry.bytes / 1MB, 2) + ' MB')
}

$src = Get-Content (Join-Path $Root 'sources.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$targets = @($src.components | Where-Object { $_.localPath -and ($Only.Count -eq 0 -or ($Only -contains $_.id)) })
if ($targets.Count -eq 0) { Log '没有带 localPath 的组件（或 -Only 没匹配）'; exit 0 }

foreach ($comp in $targets) {
  $srcPath = [Environment]::ExpandEnvironmentVariables($comp.localPath)
  if (-not (Test-Path $srcPath)) { Log ('跳过 ' + $comp.id + '：找不到 ' + $srcPath); continue }
  $item = Get-Item $srcPath
  if ($item.PSIsContainer) {
    $zip = Join-Path $Payloads ($comp.id + '.zip')
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    $sz = (Get-ChildItem $srcPath -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum)
    Log ('tar ' + $comp.id + '.zip ← ' + $srcPath + '（' + [math]::Round($sz.Sum / 1MB, 1) + ' MB / ' + $sz.Count + ' 文件，排除 .git）…')
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & $Tar -a -c -f $zip --exclude=.git --exclude=.github -C $srcPath '.'
    if ($LASTEXITCODE -ne 0) { throw ('tar 失败 exit=' + $LASTEXITCODE) }
    $sw.Stop()
    Log ('  完成 ' + [math]::Round((Get-Item $zip).Length / 1MB, 2) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')
    Add-Entry ([ordered]@{
        id = $comp.id; title = $comp.title; kind = 'file'; version = $comp.version
        file = ('payloads\' + $comp.id + '.zip'); sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
        source = ('local:' + $srcPath)
        install = $comp.install; verify = $comp.verify
      })
  } else {
    $dst = Join-Path $Payloads $item.Name
    Copy-Item -LiteralPath $item.FullName -Destination $dst -Force
    Log ('copy ' + $item.Name + ' ← ' + $srcPath)
    Add-Entry ([ordered]@{
        id = $comp.id; title = $comp.title; kind = 'file'; version = $comp.version
        file = ('payloads\' + $item.Name); sha256 = (Hash $dst); bytes = (Get-Item $dst).Length
        source = ('local:' + $srcPath)
        install = $comp.install; verify = $comp.verify
      })
  }
}
Log 'DONE'
