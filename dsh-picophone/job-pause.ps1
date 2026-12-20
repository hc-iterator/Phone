# 挂起/恢复一棵进程树（NtSuspendProcess / NtResumeProcess，不杀进程）。
# 用法: powershell -File job-pause.ps1 suspend|resume <rootPid>
param(
  [Parameter(Mandatory=$true)][ValidateSet('suspend','resume')][string]$Action,
  [Parameter(Mandatory=$true)][int]$RootPid
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DshJobPause {
  [DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr handle);
  [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
}
'@
$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId)
$set = New-Object 'System.Collections.Generic.HashSet[int]'
[void]$set.Add($RootPid)
do {
  $added = $false
  foreach ($p in $all) {
    if ($set.Contains([int]$p.ParentProcessId) -and -not $set.Contains([int]$p.ProcessId)) {
      [void]$set.Add([int]$p.ProcessId); $added = $true
    }
  }
} while ($added)
$ok = 0
foreach ($id in $set) {
  $h = [DshJobPause]::OpenProcess(0x1F0FFF, $false, [int]$id)
  if ($h -ne [IntPtr]::Zero) {
    if ($Action -eq 'suspend') { [void][DshJobPause]::NtSuspendProcess($h) } else { [void][DshJobPause]::NtResumeProcess($h) }
    [void][DshJobPause]::CloseHandle($h); $ok++
  }
}
Write-Output "$Action $ok/$($set.Count) processes"
exit 0
