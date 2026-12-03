<#
抓取钉钉最近收到的一张图，复制到桌面（可选：直接打印）。
思路：不点界面，直接读钉钉的本地缓存 resource_cache。

用法：
  pwsh -File tools\dingtalk-image.ps1                    # 列出最近 5 张
  pwsh -File tools\dingtalk-image.ps1 -Latest -CopyToDesktop
  pwsh -File tools\dingtalk-image.ps1 -Minutes 30 -Latest -CopyToDesktop -Print
  pwsh -File tools\dingtalk-image.ps1 -Name "备忘" -Minutes 120 -Latest -CopyToDesktop
#>
[CmdletBinding()]
param(
    [int]$Minutes = 60,
    [switch]$Latest,
    [switch]$CopyToDesktop,
    [switch]$Print,
    [string]$Name,
    [string]$Dest = "$env:USERPROFILE\Desktop"
)

$cache = Join-Path $env:APPDATA 'DingTalk'
if (-not (Test-Path $cache)) { Write-Host "找不到钉钉缓存目录: $cache" -ForegroundColor Red; exit 1 }

$cut = (Get-Date).AddMinutes(-$Minutes)
$files = Get-ChildItem $cache -Recurse -File -Include *.jpg,*.jpeg,*.png -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -gt $cut -and $_.Length -gt 30KB } |
    Sort-Object LastWriteTime -Descending

if (-not $files) { Write-Host "最近 $Minutes 分钟没有新图片" -ForegroundColor Yellow; exit 1 }

if (-not $Latest) {
    Write-Host ("最近 {0} 分钟共 {1} 张：" -f $Minutes, $files.Count) -ForegroundColor Cyan
    $files | Select-Object -First 5 | ForEach-Object {
        Write-Host ("  {0}  {1,6} KB  {2}" -f $_.LastWriteTime.ToString('HH:mm:ss'), [int]($_.Length/1KB), $_.FullName)
    }
    Write-Host "加 -Latest -CopyToDesktop 即可取最近一张放到桌面" -ForegroundColor Cyan
    exit 0
}

$pick = $files | Select-Object -First 1
$base = if ($Name) { $Name } else { $pick.LastWriteTime.ToString('MMdd-HHmm') + '-钉钉图' }
$out = Join-Path $Dest ($base + $pick.Extension.ToLower())

if ($CopyToDesktop) {
    Copy-Item $pick.FullName $out -Force
    Write-Host ("已复制到桌面: " + $out) -ForegroundColor Green
    Write-Host ("大小: {0} KB  拍摄时间: {1}" -f [int]($pick.Length/1KB), $pick.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))
} else {
    Write-Host ("最近一张: " + $pick.FullName)
}

if ($Print) {
    $target = if ($CopyToDesktop) { $out } else { $pick.FullName }
    Start-Process -FilePath $target -Verb Print
    Write-Host "已发送打印" -ForegroundColor Green
}
