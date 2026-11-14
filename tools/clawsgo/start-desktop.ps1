# 一键打开云主机桌面（800×600）
# 做三件事：确保 clawscreen 服务在跑 → 等它就绪 → 用 Edge 应用模式开 800×600 窗口
$ErrorActionPreference = 'Stop'
$server = 'C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\tools\clawsgo\viewer\clawscreen.mjs'
$port = 8713

$running = Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'clawscreen' }
if (-not $running) {
  Start-Process -FilePath 'node' -ArgumentList $server -WindowStyle Hidden
  Write-Host '服务未运行，已启动 clawscreen'
} else {
  Write-Host ('服务已在运行 pid=' + ($running | Select-Object -First 1).Id)
}

for ($i = 0; $i -lt 20; $i++) {
  try { $r = Invoke-WebRequest "http://127.0.0.1:$port/" -TimeoutSec 5 -UseBasicParsing; if ($r.StatusCode -eq 200) { break } } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $r -or $r.StatusCode -ne 200) { Write-Host '服务没起来，检查 openHostView 是否失败'; exit 1 }

$edge = @(
  'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
  'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { Write-Host ('没有 Edge，浏览器手动打开 http://127.0.0.1:' + $port + '/'); exit 0 }

Start-Process $edge -ArgumentList @(
  "--app=http://127.0.0.1:$port/",
  '--window-size=1296,940',
  '--user-data-dir=' + (Join-Path C:\Users\Chen\AppData\Local\Temp 'edge-claws'),
  '--force-device-scale-factor=1',
  '--disable-features=CalculateNativeWinOcclusion',
  '--window-position=320,140'
)
Write-Host '已打开 800×600 桌面窗口'



