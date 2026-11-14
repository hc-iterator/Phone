# watch_host.ps1 —— 每 5 分钟记录一次云主机状态，用来验证 Pico 保活是否真的有效
# 输出：DeepSeekCode\debug_logs\host_keepalive_watch.log（每行一条，带时间戳）

$ErrorActionPreference = 'Continue'
$repo = 'C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode'
$logDir = Join-Path $repo 'debug_logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'host_keepalive_watch.log'

$team = 'c51cdcb3-082d-48d8-b1fa-e7b674191cdc'

function Get-Token {
    $lf = Get-ChildItem (Join-Path $env:APPDATA 'ClawsGO') -Recurse -Filter '*.log' -ErrorAction SilentlyContinue |
          Where-Object { $_.DirectoryName -match 'leveldb' } |
          Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
    if (-not $lf) { return $null }
    $fs = [System.IO.File]::Open($lf, 'Open', 'Read', 'ReadWrite')
    $ms = New-Object System.IO.MemoryStream
    $fs.CopyTo($ms); $fs.Close()
    $text = [System.Text.Encoding]::ASCII.GetString($ms.ToArray())
    return [regex]::Match($text, 'clawsgo_token.{0,8}?([A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-+/=]{20,})').Groups[1].Value
}

Add-Content -LiteralPath $log -Value ("# 开始监控 " + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))

while ($true) {
    $now = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    try {
        $tok = Get-Token
        if (-not $tok) { Add-Content -LiteralPath $log -Value "$now  无法读取 token"; }
        else {
            $body = @{ data = @{ hostId = $team } } | ConvertTo-Json -Compress
            $r = Invoke-RestMethod -Uri 'https://api.clawsgo.cn/api/getHostStatus' -Method Post -TimeoutSec 30 `
                 -Headers @{ Authorization = "Bearer $tok"; 'x-team-id' = $team } `
                 -ContentType 'application/json' -Body $body
            $s = $r.data.status
            $n = if ($s.samples) { $s.samples.Count } else { 0 }
            $last = if ($n -gt 0) { $s.samples[-1].time } else { '无采样' }
            $cpu = if ($n -gt 0) { [math]::Round($s.samples[-1].cpuPct * 100, 1) } else { 0 }
            Add-Content -LiteralPath $log -Value "$now  采样=$n  最新=$last  cpu=${cpu}%"
        }
    } catch {
        Add-Content -LiteralPath $log -Value "$now  查询失败: " + $_.Exception.Message.Substring(0, [Math]::Min(60, $_.Exception.Message.Length))
    }
    Start-Sleep -Seconds 300
}
