# pin-cores.ps1 —— 把编译进程限制在指定数量的核心上（给用户留出机器）
# ------------------------------------------------------------------
# 背景：MSBuild 默认 /m 用满所有核心，编译时整机 100% 卡死。
# 做法：不改进程启动方式，而是**持续把新出现的编译进程绑到前 N 个逻辑核**，
#       因为编译器会不断派生新的 cl.exe，绑一次不够。
#
# 用法：
#   pwsh -NoProfile -File pin-cores.ps1 -Cores 6 -Minutes 240
#   -Cores 6 表示只用前 6 个逻辑处理器（本机 12 线程 ⇒ 留 6 个给用户）

param(
    [int]$Cores = 6,
    [int]$Minutes = 240
)

$log = Join-Path $env:TEMP 'pin-cores.log'
"START $(Get-Date -Format 'HH:mm:ss') cores=$Cores minutes=$Minutes" | Out-File $log -Encoding utf8 -Append

# 前 N 个逻辑核的亲和性掩码
$mask = [int64]([math]::Pow(2, $Cores) - 1)
$targets = @('msbuild', 'cl', 'cmake', 'ninja', 'link', 'link.exe')
$deadline = (Get-Date).AddMinutes($Minutes)
$pinnedTotal = 0

while ((Get-Date) -lt $deadline) {
    foreach ($name in $targets) {
        foreach ($p in (Get-Process -Name $name -ErrorAction SilentlyContinue)) {
            try {
                if ([int64]$p.ProcessorAffinity -ne $mask) {
                    $p.ProcessorAffinity = [IntPtr]$mask
                    $p.PriorityClass = 'BelowNormal'
                    $pinnedTotal++
                }
            } catch { }
        }
    }
    Start-Sleep -Seconds 5
}
"STOP $(Get-Date -Format 'HH:mm:ss') pinned=$pinnedTotal" | Out-File $log -Encoding utf8 -Append
