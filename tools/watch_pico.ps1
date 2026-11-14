# watch_pico.ps1 —— 定期读 Pico 串口并记录，形成保活时间线
# 用法：pwsh -File watch_pico.ps1 [-Port COM18] [-IntervalSec 300]
param(
    [string]$Port = 'COM18',
    [int]$IntervalSec = 300
)

$repo = 'C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode'
$log  = Join-Path $repo 'debug_logs\pico_keepalive_watch.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
$serial = Join-Path $repo 'tools\serial.ps1'

Add-Content -LiteralPath $log -Value ('# 监控开始 ' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' 端口=' + $Port)

while ($true) {
    $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    try {
        $out = & pwsh -NoProfile -File $serial -Port $Port -Seconds 18 2>&1 | Out-String
        $lines = $out -split "`r?`n" | Where-Object { $_ -match '\[(tls|tcp|recv|dns|openHostView|wifi|run)\]' }
        if ($lines.Count -gt 0) {
            foreach ($l in $lines) { Add-Content -LiteralPath $log -Value ($stamp + '  ' + $l.Trim()) }
            Add-Content -LiteralPath $log -Value ($stamp + '  --- 本轮捕获 ' + $lines.Count + ' 行 ---')
        } else {
            Add-Content -LiteralPath $log -Value ($stamp + '  (18 秒内无保活输出)')
        }
    } catch {
        Add-Content -LiteralPath $log -Value ($stamp + '  读取失败: ' + $_.Exception.Message.Substring(0, [Math]::Min(60, $_.Exception.Message.Length)))
    }
    Start-Sleep -Seconds $IntervalSec
}
