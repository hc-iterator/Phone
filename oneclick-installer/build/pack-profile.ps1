#requires -Version 5.1
<#
  pack-profile.ps1 —— 生成「离线可用」的 DSH profile 种子。
  为什么不直接 tar 原 profile：它的 node_modules 里全是指向 pnpm store 的链接（20 MB），
  到新机器就断；另外 @local/* 与 dsh-picophone 是 link: 指向本仓库，新机器同样不存在。
  做法：robocopy /E（会跟随链接把真实文件拷出来）→ 去掉 link: 依赖与其 bundles → tar。

  用法: pwsh -File build\pack-profile.ps1 [-Source <profile 目录>]
  产物: payloads\dsh-profile.zip
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string]$Source = 'C:\固态盘秘钥\.dsh\profiles\web'
)
$ErrorActionPreference = 'Stop'
$Payloads = Join-Path $Root 'payloads'
$LockFile = Join-Path $Payloads 'manifest.lock.json'
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$stage = Join-Path $env:TEMP 'dshprof_stage'
function Log($m) { Write-Host ('[pack-profile] ' + $m) -ForegroundColor Cyan }
function Hash($f) { (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() }

if (-not (Test-Path $Source)) { throw ('找不到源 profile: ' + $Source) }
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $stage | Out-Null

Log 'robocopy 跟随链接复制（把 node_modules 实体化）…'
$p = Start-Process -FilePath 'robocopy.exe' -ArgumentList @($Source, $stage, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1') -NoNewWindow -Wait -PassThru
if ($p.ExitCode -ge 8) { throw ('robocopy 失败 exit=' + $p.ExitCode) }
$sz = (Get-ChildItem $stage -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum)
Log ('  实体化后 ' + [math]::Round($sz.Sum / 1MB, 1) + ' MB / ' + $sz.Count + ' 文件')

# 去掉 link: 依赖 & 对应 bundles（新机器上不存在那些路径）
$pjPath = Join-Path $stage 'package.json'
$pj = Get-Content $pjPath -Raw -Encoding UTF8 | ConvertFrom-Json
$linkDeps = @($pj.dependencies.PSObject.Properties | Where-Object { $_.Value -like 'link:*' } | ForEach-Object { $_.Name })
foreach ($d in $linkDeps) { $pj.dependencies.PSObject.Properties.Remove($d) }
$dropBundles = @($pj.dsh.profile.bundles | Where-Object { $_ -match '^@local/' -or $_ -eq 'dsh-picophone' })
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles | Where-Object { $dropBundles -notcontains $_ })
($pj | ConvertTo-Json -Depth 12) | Set-Content -LiteralPath $pjPath -Encoding UTF8
Log ('  去掉了 link 依赖: ' + (($linkDeps) -join ', '))
Log ('  去掉了 bundles : ' + (($dropBundles) -join ', '))

# 清掉链接残留（node_modules 里指向不存在的 @local/*）
$localNs = Join-Path $stage 'node_modules\@local'
if (Test-Path $localNs) { Remove-Item $localNs -Recurse -Force -ErrorAction SilentlyContinue; Log '  删除 node_modules\@local' }

$zip = Join-Path $Payloads 'dsh-profile.zip'
Remove-Item $zip -Force -ErrorAction SilentlyContinue
Log 'tar 打包 dsh-profile.zip …'
$sw = [Diagnostics.Stopwatch]::StartNew()
& $Tar -a -c -f $zip -C $stage '.'
if ($LASTEXITCODE -ne 0) { throw ('tar 失败 exit=' + $LASTEXITCODE) }
$sw.Stop()
Log ('  完成 ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue

$doc = $null
if (Test-Path $LockFile) { $doc = Get-Content $LockFile -Raw -Encoding UTF8 | ConvertFrom-Json }
if (-not $doc) { $doc = [pscustomobject]@{ schema = 1; generatedAt = (Get-Date).ToString('s'); generatedOn = $env:COMPUTERNAME; payloads = @() } }
$list = @($doc.payloads | Where-Object { $_.id -ne 'dsh-profile' })
$list += [pscustomobject][ordered]@{
  id = 'dsh-profile'; title = 'DSH web profile（离线可用，node_modules 已实体化）'; kind = 'file'; version = 'seed'
  file = 'payloads\dsh-profile.zip'; sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
  source = ('local:' + $Source)
  install = [ordered]@{ type = 'zip-to'; target = '%DSH_HOME%\profiles\web' }
  verify = [ordered]@{ exe = 'dsh'; args = @('--version') }
}
$doc.payloads = $list
$doc.generatedAt = (Get-Date).ToString('s')
($doc | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $LockFile -Encoding UTF8
Log 'DONE'
