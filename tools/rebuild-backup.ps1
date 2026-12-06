$ErrorActionPreference = 'Continue'
Set-Location 'C:\Users\Chen\Desktop\Pico\PicoPhone'

$tok = (Get-Content "$env:USERPROFILE\.picomode\github-token" -Raw).Trim()
$url = "https://hc-iterator:$tok@github.com/hc-iterator/Phone.git"
$env:GIT_TERMINAL_PROMPT = '0'
$seven = 'C:\Program Files\7-Zip\7z.exe'
$sfx = 'C:\Program Files\7-Zip\7z.sfx'
$br = Join-Path $env:TEMP 'br4'
New-Item -ItemType Directory -Force -Path $br | Out-Null

& git fetch $url '+refs/heads/*:refs/remotes/gh/*' --prune 2>&1 | Out-Null

function Pack7z($src, $name) {
  $out = Join-Path $br ("Phone-" + $name + ".exe")
  & $seven a -t7z -mx=3 -sfx"$sfx" -v75m -y $out $src 2>&1 | Out-Null
  Remove-Item $src -Force -ErrorAction SilentlyContinue
  $sz = (Get-ChildItem $br -Filter ("Phone-" + $name + "*") | Measure-Object Length -Sum).Sum / 1MB
  Write-Host ("packed {0} => {1:N1}MB" -f $name, $sz)
}

# ── 全量：main 与 dsh-plugins（两个独立树，互不重复）
foreach ($t in @(@{ n = 'main'; r = 'gh/main' }, @{ n = 'dsh-plugins'; r = 'gh/dsh-plugins' })) {
  if (Test-Path (Join-Path $br ("Phone-" + $t.n + ".exe"))) { continue }
  $tar = Join-Path $br ($t.n + '.tar')
  & git archive --format=tar -o $tar $t.r 2>&1 | Out-Null
  Pack7z $tar $t.n
}

# ── 增量：只存"不在基线里的提交"（git bundle 天生去重）
$bundles = @(
  @{ n = 'deepseek_bunch';           r = 'gh/deepseek_bunch';           base = 'refs/remotes/gh/main' },
  @{ n = 'rain-2026-12-05';          r = 'gh/rain-2026-12-05';          base = 'refs/remotes/gh/main' },
  @{ n = 'rain-2026-12-05-plugins';  r = 'gh/rain-2026-12-05-plugins';  base = 'refs/remotes/gh/dsh-plugins' }
)
foreach ($b in $bundles) {
  if (Test-Path (Join-Path $br ("Phone-" + $b.n + ".exe"))) { continue }
  $bundle = Join-Path $br ($b.n + '.bundle')
  & git bundle create $bundle "$($b.r)" --not $($b.base) 2>&1 | Out-Null
  if (-not (Test-Path $bundle)) { Write-Host "FAIL bundle $($b.n)"; continue }
  Pack7z $bundle $b.n
}

# ── INDEX
$idx = @('# 云端备份索引（2026-12-06 统一整理）', '',
  '**去重规则**：`main` 与 `dsh-plugins` 各存**全量**（两棵独立树）；',
  '其余分支只存**增量 git bundle**（相对基线分支，天生去重，几十倍小于全量）。', '',
  '## 怎么还原', '',
  '1. `Phone-main.exe` 解压 → 得到主仓库树（恢复 `main` 分支内容）',
  '2. `Phone-dsh-plugins.exe` 解压 → 插件仓库树（独立仓库）',
  '3. 增量包：先 `git clone` 得到基线仓库，再 `git fetch <解压出来的>.bundle "<分支名>"`', '',
  '| 备份 | 类型 | 基线 | 大小 |', '|---|---|---|---|')
$rows = @(
  @{ n = 'main';                 t = '全量'; b = '—' },
  @{ n = 'dsh-plugins';          t = '全量'; b = '—' },
  @{ n = 'deepseek_bunch';       t = '增量 bundle'; b = 'main' },
  @{ n = 'rain-2026-12-05';      t = '增量 bundle'; b = 'main' },
  @{ n = 'rain-2026-12-05-plugins'; t = '增量 bundle'; b = 'dsh-plugins' }
)
foreach ($r in $rows) {
  $files = Get-ChildItem $br -Filter ("Phone-" + $r.n + "*") -ErrorAction SilentlyContinue
  if (-not $files) { continue }
  $mb = [math]::Round(($files | Measure-Object Length -Sum).Sum / 1MB, 1)
  $idx += "| Phone-$($r.n) | $($r.t) | $($r.b) | $mb MB |"
}
$idx += ''
$idx += ('生成时间：' + (Get-Date -Format 'yyyy-MM-dd HH:mm'))
$idx | Set-Content -LiteralPath (Join-Path $br 'INDEX.md') -Encoding utf8

# ── 推 backup
$wt = Join-Path $env:TEMP 'bwt4'
if (Test-Path $wt) { & git worktree remove --force $wt 2>&1 | Out-Null }
& git worktree add --detach $wt 2>&1 | Out-Null
Push-Location $wt
& git checkout --orphan backup-20261206b 2>&1 | Out-Null
& git rm -rf . 2>&1 | Out-Null
Get-ChildItem $br -File | Copy-Item -Destination $wt -Force
& git add -A
& git -c user.name='PicoMode' -c user.email='picomode@local' commit -m 'backup: 2026-12-06 去重整理（main/dsh-plugins 全量；其余仅增量 bundle）+ INDEX' 2>&1 | Out-Null
Write-Host ("backup files: " + (Get-ChildItem $wt -File | Measure-Object).Count)
& git push --force $url 'HEAD:refs/heads/backup' 2>&1 | ForEach-Object { $_ -replace [regex]::Escape($tok), '***' } | Select-Object -Last 3 | ForEach-Object { Write-Host $_ }
Pop-Location
