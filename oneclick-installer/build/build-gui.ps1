#requires -Version 5.1
<#
  build-gui.ps1 —— 编译图形界面（WinForms，只用 .NET Framework 自带的 csc.exe，不依赖 .NET SDK）。
  产物：out\PicoPhone-Installer.exe（附带 app.ico 与 app.manifest）
  用法: pwsh -File build\build-gui.ps1
#>
[CmdletBinding()]
param([string]$Root = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$gui = Join-Path $Root 'gui'
$out = Join-Path $Root 'out'
New-Item -ItemType Directory -Force -Path $out | Out-Null
function Log($m) { Write-Host ('[gui] ' + $m) -ForegroundColor Cyan }

$csc = @(
  'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
  'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw '找不到 csc.exe（需要 .NET Framework 4.x）' }

$target = Join-Path $out 'PicoPhone-Installer.exe'
Log ('编译 GUI → ' + $target)
$args1 = @(
  '/nologo', '/target:winexe', '/platform:anycpu', '/optimize+',
  ('/out:' + $target),
  ('/win32icon:' + (Join-Path $gui 'app.ico')),
  ('/win32manifest:' + (Join-Path $gui 'app.manifest')),
  '/reference:System.Windows.Forms.dll',
  '/reference:System.Drawing.dll',
  '/reference:System.IO.Compression.dll',
  '/reference:System.IO.Compression.FileSystem.dll',
  '/reference:System.Web.Extensions.dll',
  (Join-Path $gui 'PicoPhoneInstallerGui.cs')
)
$p = Start-Process -FilePath $csc -ArgumentList $args1 -NoNewWindow -Wait -PassThru -RedirectStandardError ($env:TEMP + '\gui_compile.err')
$errFile = $env:TEMP + '\gui_compile.err'
$errText = Get-Content $errFile -Raw -ErrorAction SilentlyContinue
if ($errText) { Log ('编译输出：'); $errText -split "`r?`n" | Where-Object { $_ } | Select-Object -First 20 | ForEach-Object { '  ' + $_ } }
if ($p.ExitCode -ne 0 -or -not (Test-Path $target)) { throw ('编译失败 exit=' + $p.ExitCode) }
Log ('  完成 ' + [math]::Round((Get-Item $target).Length / 1KB, 1) + ' KB')
Log ('  sha256=' + (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLower())
