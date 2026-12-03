#requires -Version 5.1
<#
  build-gui-easyx.ps1 —— 用本机 EasyX + MSVC 编译原生图形界面。
  · 先从 payloads\manifest.lock.json 生成 payloads\gui-manifest.tsv（C++ 侧不做 JSON 解析）
  · 再用 vcvars64 + cl 编译 gui-easyx\main.cpp → out\PicoPhone-Installer-EasyX.exe
  用法: pwsh -File build\build-gui-easyx.ps1
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string]$VsPath = 'C:\Program Files\Microsoft Visual Studio\2022\Professional'
)
$ErrorActionPreference = 'Stop'
function Log($m) { Write-Host ('[easyx] ' + $m) -ForegroundColor Cyan }

$lock = Join-Path $Root 'payloads\manifest.lock.json'
if (-not (Test-Path $lock)) { throw ('找不到 ' + $lock) }
$doc = Get-Content $lock -Raw -Encoding UTF8 | ConvertFrom-Json

$lines = New-Object System.Collections.Generic.List[string]
$lines.Add('# id' + "`t" + 'title' + "`t" + 'file' + "`t" + 'sha256' + "`t" + 'bytes' + "`t" + 'install.type' + "`t" + 'install.target' + "`t" + 'install.pathEntry' + "`t" + 'verify.file' + "`t" + 'verify.exe' + "`t" + 'install.args' + "`t" + 'install.env' + "`t" + 'source')
foreach ($p in $doc.payloads) {
  $argsTxt = ''
  if ($p.install -and $p.install.args) { $argsTxt = (@($p.install.args) -join ' ') }
  $envTxt = ''
  if ($p.install -and $p.install.env) {
    $pairs = @()
    foreach ($k in @($p.install.env.PSObject.Properties.Name)) { $pairs += ($k + '=' + [string]$p.install.env.$k) }
    $envTxt = ($pairs -join '|')
  }
  $verifyFile = ''
  $verifyExe = ''
  if ($p.verify -and ($p.verify.PSObject.Properties.Name -contains 'file')) { $verifyFile = [string]$p.verify.file }
  if ($p.verify -and ($p.verify.PSObject.Properties.Name -contains 'exe')) { $verifyExe = [string]$p.verify.exe }
  $row = @(
    [string]$p.id, [string]$p.title, [string]$p.file, [string]$p.sha256, [string]$p.bytes,
    [string]$p.install.type, [string]([string]$p.install.target), [string]([string]$p.install.pathEntry),
    $verifyFile, $verifyExe, $argsTxt, $envTxt, [string]$p.source
  ) -join "`t"
  $lines.Add($row)
}
$tsv = Join-Path $Root 'payloads\gui-manifest.tsv'
[IO.File]::WriteAllLines($tsv, $lines, (New-Object System.Text.UTF8Encoding($false)))
Log ('清单 TSV: ' + $tsv + ' （' + $doc.payloads.Count + ' 条）')

$vcvars = Join-Path $VsPath 'VC\Auxiliary\Build\vcvars64.bat'
$easyxLib = Join-Path $VsPath 'VC\Auxiliary\VS\lib\x64\EasyXw.lib'
if (-not (Test-Path $easyxLib)) { throw ('找不到 EasyX 库: ' + $easyxLib) }
Log ('EasyX 库: ' + $easyxLib)
if (-not (Test-Path $vcvars)) { throw ('找不到 vcvars64.bat: ' + $vcvars) }
$out = Join-Path $Root 'out'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$exe = Join-Path $out 'PicoPhone-Installer-EasyX.exe'
$src = Join-Path $Root 'gui-easyx\main.cpp'
$clLog = Join-Path $env:TEMP 'easyx_cl.log'
Remove-Item $clLog -Force -ErrorAction SilentlyContinue

$bat = Join-Path $env:TEMP 'build_easyx.bat'
$batText = @"
@echo off
call "$vcvars" >nul 2>&1
cd /d "$Root"
cl /nologo /std:c++20 /EHsc /O2 /utf-8 /DUNICODE /D_UNICODE /MT /W3 ^
   "$src" ^
   /Fe:"$exe" ^
   /link /SUBSYSTEM:CONSOLE "$easyxLib" bcrypt.lib shell32.lib gdi32.lib user32.lib ole32.lib advapi32.lib
echo [cl exit=%ERRORLEVEL%]
"@
[IO.File]::WriteAllText($bat, $batText, (New-Object System.Text.ASCIIEncoding))
Log '编译中（vcvars64 + cl）…'
$p = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', $bat) -RedirectStandardOutput $clLog -RedirectStandardError ($clLog + '.err') -NoNewWindow -Wait -PassThru
Get-Content $clLog -ErrorAction SilentlyContinue | Where-Object { $_ -match 'error|warning|cl exit|main\.cpp' } | Select-Object -First 25 | ForEach-Object { '  ' + $_ }
Get-Content ($clLog + '.err') -ErrorAction SilentlyContinue | Select-Object -First 10 | ForEach-Object { '  ! ' + $_ }
if (-not (Test-Path $exe)) { throw '编译失败（没有产物）' }
Log ('完成 ' + [math]::Round((Get-Item $exe).Length / 1KB, 1) + ' KB')
Log ('sha256=' + (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLower())
