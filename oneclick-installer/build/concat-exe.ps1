#requires -Version 5.1
<#
  concat-exe.ps1 —— 把 boot.exe + bundle.zip + 16 字节页脚 拼成单文件安装器。
  单独成脚本的原因：拼接 2.2 GB，长时间跑，要能后台跑并观察进度。
  用法: pwsh -File build\concat-exe.ps1
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
$Out = Join-Path $Root 'out'
$boot = Join-Path $Out 'boot.exe'
$zip = Join-Path $Out 'bundle.zip'
$exe = Join-Path $Out 'PicoPhone-Setup.exe'
foreach ($p in @($boot, $zip)) { if (-not (Test-Path $p)) { throw ('缺件: ' + $p) } }

$bootBytes = [IO.File]::ReadAllBytes($boot)
$zipLen = (Get-Item $zip).Length
Remove-Item $exe -Force -ErrorAction SilentlyContinue
Write-Host ('[concat] boot=' + $bootBytes.Length + 'B  zip=' + $zipLen + 'B  target=' + $exe)

$sw = [Diagnostics.Stopwatch]::StartNew()
$fs = [IO.File]::Create($exe, 4MB, [IO.FileOptions]::SequentialScan)
try {
  $fs.Write($bootBytes, 0, $bootBytes.Length)
  $in = [IO.File]::OpenRead($zip)
  try {
    $buf = New-Object byte[] (4MB)
    $total = 0
    while ($true) {
      $n = $in.Read($buf, 0, $buf.Length)
      if ($n -le 0) { break }
      $fs.Write($buf, 0, $n)
      $total += $n
      if ($total % (256MB) -lt $buf.Length) { Write-Host ('[concat]   ' + [math]::Round($total / 1MB, 0) + ' MB') }
    }
  } finally { $in.Dispose() }
  $footer = New-Object byte[] 16
  [Array]::Copy([BitConverter]::GetBytes([int64]$bootBytes.Length), 0, $footer, 0, 8)
  [Array]::Copy([BitConverter]::GetBytes([int64]$zipLen), 0, $footer, 8, 8)
  $fs.Write($footer, 0, 16)
} finally { $fs.Dispose() }
$sw.Stop()

$size = (Get-Item $exe).Length
Write-Host ('[concat] 完成 ' + [math]::Round($size / 1MB, 1) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')
Write-Host ('[concat] sha256=' + (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLower())
