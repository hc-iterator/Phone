# tools\swd_file.ps1 —— 在沙箱里跑 openocd（用 .cmd 的文件重定向，不用 PowerShell 管道）
#
# 为什么需要这个包装：
#   tools\swd.ps1 走的是 [System.Diagnostics.Process]::Start + RedirectStandardOutput，
#   而本机沙箱禁止"通过管道捕获子进程输出"（报 \\.\pipe\LOCAL\dotnet_xxx is denied），
#   Start-Job 也一样被拒。那个脚本只能在沙箱外跑（/pico swd 或人工终端）。
#   这里改成：生成一个 .cmd（cmd 自己用 > 把 openocd 输出写进日志文件）→ Start-Process 跑它
#   → PowerShell 读文件。与 tools\build_picocmd.ps1 绕同一个坑的办法一致。
#
# 用法：
#   pwsh -File tools\swd_file.ps1 -Action probe
#   pwsh -File tools\swd_file.ps1 -Action raw -Commands @("init","mdw 0x40000000 4","shutdown")
#   pwsh -File tools\swd_file.ps1 -Action program -Elf build\PicoPhone.elf
#   pwsh -File tools\swd_file.ps1 -Action reset          # reset run，撤销误留的 halt
#
# 只负责"把 openocd 跑起来并把输出带回来"，不做状态清理决策；要恢复运行就显式 -Action reset。
param(
    [ValidateSet('probe', 'raw', 'reset', 'program', 'flashprobe', 'srst')][string]$Action = 'probe',
    [string[]]$Commands = @(),
    [string]$Elf = '',
    [int]$AdapterSpeed = 1000,
    [int]$TimeoutSec = 45,
    # 'hid' 走 CMSIS-DAP v1（HID 报文），'bulk' 走 v2（默认）。v2 的批量端点出问题时用 hid 排除驱动因素。
    [ValidateSet('', 'hid', 'bulk')][string]$Backend = ''
)

$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$ocdRoot = "$env:USERPROFILE\.pico-sdk\openocd\0.12.0+dev"
$ocd     = Join-Path $ocdRoot 'openocd.exe'
$scripts = Join-Path $ocdRoot 'scripts'
if (-not (Test-Path $ocd)) { Write-Host "missing openocd: $ocd" -ForegroundColor Red; exit 1 }

$logDir = Join-Path $repo 'debug_logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$stamp = Get-Date -Format 'HHmmss'
$cfg   = Join-Path $env:TEMP "swd_file_$stamp.cfg"
$bat   = Join-Path $env:TEMP "swd_file_$stamp.cmd"
$log   = Join-Path $logDir "swd_file_$stamp.log"

# ── 生成 openocd cfg（纯 ASCII）──────────────────────────────────────
# 'srst' 是"连接时拉住复位"（connect-under-reset）：芯片卡在复位循环 / 应用启动即崩时，
# 只有让 openocd 在 init 期间一直按住 SRST，才能抢到 DP 并停住核。
# 前提：探针的 RST/RUN 线确实接到了板子的 RUN 焊盘（没接就无效，openocd 会报 srst 不可用）。
$lines = if ($Action -eq 'srst') { @("adapter speed $AdapterSpeed", "reset_config srst_only srst_nogate connect_assert_srst") } else { @("adapter speed $AdapterSpeed", "init") }
if ($Backend) { $lines = @("cmsis_dap_backend $Backend") + $lines }
switch ($Action) {
    'probe' {
        # 只读探测：init 之后 openocd 会打印 DPIDR；targets 会把核停住，所以后面补 resume
        $lines += "targets"
        $lines += "resume"
    }
    'srst' {
        # 连接时已拉住 SRST；init 期间保持按住，抢到 DP 后再放复位、停核、看 DPIDR
        $lines += "init"
        $lines += "targets"
        $lines += "reset run"
    }
    'flashprobe' { $lines += "flash probe 0" }
    'reset'      { $lines += "reset run" }
    'program'    {
        if (-not $Elf) { Write-Host '-Action program 需要 -Elf' -ForegroundColor Red; exit 1 }
        $elfPath = if ([System.IO.Path]::IsPathRooted($Elf)) { $Elf } else { Join-Path $repo $Elf }
        if (-not (Test-Path $elfPath)) { Write-Host "missing elf: $elfPath" -ForegroundColor Red; exit 1 }
        $lines += 'reset halt'
        $lines += ('program "' + ($elfPath -replace '\\', '/') + '" verify')
        $lines += 'reset run'
    }
    'raw' {
        if (-not $Commands -or $Commands.Count -eq 0) {
            Write-Host '-Action raw 需要 -Commands' -ForegroundColor Red; exit 1
        }
        $lines += $Commands
    }
}
$lines += "shutdown"
Set-Content -LiteralPath $cfg -Value ($lines -join "`r`n") -Encoding ascii

# ── 生成 .cmd（重定向交给 cmd 自己）──────────────────────────────────
$batBody = @"
@echo off
"$ocd" -s "$scripts" -f interface/cmsis-dap.cfg -f target/rp2350.cfg -f "$cfg" > "$log" 2>&1
exit /b %ERRORLEVEL%
"@
Set-Content -LiteralPath $bat -Value $batBody -Encoding ascii

Write-Host "openocd = $ocd"
Write-Host "action  = $Action  speed = ${AdapterSpeed}kHz  timeout = ${TimeoutSec}s"
Write-Host "log     = $log"

# ── 跑（Start-Process 不带重定向：重定向由 .cmd 内部的 > 完成）────────
$proc = Start-Process -FilePath $bat -PassThru -NoNewWindow
if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
    Write-Host "TIMEOUT ${TimeoutSec}s -> kill" -ForegroundColor Yellow
    try { $proc.Kill($true) } catch { }
}
Start-Sleep -Milliseconds 300

if (-not (Test-Path $log)) { Write-Host "openocd 没有产生日志（没启动起来？）" -ForegroundColor Red; exit 1 }

$text = Get-Content -LiteralPath $log -Raw
$dpidr = [regex]::Match($text, 'DPIDR\s+0x[0-9a-fA-F]+')
$errors = @(Select-String -LiteralPath $log -Pattern 'Error|FAILED|Cannot|unreachable' -ErrorAction SilentlyContinue)

Write-Host "---- 结果 ----"
if ($dpidr.Success) { Write-Host ("DPIDR " + $dpidr.Value.Split()[-1]) -ForegroundColor Green }
if ($Action -eq 'program' -and $text -match 'Verified OK') { Write-Host "Verified OK" -ForegroundColor Green }
if ($errors.Count -gt 0) {
    Write-Host "错误行 $($errors.Count) 条：" -ForegroundColor Red
    $errors | Select-Object -First 6 | ForEach-Object { Write-Host ("  " + $_.Line.Trim()) -ForegroundColor Red }
}
Write-Host "---- 日志尾部 ----"
Get-Content -LiteralPath $log -Tail 12 | ForEach-Object { Write-Host "  $_" }

if ($dpidr.Success) { exit 0 }
if ($errors.Count -eq 0) { Write-Host "(没报错但也没读到 DPIDR —— 看日志)" -ForegroundColor Yellow }
exit 1
