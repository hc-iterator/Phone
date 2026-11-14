# picoguard 编译脚本：用系统自带的 .NET Framework csc.exe，不依赖 dotnet SDK / MSBuild / 网络。
# 用法： powershell -ExecutionPolicy Bypass -File .\build.ps1
$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
$srcDir = Join-Path $root 'src'
$outDir = Join-Path $root 'bin'
$exe = Join-Path $outDir 'picoguard.exe'

# 找 csc.exe：优先 64 位框架，其次 32 位；允许用环境变量覆盖
$cscCandidates = @()
if ($env:PICOGUARD_CSC) { $cscCandidates += $env:PICOGUARD_CSC }
$cscCandidates += (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe')
$cscCandidates += (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')

$csc = $cscCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $csc) {
    throw "找不到 csc.exe（试过：$($cscCandidates -join '; ')），可用环境变量 PICOGUARD_CSC 指定"
}

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$sources = Get-ChildItem (Join-Path $srcDir '*.cs') | Sort-Object Name | ForEach-Object { $_.FullName }
if (-not $sources) { throw "src 目录里没有 .cs 文件：$srcDir" }

# System.Management 用于按 VID 2E8A 自动识别串口；System.dll 里有 SerialPort
$refs = @(
    '/r:System.dll',
    '/r:System.Core.dll',
    '/r:System.Management.dll'
)

$cscArgs = @(
    '/nologo',
    '/target:exe',
    '/platform:anycpu',
    '/optimize+',
    '/warn:4',
    "/out:$exe"
) + $refs + $sources

Write-Host "[build] csc   = $csc"
Write-Host "[build] src   = $($sources.Count) 个文件"
Write-Host "[build] out   = $exe"

# 注意：本机沙箱禁止"通过管道捕获子进程输出"，所以用 Start-Process 把编译器的
# stdout/stderr 重定向到文件再读，不要写成 $out = & $csc ...
$outLog = Join-Path $outDir 'csc.stdout.txt'
$errLog = Join-Path $outDir 'csc.stderr.txt'
Remove-Item $outLog, $errLog -ErrorAction SilentlyContinue

$proc = Start-Process -FilePath $csc -ArgumentList $cscArgs -NoNewWindow -Wait -PassThru `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog
$code = $proc.ExitCode

# 坑：Start-Process 一旦带 -RedirectStandardOutput，$proc.ExitCode 在本机恒为空。
# 这时用编译器自己的输出兜底判断（csc 把错误写在 stdout，格式 "xxx.cs(1,2): error CS1234"）。
if ($null -eq $code) {
    $txt = ''
    if (Test-Path $outLog) { $txt += (Get-Content -LiteralPath $outLog -Raw) }
    if (Test-Path $errLog) { $txt += (Get-Content -LiteralPath $errLog -Raw) }
    if ($txt -match 'error CS|error [A-Z]+[0-9]+') { $code = 1 } else { $code = 0 }
}

foreach ($f in @($outLog, $errLog)) {
    if (Test-Path $f) {
        Get-Content -LiteralPath $f | Where-Object { $_ -ne '' } | ForEach-Object { Write-Host $_ }
    }
}

if ($code -ne 0) {
    Write-Host "[build] 失败，退出码 $code" -ForegroundColor Red
    exit $code
}
if (-not (Test-Path $exe)) {
    Write-Host "[build] csc 返回 0 但没有产物" -ForegroundColor Red
    exit 1
}

$fi = Get-Item $exe
Write-Host ("[build] 成功：{0}  {1:N0} 字节  {2}" -f $fi.Name, $fi.Length, $fi.LastWriteTime) -ForegroundColor Green
exit 0
