$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\Chen\Desktop\Pico\PicoPhone'

$br = Join-Path $env:TEMP 'br2'
$seven = 'C:\Program Files\7-Zip\7z.exe'
$sfx = 'C:\Program Files\7-Zip\7z.sfx'
New-Item -ItemType Directory -Force -Path $br | Out-Null

function Pack($name, $ref) {
  $existing = Get-ChildItem $br -Filter "Phone-$name.exe" -ErrorAction SilentlyContinue
  if ($existing) { Write-Host "skip $name (已存在)"; return }
  $tar = Join-Path $br "$name.tar"
  & git archive --format=tar -o $tar $ref
  if (-not (Test-Path $tar)) { Write-Host "FAIL archive $name"; return }
  $out = Join-Path $br "Phone-$name.exe"
  & $seven a -t7z -mx=3 -sfx"$sfx" -v75m -y $out $tar | Out-Null
  Remove-Item $tar -Force
  $sz = (Get-ChildItem $br -Filter "Phone-$name*" | Measure-Object Length -Sum).Sum / 1MB
  Write-Host ("packed {0} => {1:N1}MB" -f $name, $sz)
}

Pack 'rain-2026-12-05' 'gh/rain-2026-12-05'
Pack 'rain-2026-12-05-plugins' 'gh/rain-2026-12-05-plugins'
Pack 'main' 'gh/main'
Pack 'deepseek_bunch' 'gh/deepseek_bunch'

# 组装 backup 分支内容
$stage = Join-Path $env:TEMP 'backup-stage'
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $stage | Out-Null
Get-ChildItem $br -File | Copy-Item -Destination $stage -Force

$index = @()
$index += '# 云端备份索引（2026-12-05 整理）'
$index += ''
$index += '每个分支压成 **7z 自解压包**（分卷 75MB，低于 GitHub 100MB 单文件上限）。'
$index += '用法：把同一前缀的全部文件放在同一目录，双击 `.exe` 解压即可（分卷缺一不可）。'
$index += ''
$index += '| 备份名 | 来源分支 | 分卷数 | 说明 |'
$index += '|---|---|---|---|'
foreach ($n in @('rain-2026-12-05', 'rain-2026-12-05-plugins', 'main', 'deepseek_bunch')) {
  $files = Get-ChildItem $br -Filter "Phone-$n*" -ErrorAction SilentlyContinue
  if (-not $files) { continue }
  $vols = ($files | Where-Object { $_.Name -match '\.7z\.\d{3}$' }).Count
  $mb = [math]::Round(($files | Measure-Object Length -Sum).Sum / 1MB, 1)
  $index += "| Phone-$n | $n | $vols | 共 $mb MB |"
}
$index += ''
$index += '生成时间：' + (Get-Date -Format 'yyyy-MM-dd HH:mm')
$index | Set-Content -LiteralPath (Join-Path $stage 'INDEX.md') -Encoding utf8

# 建孤儿分支并提交
& git worktree remove --force (Join-Path $env:TEMP 'bwt') 2>$null | Out-Null
& git worktree add --detach (Join-Path $env:TEMP 'bwt') 2>&1 | Out-Null
$wt = Join-Path $env:TEMP 'bwt'
Set-Location $wt
& git checkout --orphan backup-new 2>&1 | Out-Null
& git rm -rf . 2>&1 | Out-Null
Get-ChildItem $stage -File | Copy-Item -Destination $wt -Force
& git add -A
& git -c user.name='PicoMode' -c user.email='picomode@local' commit -m 'backup: 2026-12-05 云端备份整理 —— 四个分支压成 7z 自解压分卷 + INDEX' | Out-Null
Write-Host ('backup 分支文件数: ' + (Get-ChildItem $wt -File | Measure-Object).Count)
Get-ChildItem $wt -File | ForEach-Object { Write-Host ('  ' + $_.Name + '  ' + [math]::Round($_.Length/1MB,1) + 'MB') }
