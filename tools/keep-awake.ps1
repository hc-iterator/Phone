# keep-awake.ps1 —— 编译期间阻止系统休眠
# ------------------------------------------------------------------
# 休眠会杀死一切前台/后台进程，把编译打断（2026-11-11 已发生两次）。
# 这里用 SetThreadExecutionState 向系统申请"保持唤醒"，只要该进程活着，
# 系统就不会进入睡眠；进程结束（或手动停掉）后立即恢复原状。
#
# 用法：
#   pwsh -NoProfile -File keep-awake.ps1 [-Minutes 240]
#   （默认 240 分钟，超时自动退出，避免忘记关掉导致电脑永不睡）

param([int]$Minutes = 240)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class Power {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);
    public const uint ES_CONTINUOUS       = 0x80000000;
    public const uint ES_SYSTEM_REQUIRED  = 0x00000001;
    public const uint ES_DISPLAY_REQUIRED = 0x00000002;
    public static uint Hold()  { return SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED); }
    public static uint Release() { return SetThreadExecutionState(ES_CONTINUOUS); }
}
"@

$log = Join-Path $env:TEMP 'keep-awake.log'
"START $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') 分钟=$Minutes" | Out-File $log -Encoding utf8 -Append

$null = [Power]::Hold()
$deadline = (Get-Date).AddMinutes($Minutes)
try {
    while ((Get-Date) -lt $deadline) {
        # 每 30 秒续期一次，并写一行心跳，方便判断它是否还活着
        Start-Sleep -Seconds 30
        $null = [Power]::Hold()
        "ALIVE $(Get-Date -Format 'HH:mm:ss')" | Out-File $log -Encoding utf8 -Append
    }
} finally {
    $null = [Power]::Release()
    "STOP $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" | Out-File $log -Encoding utf8 -Append
}
