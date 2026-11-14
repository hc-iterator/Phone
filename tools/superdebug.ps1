<#
  superdebug.ps1 —— 统一调试入口（手稿 2026-10-21 纸2 §3「SuperDebug」）

  手稿原话：
    「SuperDebug：统一调试路径，一条 SuperSWD 命令自动路由到 PicoTool / Picocmd /
      更旧后门 / SWD 调试 3 种方法。」

  为什么要有它：
    现在每次调试都要人先判断"走哪条路"——板子活着吗？SWD 通吗？固件有后门吗？
    串口在不在？判断错了就白花半小时。这个脚本把判断变成【自动逐级降级】，
    并且**失败时明确告诉你每一路为什么失败**（这才是它最大的价值）。

  三条路（按优先级）：
    1. backdoor   —— 固件自带串口后门（最快，但要固件没挂死）
    2. bootsel    —— 手动/自动进 BOOTSEL（固件挂了也能用，但要人按按键）
    3. picotool   —— picotool 直接烧（需要板子在 BOOTSEL 模式）
    4. swd        —— 最后手段（需要探针 + OpenOCD）

  用法：
    pwsh -File tools\superdebug.ps1 status                 # 板子现在什么状态
    pwsh -File tools\superdebug.ps1 flash build\PicoPhone.uf2
    pwsh -File tools\superdebug.ps1 flash x.uf2 -Board probe
    pwsh -File tools\superdebug.ps1 serial -Seconds 5
    pwsh -File tools\superdebug.ps1 reset
    pwsh -File tools\superdebug.ps1 diagnose               # 三路全试，逐条报告

  纪律：
    · 只调用现有脚本，不自己写 OpenOCD/串口逻辑（那些脚本已经踩过坑）
    · 不修改受管脚本（swd/serial/flash_* 都在信任门里）
    · 任何一步失败都不静默 —— 记进 $script:Trace，最后一起打印

  TODO（用户 2026-10-23 定向）：
    现在这一版是【够用就行】的临时工具，不要往里加功能。
    等底层三件套（picotool / Picocmd / SWD 包装）升级完成、
    且新版能兼容旧版之后，再把这个东西正式做成一个独立项目。
    届时路径匹配只需改 $Tools 一个变量。
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet('status', 'flash', 'serial', 'reset', 'diagnose', 'help')]
  [string]$Action = 'status',

  [Parameter(Position = 1)]
  [string]$Firmware = '',

  [ValidateSet('dut', 'probe', '')]
  [string]$Board = 'dut',

  [int]$Seconds = 5
)

$ErrorActionPreference = 'Continue'
$Tools = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:Trace = @()

function Note([string]$who, [string]$what, [bool]$ok) {
  $script:Trace += [pscustomobject]@{ Step = $who; Ok = $ok; Detail = $what }
  $mark = if ($ok) { 'OK  ' } else { 'FAIL' }
  Write-Host ("  [$mark] {0,-12} {1}" -f $who, $what)
}

function Show-Trace {
  if ($script:Trace.Count -eq 0) { return }
  Write-Host ''
  Write-Host '--- 经过 ---'
  $script:Trace | Format-Table -AutoSize | Out-String -Width 120 | Write-Host
}

# ── 各路的可用性探测（只探测，不动硬件）────────────────────────────────────

function Test-SerialPresent([string]$vid, [string]$pid) {
  # 用 pnputil 枚举，不碰串口（serial.ps1 的 -List 也行，但多起一个 pwsh 慢）
  try {
    $out = & pnputil /enum-devices /class Ports 2>&1 | Out-String
    $want = "VID_$($vid.ToUpper())&PID_$($pid.ToUpper())"
    return ($out -match [regex]::Escape($want))
  } catch { return $false }
}

function Test-BootselVolume {
  # RP2350 的 BOOTSEL 盘符会变，按 INFO_UF2.TXT 的 Board-ID 认
  $vols = Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' -ErrorAction SilentlyContinue
  foreach ($v in $vols) {
    $u = Join-Path "$($v.DeviceID)\" 'INFO_UF2.TXT'
    if (Test-Path $u) {
      $txt = Get-Content $u -Raw -ErrorAction SilentlyContinue
      return [pscustomobject]@{ Drive = $v.DeviceID; Info = $txt.Trim() }
    }
  }
  return $null
}

# ── 动作：status ────────────────────────────────────────────────────────────

function Do-Status {
  Write-Host '== 板子状态 =='
  $dutVid = '2E8A'; $dutPid = '0009'
  $prbPid = '000C'

  $dut = Test-SerialPresent $dutVid $dutPid
  Note 'serial-dut' $(if ($dut) { 'CDC 在（固件活着，串口可读）' } else { 'CDC 不在（固件挂了或没开 USB stdio）' }) $dut

  $prb = Test-SerialPresent $dutVid $prbPid
  Note 'serial-probe' $(if ($prb) { 'debugprobe CDC 在' } else { 'debugprobe 不在' }) $prb

  $bs = Test-BootselVolume
  Note 'bootsel' $(if ($bs) { "BOOTSEL 盘 $($bs.Drive) $($bs.Info -replace "`n", ' ')" } else { '没有 BOOTSEL 盘（不在烧写模式）' }) ([bool]$bs)

  Show-Trace
  Write-Host ''
  Write-Host '下一步建议：'
  if ($bs) { Write-Host '  · 板子在 BOOTSEL 模式 → 直接 superdebug flash <uf2>' }
  elseif ($dut) { Write-Host '  · 固件活着 → superdebug serial 读口，或 superdebug flash（会走 backdoor）' }
  else { Write-Host '  · 都不在 → 需要人按 BOOTSEL（superdebug diagnose 会说明每条路）' }
}

# ── 动作：flash（自动路由）─────────────────────────────────────────────────

function Do-Flash([string]$uf2) {
  if (-not $uf2) { Write-Host '用法：superdebug flash <uf2 路径>'; return }
  if (-not (Test-Path $uf2)) { Write-Host "找不到固件：$uf2"; return }
  $uf2Abs = (Resolve-Path $uf2).Path
  Write-Host "== 烧写 $uf2Abs =="

  # 路 1：backdoor（固件活着时最快）
  Write-Host '-- 尝试 backdoor --'
  $bd = Join-Path $Tools 'flash_backdoor.ps1'
  if (Test-Path $bd) {
    try {
      $r = & pwsh -NoProfile -ExecutionPolicy Bypass -File $bd -Board $Board -Firmware $uf2Abs 2>&1 | Out-String
      $ok = $r -notmatch '✗|失败|FAIL|error'
      Note 'backdoor' $(if ($ok) { '成功' } else { ($r.Trim() -split "`n" | Select-Object -First 2) -join ' / ' }) $ok
      if ($ok) { Show-Trace; return }
    } catch { Note 'backdoor' $_.Exception.Message $false }
  } else { Note 'backdoor' '脚本不存在' $false }

  # 路 2：BOOTSEL 盘（固件挂了也能用，但可能要人按键）
  Write-Host '-- 尝试 BOOTSEL 盘 --'
  $bs = Test-BootselVolume
  if ($bs) {
    try {
      Copy-Item $uf2Abs "$($bs.Drive)\" -Force
      Note 'bootsel' "已复制到 $($bs.Drive)（等它自己重启）" $true
      Show-Trace; return
    } catch { Note 'bootsel' $_.Exception.Message $false }
  } else {
    Note 'bootsel' '没有 BOOTSEL 盘 —— 需要人按住 BOOTSEL 再插 USB' $false
  }

  # 路 3：picotool
  Write-Host '-- 尝试 picotool --'
  try {
    $pt = & picotool load $uf2Abs -x 2>&1 | Out-String
    $ok = $LASTEXITCODE -eq 0
    Note 'picotool' $(if ($ok) { '成功' } else { $pt.Trim() }) $ok
    if ($ok) { Show-Trace; return }
  } catch { Note 'picotool' $_.Exception.Message $false }

  # 路 4：SWD
  Write-Host '-- 尝试 SWD --'
  $swd = Join-Path $Tools 'swd.ps1'
  if (Test-Path $swd) {
    try {
      $r = & pwsh -NoProfile -ExecutionPolicy Bypass -File $swd probe 2>&1 | Out-String
      Note 'swd-probe' $(if ($r -match 'DPIDR') { 'SWD 在' } else { 'SWD 不通' }) ($r -match 'DPIDR')
    } catch { Note 'swd-probe' $_.Exception.Message $false }
  } else { Note 'swd' '脚本不存在' $false }

  Show-Trace
  Write-Host ''
  Write-Host '四条路都没走通。最常见的原因是【板子没进 BOOTSEL 也没跑带后门的固件】。'
  Write-Host '请按住 BOOTSEL → 点一下 RUN → 松开，然后再跑一次。'
}

# ── 动作：serial ────────────────────────────────────────────────────────────

function Do-Serial([int]$sec) {
  $sp = Join-Path $Tools 'serial.ps1'
  if (-not (Test-Path $sp)) { Write-Host 'serial.ps1 不存在'; return }
  $pidVal = if ($Board -eq 'probe') { '000C' } else { '0009' }
  Write-Host "== 读串口（Board=$Board, ${sec}s）=="
  & pwsh -NoProfile -ExecutionPolicy Bypass -File $sp -Vid 2E8A -Pid $pidVal -Seconds $sec
}

# ── 动作：reset ─────────────────────────────────────────────────────────────

function Do-Reset {
  Write-Host '== 复位 =='
  $swd = Join-Path $Tools 'swd.ps1'
  if (Test-Path $swd) {
    $r = & pwsh -NoProfile -ExecutionPolicy Bypass -File $swd reset 2>&1 | Out-String
    $ok = $r -notmatch 'Error|error|failed'
    Note 'swd-reset' $(if ($ok) { '已复位' } else { $r.Trim() }) $ok
    if ($ok) { Show-Trace; return }
  }
  # 退而求其次：串口后门 'R'
  $sp = Join-Path $Tools 'serial.ps1'
  if (Test-Path $sp) {
    $r = & pwsh -NoProfile -ExecutionPolicy Bypass -File $sp -Vid 2E8A -Pid 0009 -Seconds 1 -Send 'R' 2>&1 | Out-String
    $ok = $r -notmatch 'PORT-NOT-FOUND|Error'
    Note 'serial-R' $(if ($ok) { '已发 R（后门重启）' } else { $r.Trim() }) $ok
  }
  Show-Trace
}

# ── 动作：diagnose（三路全试，只报告不动作）────────────────────────────────

function Do-Diagnose {
  Write-Host '== 诊断：逐路试，只探测不改状态 =='
  $dut = Test-SerialPresent '2E8A' '0009'
  Note 'serial-dut' $(if ($dut) { '在' } else { '不在' }) $dut

  $bs = Test-BootselVolume
  Note 'bootsel' $(if ($bs) { "在（$($bs.Drive)）" } else { '不在' }) ([bool]$bs)

  $swd = Join-Path $Tools 'swd.ps1'
  if (Test-Path $swd) {
    $r = & pwsh -NoProfile -ExecutionPolicy Bypass -File $swd probe 2>&1 | Out-String
    $ok = $r -match 'DPIDR'
    Note 'swd' $(if ($ok) { '通' } else { '不通（探针没接 / 目标没上电 / SWD 被占）' }) $ok
  } else { Note 'swd' '脚本不存在' $false }

  $pt = Get-Command picotool -ErrorAction SilentlyContinue
  if ($pt) {
    $r = & picotool info 2>&1 | Out-String
    $ok = $r -match 'RP2'
    Note 'picotool' $(if ($ok) { ($r.Trim() -split "`n" | Select-Object -First 2) -join ' / ' } else { '看不见板子' }) $ok
  } else { Note 'picotool' '不在 PATH' $false }

  Show-Trace
  Write-Host ''
  Write-Host '结论：能用的路只有上面标 OK 的；全 FAIL 说明板子既没上电/也没接探针。'
}

# ── 入口 ────────────────────────────────────────────────────────────────────

switch ($Action) {
  'status'   { Do-Status }
  'flash'    { Do-Flash $Firmware }
  'serial'   { Do-Serial $Seconds }
  'reset'    { Do-Reset }
  'diagnose' { Do-Diagnose }
  'help'     {
    Write-Host @'
superdebug.ps1 —— 统一调试入口（手稿纸2 §3）

  status               板子现在什么状态（串口/BOOTSEL/建议下一步）
  flash <uf2> [-Board] 自动路由烧写：backdoor → bootsel → picotool → swd
  serial [-Seconds]    读串口（dut 默认 2E8A:0009）
  reset                复位（先 swd reset，再退到串口 'R'）
  diagnose             三路全试，只探测不改状态

  -Board dut|probe     选哪块板（默认 dut）
'@
  }
}
