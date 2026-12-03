# run_plugin_tests.ps1 —— 统一跑所有插件的自测，输出一张表
# 用法：
#   pwsh -File tools\run_plugin_tests.ps1            # 跑全部
#   pwsh -File tools\run_plugin_tests.ps1 -Only dsh-task-memory,dsh-restart
#   pwsh -File tools\run_plugin_tests.ps1 -TimeoutSec 90
# 退出码：0 = 全过；1 = 有失败；2 = 有用例超时

[CmdletBinding()]
param(
    [string[]]$Only,
    [int]$TimeoutSec = 60,
    [string]$PluginRoot = (Split-Path $PSScriptRoot -Parent)
)

$repo = Join-Path $PluginRoot 'dsh-plugins'
if (-not (Test-Path $repo)) { Write-Host "找不到插件目录: $repo" -ForegroundColor Red; exit 1 }

$plugins = Get-ChildItem $repo -Directory -Filter 'dsh-*' | Sort-Object Name
if ($Only) { $plugins = $plugins | Where-Object { $Only -contains $_.Name } }

$rows = @()
$failCount = 0
$timeoutCount = 0

foreach ($p in $plugins) {
    $tests = @()
    foreach ($dir in @('test', '.')) {
        $d = Join-Path $p.FullName $dir
        if (Test-Path $d) {
            $tests += Get-ChildItem $d -File -Filter '*.test.mjs' -ErrorAction SilentlyContinue
            $tests += Get-ChildItem $d -File -Filter '*selftest*.mjs' -ErrorAction SilentlyContinue
        }
    }
    $tests = $tests | Sort-Object FullName -Unique

    if ($tests.Count -eq 0) {
        $rows += [pscustomobject]@{ 插件 = $p.Name; 用例 = 0; 通过 = '-'; 耗时 = '-'; 状态 = '无自测' }
        continue
    }

    $sw = [Diagnostics.Stopwatch]::StartNew()
    $out = ''
    $code = 0
    $timedOut = $false
    foreach ($t in $tests) {
        $job = Start-Job -ScriptBlock { param($f) & node $f 2>&1 } -ArgumentList $t.FullName
        if (-not (Wait-Job $job -Timeout $TimeoutSec)) {
            Stop-Job $job -ErrorAction SilentlyContinue
            $timedOut = $true
            $out += "[超时] " + $t.Name + "`n"
            continue
        }
        $r = Receive-Job $job
        Remove-Job $job -Force -ErrorAction SilentlyContinue
        $out += ($r -join "`n") + "`n"
        if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne $null) { $code = 1 }
    }
    $sw.Stop()

    # 从输出里抠 “N/M 通过” 或 “N/M” 或 “passed N”；若测试用 "RESULT: ALL PASS"，
    # 则用 ✓ 的条数当通过数（这类 smoke 测试每条断言打一个 ✓）
    $m = [regex]::Matches($out, '(\d+)\s*[/／]\s*(\d+)')
    $passed = '-'; $total = $tests.Count
    $allPass = $out -match 'ALL\s+PASS' -or $out -match '全部通过'
    if ($m.Count -gt 0) {
        $last = $m[$m.Count - 1]; $passed = $last.Groups[1].Value; $total = [int]$last.Groups[2].Value
    } elseif ($allPass) {
        $checks = ([regex]::Matches($out, '✓')).Count
        if ($checks -gt 0) { $passed = $checks; $total = $checks }
    }
    $isFullPass = ($m.Count -gt 0 -and [int]$passed -eq [int]$total) -or ($allPass -and $passed -ne '-')

    # 兜底：这些 smoke 测试直接跑 exit=0 就算通过（部分环境输出编码不同，抠不到中文标记）
    if (-not $timedOut -and -not $isFullPass -and $m.Count -eq 0 -and $code -eq 0) { $isFullPass = $true; $passed = 'ok'; $total = 'ok' }
    $status = if ($timedOut) { '超时' } elseif ($isFullPass) { '通过' } elseif ($m.Count -gt 0) { '失败' } else { '无汇总' }
    if ($status -eq '失败' -or $status -eq '超时' -or $status -eq '无汇总') { $failCount++ }
    if ($timedOut) { $timeoutCount++ }

    $rows += [pscustomobject]@{
        插件 = $p.Name
        用例 = $total
        通过 = $passed
        耗时 = ([math]::Round($sw.Elapsed.TotalSeconds,1).ToString() + 's')
        状态 = $status
    }
}

$rows | Format-Table -AutoSize | Out-String -Width 120 | Write-Host

$withTests = ($rows | Where-Object { $_.用例 -ne 0 }).Count
$okCount = ($rows | Where-Object { $_.状态 -eq '通过' }).Count
Write-Host ("合计: " + $rows.Count + " 个插件，有自测 " + $withTests + " 个，通过 " + $okCount + " 个，异常 " + $failCount + " 个") -ForegroundColor Cyan

if ($timeoutCount -gt 0) { exit 2 } elseif ($failCount -gt 0) { exit 1 } else { exit 0 }
