#requires -Version 5.1
<#
  pack-profile2.ps1 —— 用 pnpm 在临时目录里**真正装一遍** profile 依赖，再 tar 成离线种子。
  为什么不用 pack-profile.ps1 的复制法：profile 的 node_modules 只有 21 MB，
  包实体都在 pnpm store 里（复制只拿到了链接），到新机器就断。

  用法: pwsh -File build\pack-profile2.ps1 [-Source <profile 目录>] [-Offline]
  产物: payloads\dsh-profile.zip（node_modules 为真实文件）
#>
[CmdletBinding()]
param(
  [string]$Root = (Split-Path -Parent $PSScriptRoot),
  [string]$Source = 'C:\固态盘秘钥\.dsh\profiles\web',
  [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$Payloads = Join-Path $Root 'payloads'
$LockFile = Join-Path $Payloads 'manifest.lock.json'
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$stage = Join-Path $env:TEMP 'dshprof_install'
function Log($m) { Write-Host ('[pack-profile2] ' + $m) -ForegroundColor Cyan }
function Hash($f) { (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() }

if (-not (Test-Path $Source)) { throw ('找不到源 profile: ' + $Source) }
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $stage | Out-Null

# 1) 只拷"元数据"文件（不拷 node_modules）
foreach ($f in @('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'cordis.yml', 'cordis.patch.yml')) {
  $src = Join-Path $Source $f
  if (Test-Path $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $stage $f) -Force }
}
Log '已拷入元数据文件'

# 2) 去掉 link: 依赖与对应 bundles
$pjPath = Join-Path $stage 'package.json'
$pj = Get-Content $pjPath -Raw -Encoding UTF8 | ConvertFrom-Json
$linkDeps = @($pj.dependencies.PSObject.Properties | Where-Object { $_.Value -like 'link:*' } | ForEach-Object { $_.Name })
foreach ($d in $linkDeps) { $pj.dependencies.PSObject.Properties.Remove($d) }
$dropBundles = @($pj.dsh.profile.bundles | Where-Object { $_ -match '^@local/' -or $_ -eq 'dsh-picophone' })
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles | Where-Object { $dropBundles -notcontains $_ })
($pj | ConvertTo-Json -Depth 12) | Set-Content -LiteralPath $pjPath -Encoding UTF8
Log ('去掉 link 依赖: ' + (($linkDeps) -join ', '))

# 3) pnpm install（优先离线，失败再联网）
$pnpmArgs = @('install', '--ignore-scripts', '--no-frozen-lockfile')
if ($Offline) { $pnpmArgs += '--offline' } else { $pnpmArgs += '--prefer-offline' }
Log ('pnpm ' + ($pnpmArgs -join ' ') + '  (' + $stage + ')')
$logFile = Join-Path $env:TEMP 'pnpm_profile_install.log'
Remove-Item $logFile -Force -ErrorAction SilentlyContinue
$p = Start-Process -FilePath 'pnpm.cmd' -ArgumentList $pnpmArgs -WorkingDirectory $stage -RedirectStandardOutput $logFile -RedirectStandardError ($logFile + '.err') -NoNewWindow -Wait -PassThru
Log ('  exit=' + $p.ExitCode)
Get-Content $logFile -ErrorAction SilentlyContinue | Select-Object -Last 6 | ForEach-Object { '    ' + $_ }
Get-Content ($logFile + '.err') -ErrorAction SilentlyContinue | Select-Object -Last 4 | ForEach-Object { '    ! ' + $_ }
if ($p.ExitCode -ne 0) {
  if (-not $Offline) { throw ('pnpm install 失败 exit=' + $p.ExitCode) }
  Log '离线安装失败，按设计继续（种子里没有 node_modules，目标机首次 dsh 会自行解析）'
}

$sz = (Get-ChildItem $stage -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum)
Log ('  stage 体积 ' + [math]::Round($sz.Sum / 1MB, 1) + ' MB / ' + $sz.Count + ' 文件')

# 4) tar
$zip = Join-Path $Payloads 'dsh-profile.zip'
Remove-Item $zip -Force -ErrorAction SilentlyContinue
Log 'tar 打包 dsh-profile.zip …'
$sw = [Diagnostics.Stopwatch]::StartNew()
& $Tar -a -c -f $zip -C $stage '.'
if ($LASTEXITCODE -ne 0) { throw ('tar 失败 exit=' + $LASTEXITCODE) }
$sw.Stop()
Log ('  完成 ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB  ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')

# 5) lock
$doc = $null
if (Test-Path $LockFile) { $doc = Get-Content $LockFile -Raw -Encoding UTF8 | ConvertFrom-Json }
if (-not $doc) { $doc = [pscustomobject]@{ schema = 1; generatedAt = (Get-Date).ToString('s'); generatedOn = $env:COMPUTERNAME; payloads = @() } }
$list = @($doc.payloads | Where-Object { $_.id -ne 'dsh-profile' })
$list += [pscustomobject][ordered]@{
  id = 'dsh-profile'; title = 'DSH web profile（pnpm 实装，离线可用）'; kind = 'file'; version = 'seed'
  file = 'payloads\dsh-profile.zip'; sha256 = (Hash $zip); bytes = (Get-Item $zip).Length
  source = ('local+pnpm:' + $Source)
  install = [ordered]@{ type = 'zip-to'; target = '%DSH_HOME%\profiles\web' }
  verify = [ordered]@{ exe = 'dsh'; args = @('--version') }
}
$doc.payloads = $list
$doc.generatedAt = (Get-Date).ToString('s')
($doc | ConvertTo-Json -Depth 8) | Set-Content -LiteralPath $LockFile -Encoding UTF8
Log 'DONE'
