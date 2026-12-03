#requires -Version 5.1
<#
  vs-layout.ps1 —— 【构建机·联网·长任务】拉 Visual Studio Build Tools 2022 的离线 layout。
  这是整个安装包里唯一的大件（≈3.4 GB），所以单独跑、单独看日志。

  用法（建议后台跑）:
    powershell -NoProfile -ExecutionPolicy Bypass -File build\vs-layout.ps1
  产物:
    payloads\vs_BuildTools.exe        引导器（≈4 MB，记录 sha256）
    payloads\vs_layout\...            离线包树
    payloads\vs_layout.log            引导器自己的日志
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
$Payloads = Join-Path $Root 'payloads'
$LockFile = Join-Path $Payloads 'manifest.lock.json'
New-Item -ItemType Directory -Force -Path $Payloads | Out-Null
$boot = Join-Path $Payloads 'vs_BuildTools.exe'
$layout = Join-Path $Payloads 'vs_layout'
$runLog = Join-Path $Payloads 'vs_layout.log'

function Log($m) { Write-Host ('[vs] ' + $m) -ForegroundColor Cyan }

# ---------- 1) 引导器（Node 下载：沙箱下 Schannel 不可用）----------
if (-not (Test-Path $boot) -or $Force) {
  Log '下载 vs_BuildTools.exe（Node/OpenSSL）…'
  $js = Join-Path $env:TEMP 'dl_vs.cjs'
  $dlLog = Join-Path $env:TEMP 'dl_vs.log'
  Remove-Item $dlLog -Force -ErrorAction SilentlyContinue
  $code = @'
const https = require('node:https'); const fs = require('node:fs');
function get(url, cb, n = 0) {
  https.get(url, { headers: { 'user-agent': 'oneclick-vs/1' } }, (r) => {
    if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && n < 6) { r.resume(); return get(new URL(r.headers.location, url).toString(), cb, n + 1); }
    if (r.statusCode !== 200) { console.log('HTTP ' + r.statusCode); process.exit(2); }
    cb(r);
  }).on('error', (e) => { console.log('ERR ' + e.message); process.exit(3); });
}
const out = process.argv[2];
get('https://aka.ms/vs/17/release/vs_BuildTools.exe', (r) => {
  const f = fs.createWriteStream(out); let n = 0; const t0 = Date.now();
  r.on('data', (b) => n += b.length);
  f.on('finish', () => console.log('ok ' + (n / 1048576).toFixed(1) + 'MB ' + ((Date.now() - t0) / 1000).toFixed(1) + 's'));
  r.pipe(f);
});
'@
  Set-Content -LiteralPath $js -Value $code -Encoding UTF8
  $p = Start-Process -FilePath 'node' -ArgumentList @('"' + $js + '"', '"' + $boot + '"') -RedirectStandardOutput $dlLog -RedirectStandardError ($dlLog + '.err') -NoNewWindow -Wait -PassThru
  Log ('下载结果: ' + ((Get-Content $dlLog -ErrorAction SilentlyContinue) -join ' '))
  if (-not (Test-Path $boot)) { throw '引导器下载失败' }
}
# 关键：下载来的文件带 Mark-of-the-Web，双击/Shell 启动会弹「打开文件 - 安全警告」。
# 先解除锁定；启动时再用 UseShellExecute=false 绕开 Shell（见下面 Run-NoShell）。
Unblock-File -LiteralPath $boot -ErrorAction SilentlyContinue

function Run-NoShell([string]$exe, [string[]]$argv) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = ($argv -join ' ')
  $psi.UseShellExecute = $false      # 不经 Shell ⇒ 不触发 MOTW 安全警告框
  $psi.CreateNoWindow = $true
  # 引导器要往 TEMP 里自解压；DSH 会话的 TEMP 可能不可写/被清理，指定一个我们自己控制的目录
  $vsTmp = Join-Path $Payloads '.vstmp'
  New-Item -ItemType Directory -Force -Path $vsTmp | Out-Null
  $psi.EnvironmentVariables['TEMP'] = $vsTmp
  $psi.EnvironmentVariables['TMP'] = $vsTmp
  $p = [System.Diagnostics.Process]::Start($psi)
  $p.WaitForExit()
  return $p.ExitCode
}

# ---------- 2) 离线 layout（长任务）----------
New-Item -ItemType Directory -Force -Path $layout | Out-Null
$args2 = @(
  '--layout', ('"' + $layout + '"'),
  '--add', 'Microsoft.VisualStudio.Workload.VCTools',
  '--add', 'Microsoft.VisualStudio.Component.Windows11SDK.22621',
  '--includeRecommended',
  '--lang', 'zh-CN',
  '--quiet', '--wait', '--nocache'
)
Log ('生成 layout（≈3.4 GB，可能 20-90 分钟）→ ' + $layout)
Log ('参数: ' + ($args2 -join ' '))
$rc = Run-NoShell $boot $args2
Log ('引导器 exit=' + $rc)
if ($rc -ne 0) { throw ('layout 失败 exit=' + $rc) }

$inner = Join-Path $layout 'vs_BuildTools.exe'
if (-not (Test-Path $inner)) { throw 'layout 里没有 vs_BuildTools.exe' }
$sz = (Get-ChildItem $layout -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum)
Log ('layout 完成: ' + $sz.Count + ' 文件 / ' + [math]::Round($sz.Sum / 1GB, 2) + ' GB')

# ---------- 3) 记入 lock ----------
$hash = (Get-FileHash -LiteralPath $boot -Algorithm SHA256).Hash.ToLower()
$lock = $null
if (Test-Path $LockFile) { $lock = Get-Content $LockFile -Raw -Encoding UTF8 | ConvertFrom-Json }
if (-not $lock) { $lock = [pscustomobject]@{ schema = 1; generatedAt = (Get-Date).ToString('s'); generatedOn = $env:COMPUTERNAME; payloads = @() } }
$entry = [pscustomobject][ordered]@{
  id = 'vs-buildtools'; title = 'Visual Studio Build Tools 2022（VC++ + Win11 SDK）'; kind = 'vs-layout'; version = '17'
  file = 'payloads\vs_BuildTools.exe'; layoutDir = 'payloads\vs_layout'
  sha256 = $hash; bytes = (Get-Item $boot).Length; source = 'https://aka.ms/vs/17/release/vs_BuildTools.exe'
  add = @('Microsoft.VisualStudio.Workload.VCTools', 'Microsoft.VisualStudio.Component.Windows11SDK.22621')
  lang = 'zh-CN en-US'
  verify = [ordered]@{ exe = 'vswhere'; args = @('-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath') }
}
$list = @($lock.payloads | Where-Object { $_.id -ne 'vs-buildtools' })
$list += $entry
$lock.payloads = $list
$lock.generatedAt = (Get-Date).ToString('s')
($lock | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $LockFile -Encoding UTF8
Log ('已记入 ' + $LockFile)
Log 'DONE'
