<#
手稿入库：把微信/任意来源的新手稿图片，按统一规则归档。
用法：
  pwsh -File tools\manuscript_intake.ps1 -Source <图片目录或文件...> -Topic "任务流程插件"
  pwsh -File tools\manuscript_intake.ps1 -Source <...> -Topic "xxx" -Date 2026-12-02 -DryRun
规则：
  目标目录 = DeepSeekCode\docs\手稿\<日期>-<主题>\
  文件名   = NN-<原文件名去前缀>.jpg，NN 按拍摄/修改时间排序从 01 起
  幂等：同名同大小已存在则跳过
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string[]]$Source,
    [Parameter(Mandatory = $true)][string]$Topic,
    [string]$Date,
    [string]$Root = (Split-Path $PSScriptRoot -Parent),
    [switch]$DryRun
)

if (-not $Date) { $Date = (Get-Date).ToString('yyyy-MM-dd') }

$safeTopic = ($Topic -replace '[\\/:*?"<>|]', '-')
$dest = Join-Path $Root ("DeepSeekCode\docs\手稿\{0}-{1}" -f $Date, $safeTopic)
if (-not (Test-Path $dest)) {
    if ($DryRun) { Write-Host "[DryRun] 将创建 $dest" } else { New-Item -ItemType Directory -Force -Path $dest | Out-Null }
}

$files = @()
foreach ($s in $Source) {
    if (Test-Path $s -PathType Container) {
        $files += Get-ChildItem $s -File -Include *.jpg,*.jpeg,*.png,*.bmp -ErrorAction SilentlyContinue
    } elseif (Test-Path $s) {
        $files += Get-Item $s
    } else {
        Write-Host "跳过（不存在）: $s" -ForegroundColor DarkYellow
    }
}
$files = $files | Sort-Object LastWriteTime | Select-Object -Unique
if (-not $files) { Write-Host "没有可入库的图片" -ForegroundColor Red; exit 1 }

$n = 0
$added = 0
foreach ($f in $files) {
    $n++
    $base = $f.BaseName -replace '^mx[0-9a-z]+-', '' -replace '-image-\d{4}-\d{2}-\d{2}T[\d-]+Z$', ''
    $name = ('{0:d2}-{1}{2}' -f $n, $base, $f.Extension.ToLower())
    $target = Join-Path $dest $name
    if ((Test-Path $target) -and ((Get-Item $target).Length -eq $f.Length)) {
        Write-Host "已存在，跳过: $name"
        continue
    }
    if ($DryRun) {
        Write-Host "[DryRun] $($f.Name) -> $name"
    } else {
        Copy-Item $f.FullName $target -Force
        Write-Host "入库: $name"
    }
    $added++
}

Write-Host ""
Write-Host ("目录: " + $dest) -ForegroundColor Cyan
Write-Host ("新增: " + $added + " / 共 " + $n + " 张")
if (-not $DryRun) {
    Write-Host "下一步：在目标目录建 转写.md（见 docs\手稿\README.md 模板）" -ForegroundColor Cyan
}
