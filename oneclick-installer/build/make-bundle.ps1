#requires -Version 5.1
<#
  make-bundle.ps1 —— 把 payloads/ + setup/ 打成**一个** EXE（自带解包引导器，不依赖 7-Zip）。
  产物: out\PicoPhone-Setup.exe
  结构: Boot.exe + bundle.zip + 16 字节页脚(offset,length)

  用法: powershell -NoProfile -ExecutionPolicy Bypass -File build\make-bundle.ps1 [-NoCompress]
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [switch]$NoCompress
)
$ErrorActionPreference = 'Stop'
$Out = Join-Path $Root 'out'
$Payloads = Join-Path $Root 'payloads'
$Setup = Join-Path $Root 'setup'
$Build = Join-Path $Root 'build'
New-Item -ItemType Directory -Force -Path $Out | Out-Null
function Log($m) { Write-Host ('[bundle] ' + $m) -ForegroundColor Cyan }

# ---------- 1) 编译引导器 ----------
$csc = @(
  'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
  'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw '找不到 csc.exe（需要 .NET Framework 4.x）' }
$bootExe = Join-Path $Out 'boot.exe'
Log ('编译引导器: ' + $csc)
$args1 = @('/nologo', '/target:exe', '/platform:anycpu', '/optimize+',
  ('/out:' + $bootExe), ('/reference:' + 'System.IO.Compression.FileSystem.dll'),
  (Join-Path $Build 'Boot.cs'))
$p = Start-Process -FilePath $csc -ArgumentList $args1 -NoNewWindow -Wait -PassThru
if ($p.ExitCode -ne 0 -or -not (Test-Path $bootExe)) { throw ('引导器编译失败 exit=' + $p.ExitCode) }
Log ('  引导器 ' + [math]::Round((Get-Item $bootExe).Length / 1KB, 1) + ' KB')

# ---------- 2) 打包内容 ----------
$zip = Join-Path $Out 'bundle.zip'
Remove-Item $zip -Force -ErrorAction SilentlyContinue
Log '打包 payloads\\ + setup\\ → bundle.zip（体积大，1-3 分钟）…'
$sw = [Diagnostics.Stopwatch]::StartNew()
$level = if ($NoCompress) { [System.IO.Compression.CompressionLevel]::NoCompression } else { [System.IO.Compression.CompressionLevel]::Optimal }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::Open($zip, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($item in @(@{ path = $Payloads; prefix = 'payloads' }, @{ path = $Setup; prefix = 'setup' })) {
    $base = $item.path
    Get-ChildItem $base -Recurse -File -Force | ForEach-Object {
      $rel = $_.FullName.Substring($base.Length).TrimStart('\')
      $entryName = $item.prefix + '/' + ($rel -replace '\\', '/')
      [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $entryName, $level)
    }
  }
} finally { $archive.Dispose() }
$sw.Stop()
Log ('  bundle.zip ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')

# ---------- 3) 拼接 EXE（copy /b + 16 字节页脚）----------
# 不删旧产物：若旧的 PicoPhone-Setup.exe 被占用，Remove-Item 会挂死（实测 5 分钟不返回）。
# 策略：优先写 PicoPhone-Setup.exe（不存在时），否则写带时间戳的新名字。
$plain = Join-Path $Out 'PicoPhone-Setup.exe'
$stamped = Join-Path $Out ('PicoPhone-Setup-' + (Get-Date -Format 'MMdd-HHmmss') + '.exe')
$target = if (Test-Path $plain) { $stamped } else { $plain }
Log ('拼接 → ' + (Split-Path $target -Leaf) + '  (boot=' + (Get-Item $bootExe).Length + 'B + zip=' + (Get-Item $zip).Length + 'B)')
$sw2 = [Diagnostics.Stopwatch]::StartNew()
& cmd.exe /c "copy /b `"$bootExe`"+`"$zip`" `"$target`"" | Out-Null
$footer = New-Object byte[] 16
[Array]::Copy([BitConverter]::GetBytes([int64](Get-Item $bootExe).Length), 0, $footer, 0, 8)
[Array]::Copy([BitConverter]::GetBytes([int64](Get-Item $zip).Length), 0, $footer, 8, 8)
$fs = [IO.File]::Open($target, [IO.FileMode]::Append, [IO.FileAccess]::Write)
try { $fs.Write($footer, 0, 16) } finally { $fs.Dispose() }
$sw2.Stop()
Log ('产物 ' + $target)
Log ('  ' + [math]::Round((Get-Item $target).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw2.Elapsed.TotalSeconds, 1) + 's')
Log ('  sha256=' + (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLower())