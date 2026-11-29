# uninstall_oray_admin.ps1 —— 需要管理员权限：把向日葵（Oray/AweSun）连驱动一起清干净
# 2026-10-30 由主 AI 生成。起因：0xEA THREAD_STUCK_IN_DEVICE_DRIVER 反复蓝屏，
# 时间线与 OrayUSBVHCI/OrayVGC/OrayIddDriver 三个驱动（2026-06-04 写入）吻合。
# 该脚本只删向日葵自己的东西，不动其它软件；每一步都打印结果。

$ErrorActionPreference = 'Continue'
function Say($m) { Write-Host ('  ' + $m) }

Say ('管理员: ' + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))

# 1) 结束所有相关进程
Get-Process -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match 'AweSun|Oray|Sunlogin' } |
  ForEach-Object {
    try { Stop-Process -Id $_.Id -Force -ErrorAction Stop; Say ('已结束进程 ' + $_.Name + ' pid=' + $_.Id) }
    catch { Say ('结束失败 ' + $_.Name + ': ' + $_.Exception.Message) }
  }

# 2) 停并删服务
foreach ($svc in @('SunloginService', 'OrayService', 'OrayIddService')) {
  $s = Get-Service -Name $svc -ErrorAction SilentlyContinue
  if ($s) {
    & sc.exe stop $svc | Out-Null
    Start-Sleep -Milliseconds 500
    $o = & sc.exe delete $svc 2>&1
    Say ($svc + ' => ' + (($o -join ' ') -replace '\s+', ' '))
  }
}

# 3) 删三个驱动包（先 uninstall 再从 DriverStore 删文件）
foreach ($inf in @('oem52.inf', 'oem53.inf', 'oem54.inf')) {
  $o = & pnputil /delete-driver $inf /uninstall /force 2>&1
  Say ($inf + ' => ' + (($o -join ' ') -replace '\s+', ' '))
}

# 4) 删目录
foreach ($d in @('C:\Program Files\Oray', 'C:\ProgramData\Oray', "$env:LOCALAPPDATA\Oray")) {
  if (Test-Path -LiteralPath $d) {
    try { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction Stop; Say ('已删除 ' + $d) }
    catch { Say ('删不掉 ' + $d + ': ' + $_.Exception.Message) }
  }
}

# 5) 清注册表残留（卸载项 + 开机启动）
$roots = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
)
foreach ($r in $roots) {
  Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object {
    $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    if ($p.DisplayName -match '向日葵|Sunlogin|Oray|AweSun') {
      try { Remove-Item $_.PSPath -Recurse -Force -ErrorAction Stop; Say ('已删注册表项 ' + $p.DisplayName) } catch { Say ('注册表删不掉: ' + $_.Exception.Message) }
    }
  }
}
foreach ($run in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run')) {
  $k = Get-Item $run -ErrorAction SilentlyContinue
  if ($k) {
    foreach ($n in $k.GetValueNames()) {
      if ($n -match 'Oray|AweSun|Sunlogin' -or (($k.GetValue($n) -as [string]) -match 'Oray|AweSun')) {
        try { Remove-ItemProperty -Path $run -Name $n -Force -ErrorAction Stop; Say ('已删启动项 ' + $n) } catch { }
      }
    }
  }
}

# 6) 复查
Say '--- 复查 ---'
Say ('进程: ' + ((Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'AweSun|Oray|Sunlogin' } | ForEach-Object { $_.Name }) -join ','))
Say ('服务: ' + ((Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'oray|sunlogin' } | ForEach-Object { $_.Name }) -join ','))
foreach ($d in @('C:\Program Files\Oray', 'C:\ProgramData\Oray')) { Say ($d + ' 存在=' + (Test-Path -LiteralPath $d)) }
Say '--- 完成（本窗口 8 秒后自动关闭）---'
Start-Sleep -Seconds 8
