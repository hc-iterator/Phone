#requires -Version 5.1
<#
  fetch.ps1 —— 【构建机·需要联网】把所有载荷抓进 payloads/，并生成 manifest.lock.json。
  安装机不需要它；安装机只认 payloads/ + manifest.lock.json。

  用法:
    powershell -NoProfile -ExecutionPolicy Bypass -File build\fetch.ps1
    powershell ... -File build\fetch.ps1 -Only cmake,python     # 只抓部分（调试用）
    powershell ... -File build\fetch.ps1 -Force                 # 已存在也重下
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string[]]$Only = @(),
  [switch]$Force,
  [switch]$SkipVs          # 调试时跳过 3.4GB 的 VS layout
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$Payloads = Join-Path $Root 'payloads'
$LockPath = Join-Path $Payloads 'manifest.lock.json'
New-Item -ItemType Directory -Force -Path $Payloads | Out-Null

function Say($m) { Write-Host ("[fetch] " + $m) -ForegroundColor Cyan }
function Die($m) { Write-Error ("[fetch] " + $m); exit 1 }

function Expand-Template($tpl, $ver) { $tpl -replace '\{version\}', $ver }
function Resolve-Url($c) {
  $ver = $c.version
  if ($c.kind -eq 'node-msi') {
    Say '解析 Node.js LTS 版本…'
    $index = Invoke-RestMethod -Uri $c.indexUrl -UseBasicParsing -TimeoutSec 60
    $lts = $index | Where-Object { $_.lts -ne $false } | Select-Object -First 1
    if (-not $lts) { Die 'Node 索引里找不到 LTS' }
    $ver = $lts.version.TrimStart('v')
    return @{ version = $ver; url = ('https://nodejs.org/dist/v{0}/node-v{0}-x64.msi' -f $ver); file = ('node-v{0}-x64.msi' -f $ver) }
  }
  if ($c.kind -eq 'file') {
    $v = if ($c.version -eq 'latest-lts') { Die ($c.id + ': file 类型必须写死 version') } else { $c.version }
    $url = Expand-Template $c.urlTemplate $v
    $file = Expand-Template $c.fileName $v
    return @{ version = $v; url = $url; file = $file }
  }
  return $null
}

function Get-File($url, $dest) {
  if ((Test-Path $dest) -and -not $Force) { Say ("已存在，跳过下载: " + (Split-Path -Leaf $dest)); return }
  Say ("下载 " + $url)
  $tmp = $dest + '.part'
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  try {
    $ProgressPreference = 'Continue'
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing -TimeoutSec 3600
  } catch {
    # 大文件走 BITS 更稳
    Say ("Invoke-WebRequest 失败，改用 BITS: " + $_.Exception.Message)
    Import-Module BitsTransfer -ErrorAction Stop
    Start-BitsTransfer -Source $url -Destination $tmp -ErrorAction Stop
  }
  Move-Item -Force $tmp $dest
  Say ("完成 " + (Split-Path -Leaf $dest) + "  " + [math]::Round((Get-Item $dest).Length / 1MB, 1) + " MB")
}

$src = Get-Content (Join-Path $Root 'sources.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$entries = @()
foreach ($c in $src.components) {
  if ($Only.Count -gt 0 -and ($Only -notcontains $c.id)) { Say ("跳过 " + $c.id); continue }
  Say ("== " + $c.id + " (" + $c.kind + ")")

  switch ($c.kind) {
    'vs-layout' {
      if ($SkipVs) { Say 'SkipVs 指定，跳过'; continue }
      $boot = Join-Path $Payloads 'vs_BuildTools.exe'
      Get-File $c.url $boot
      $layout = Join-Path $Payloads 'vs_layout'
      New-Item -ItemType Directory -Force -Path $layout | Out-Null
      $addArgs = @()
      foreach ($a in $c.layoutAdd) { $addArgs += @('--add', $a) }
      $langs = ($c.layoutLang -split '\s+')
      $langArgs = @()
      foreach ($l in $langs) { $langArgs += @('--lang', $l) }
      $args = @('--layout', ('"' + $layout + '"'), '--quiet', '--wait', '--nocache') + $addArgs + $langArgs
      Say ("生成离线 layout（约 " + $c.approxGB + " GB，耗时较长）")
      $p = Start-Process -FilePath $boot -ArgumentList $args -NoNewWindow -Wait -PassThru
      if ($p.ExitCode -ne 0) { Die ("vs layout 失败 exit=" + $p.ExitCode) }
      $inner = Join-Path $layout 'vs_BuildTools.exe'
      if (-not (Test-Path $inner)) { Die 'layout 里没有 vs_BuildTools.exe' }
      $entries += [ordered]@{
        id = $c.id; title = $c.title; kind = 'vs-layout'; version = $c.version
        file = 'payloads\vs_BuildTools.exe'; layoutDir = 'payloads\vs_layout'
        sha256 = (Get-FileHash $boot -Algorithm SHA256).Hash.ToLower()
        bytes = (Get-Item $boot).Length; source = $c.url
        add = $c.layoutAdd; lang = $c.layoutLang
        verify = @{ exe = 'vswhere'; args = @('-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath') }
      }
    }
    'file' {
      $r = Resolve-Url $c
      $dest = Join-Path $Payloads $r.file
      Get-File $r.url $dest
      $entries += [ordered]@{
        id = $c.id; title = $c.title; kind = 'file'; version = $r.version
        file = ('payloads\' + $r.file)
        sha256 = (Get-FileHash $dest -Algorithm SHA256).Hash.ToLower()
        bytes = (Get-Item $dest).Length; source = $r.url
        install = $c.install; verify = $c.verify
      }
    }
    'node-msi' {
      $r = Resolve-Url $c
      $dest = Join-Path $Payloads $r.file
      Get-File $r.url $dest
      $entries += [ordered]@{
        id = $c.id; title = $c.title; kind = 'file'; version = $r.version
        file = ('payloads\' + $r.file)
        sha256 = (Get-FileHash $dest -Algorithm SHA256).Hash.ToLower()
        bytes = (Get-Item $dest).Length; source = $r.url
        install = $c.install; verify = $c.verify
      }
    }
    'npm-prefix' {
      $prefix = Join-Path $Payloads 'dsh-prefix'
      Remove-Item $prefix -Recurse -Force -ErrorAction SilentlyContinue
      New-Item -ItemType Directory -Force -Path $prefix | Out-Null
      Say ("npm 安装 " + $c.package + "@" + $c.version + " 到 " + $prefix)
      & npm install -g --prefix $prefix ($c.package + '@' + $c.version)
      if ($LASTEXITCODE -ne 0) { Die 'npm install 失败' }
      $zip = Join-Path $Payloads 'dsh-prefix.zip'
      Remove-Item $zip -Force -ErrorAction SilentlyContinue
      Compress-Archive -Path (Join-Path $prefix '*') -DestinationPath $zip -CompressionLevel Optimal
      $entries += [ordered]@{
        id = $c.id; title = $c.title; kind = 'file'; version = $c.version
        file = 'payloads\dsh-prefix.zip'
        sha256 = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
        bytes = (Get-Item $zip).Length; source = ('npm:' + $c.package) + '@' + $c.version
        install = $c.install; verify = $c.verify
      }
    }
    'profile-seed' {
      $prof = Join-Path $env:USERPROFILE ('.dsh\profiles\' + $c.profile)
      if (-not (Test-Path $prof)) { Die ('本机没有 profile: ' + $prof) }
      $zip = Join-Path $Payloads ('dsh-profile-' + $c.profile + '.zip')
      Remove-Item $zip -Force -ErrorAction SilentlyContinue
      Say ('打包 profile 种子: ' + $prof)
      Compress-Archive -Path (Join-Path $prof '*') -DestinationPath $zip -CompressionLevel Optimal
      $entries += [ordered]@{
        id = $c.id; title = $c.title; kind = 'file'; version = 'seed'
        file = ('payloads\dsh-profile-' + $c.profile + '.zip')
        sha256 = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
        bytes = (Get-Item $zip).Length; source = 'local-profile'
        install = $c.install; verify = $c.verify
      }
    }
    default { Die ('未知 kind: ' + $c.kind) }
  }
}

$lock = [ordered]@{
  schema = 1
  generatedAt = (Get-Date).ToString('s')
  generatedOn = $env:COMPUTERNAME
  payloads = $entries
}
($lock | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $LockPath -Encoding UTF8
Say ('写入 ' + $LockPath + '（' + $entries.Count + ' 个载荷）')
