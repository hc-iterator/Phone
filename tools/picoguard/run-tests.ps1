# run-tests.ps1 —— 一条命令跑完 picoguard 的无硬件用例
#   用法： powershell -ExecutionPolicy Bypass -File .\run-tests.ps1
#
# 为什么这样测：台架上没有板子，所以用 fake_pico.mjs 冒充串口对端（TCP 回环），
# 让"心跳 / ACK / 掉线 / 重连 / BYE / 日志滚动"整条状态机真跑一遍。
# 真串口那一段只能等接线后再验（见 README「待板子验证」）。
#
# 注意：本机沙箱禁止通过管道捕获子进程输出，因此所有子进程一律用
# Start-Process + 重定向到文件，不要写 $x = & something。
$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
$exe = Join-Path $root 'bin\picoguard.exe'
$fakeScript = Join-Path $root 'fake_pico.mjs'

# ---------- 工具函数 ----------

$script:Pass = 0
$script:Fail = 0
$script:LiveProcs = New-Object System.Collections.ArrayList
$script:CaseDir = ''

function Assert-True {
    param([bool]$Cond, [string]$Msg)
    if (-not $Cond) { throw $Msg }
}

function Get-FreePort {
    $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $l.Start()
    $p = $l.LocalEndpoint.Port
    $l.Stop()
    return $p
}

function New-TestDir {
    param([string]$Name)
    $d = Join-Path $env:TEMP ("picoguard-test-" + $Name)
    Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $d | Out-Null
    return $d
}

function Track-Proc {
    param($Proc)
    [void]$script:LiveProcs.Add($Proc)
    return $Proc
}

# 忽略 stdout/stderr：这里只关心退出状态和落盘的文件，避免管道被沙箱拦
function Start-Quiet {
    param([string]$File, [string[]]$ArgList, [string]$Dir, [string]$Tag)
    return Start-Process -FilePath $File -ArgumentList $ArgList -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $Dir ($Tag + '.out.txt')) `
        -RedirectStandardError (Join-Path $Dir ($Tag + '.err.txt'))
}

function Start-FakePico {
    param([string]$Dir, [int]$Port, [string]$Scenario, [string[]]$Extra = @(), [int]$DurationMs = 20000)
    $transcript = Join-Path $Dir 'transcript.json'
    $ready = Join-Path $Dir 'fake.ready'
    $argList = @($fakeScript, '--port', $Port, '--scenario', $Scenario,
        '--transcript', $transcript, '--ready', $ready, '--duration', $DurationMs) + $Extra
    $p = Track-Proc (Start-Quiet -File $nodeExe -ArgList $argList -Dir $Dir -Tag 'fake')
    # 等假 Pico 真的在监听
    for ($i = 0; $i -lt 120; $i++) {
        if (Test-Path $ready) { break }
        Start-Sleep -Milliseconds 50
    }
    if (-not (Test-Path $ready)) { throw '假 Pico 15 秒内没起来（端口被占？）' }
    return [pscustomobject]@{ Proc = $p; Transcript = $transcript }
}

function Start-Guard {
    param([string]$Dir, [string[]]$ArgList)
    $p = Track-Proc (Start-Quiet -File $exe -ArgList $ArgList -Dir $Dir -Tag 'guard')
    return $p
}

function Wait-Guard {
    param($Proc, [int]$TimeoutMs = 20000)
    $exited = $Proc.WaitForExit($TimeoutMs)
    try { $Proc.Refresh() } catch { }
    return $exited
}

function Stop-Proc2 {
    param($Proc)
    if ($null -eq $Proc) { return }
    try {
        $Proc.Refresh()
        if (-not $Proc.HasExited) { Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue }
    } catch { }
}

function Read-Transcript {
    param([string]$Path)
    if (-not (Test-Path $Path)) { return $null }
    try { return (Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json) } catch { return $null }
}

function Get-LogLines {
    param([string]$Dir)
    $p = Join-Path $Dir 'log.txt'
    if (-not (Test-Path $p)) { return @() }
    return @(Get-Content -LiteralPath $p)
}

# 关键坑：PowerShell 的 Start-Process 一旦带 -RedirectStandardOutput，拿不到子进程 ExitCode
# （实测 $p.ExitCode 恒为空，无论是否 WaitForExit）。所以"是否正常退出"以进程自己
# 写进日志的 exit_code=0 为准——这反而是被测程序自己的断言，比外部退出码更硬。
function Assert-ExitOk {
    param([string]$Dir, [string]$Who)
    $log = Get-LogLines $Dir
    Assert-True (@($log | Where-Object { $_ -like '*exit_code=0*' }).Count -ge 1) ($Who + ' 没有正常退出（日志里找不到 exit_code=0）')
}

# 往一个可能正被别的进程读着的文件追加内容，同样要 FileShare.ReadWrite
function Write-SharedAppend {
    param([string]$Path, [string]$Text)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    $fs = [System.IO.FileStream]::new($Path, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
    try { $fs.Write($bytes, 0, $bytes.Length); $fs.Flush() } finally { $fs.Dispose() }
}
function Read-SharedText {
    param([string]$Path)
    if (-not (Test-Path $Path)) { return '' }
    $fs = [System.IO.FileStream]::new($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    $sr = [System.IO.StreamReader]::new($fs, [System.Text.Encoding]::UTF8)
    try { return $sr.ReadToEnd() } finally { $sr.Dispose() }
}

function Get-LogTime {
    param([string]$Line)
    $m = [regex]::Match($Line, '^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})')
    if (-not $m.Success) { return $null }
    return [datetime]::ParseExact($m.Groups[1].Value, 'yyyy-MM-dd HH:mm:ss.fff', $null)
}

function Invoke-Case {
    param([string]$Name, [scriptblock]$Body)
    Write-Host ''
    Write-Host ('=== ' + $Name) -ForegroundColor Cyan
    $script:CaseDir = ''
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        & $Body
        $sw.Stop()
        $script:Pass++
        Write-Host ('PASS  ' + $Name + '  (' + [int]$sw.Elapsed.TotalMilliseconds + ' ms)') -ForegroundColor Green
    } catch {
        $sw.Stop()
        $script:Fail++
        Write-Host ('FAIL  ' + $Name + '  (' + [int]$sw.Elapsed.TotalMilliseconds + ' ms)') -ForegroundColor Red
        Write-Host ('      原因：' + $_.Exception.Message) -ForegroundColor Red
        if ($script:CaseDir) { Write-Host ('      产物：' + $script:CaseDir) -ForegroundColor DarkGray }
    } finally {
        foreach ($p in $script:LiveProcs) { Stop-Proc2 $p }
        $script:LiveProcs.Clear()
    }
}

# ---------- 准备 ----------

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Write-Host '缺少 node，假 Pico 起不来' -ForegroundColor Red; exit 1 }
$nodeExe = $nodeCmd.Source

# 每次都编：源码改过还跑旧 exe 会得出假的 FAIL（第一版就吃过这个亏）
Write-Host '[tests] 先编译'
& (Join-Path $root 'build.ps1')
if (-not (Test-Path $exe)) { Write-Host '[tests] 编译失败' -ForegroundColor Red; exit 1 }

Write-Host ('[tests] 被测程序：' + $exe)
Write-Host ('[tests] 假 Pico   ：' + $fakeScript + '  (node ' + $nodeExe + ')')

# ---------- 用例 ----------

Invoke-Case '01 正常心跳 + ACK + 启动发 HELLO' {
    $dir = New-TestDir '01'; $script:CaseDir = $dir
    $port = Get-FreePort
    $fake = Start-FakePico -Dir $dir -Port $port -Scenario 'ack'
    $guard = Start-Guard -Dir $dir -ArgList @('--transport', 'tcp', '--tcp-port', $port,
        '--log-dir', $dir, '--interval', '1000', '--duration', '4200', '--verbose')

    Assert-True (Wait-Guard $guard 15000) '守护进程 15 秒内没有自行退出'
    Assert-ExitOk $dir '守护进程'
    Stop-Proc2 $fake.Proc
    Start-Sleep -Milliseconds 200

    $j = Read-Transcript $fake.Transcript
    Assert-True ($null -ne $j) '假 Pico 的 transcript 读不出来'
    Assert-True ($j.received.Count -ge 3) ('收到的帧太少：' + $j.received.Count)
    Assert-True ($j.received[0].line.StartsWith('HELLO')) ('第一帧应为 HELLO，实际：' + $j.received[0].line)

    $hb = @($j.received | Where-Object { $_.line -like 'HB *' })
    Assert-True ($hb.Count -ge 3) ('HB 少于 3 个：' + $hb.Count)

    $seqs = @($hb | ForEach-Object { [int]($_.line.Split(' ')[1]) })
    for ($i = 1; $i -lt $seqs.Count; $i++) {
        Assert-True ($seqs[$i] -gt $seqs[$i - 1]) ('HB 序号没有递增：' + ($seqs -join ','))
    }
    for ($i = 1; $i -lt $hb.Count; $i++) {
        $gap = $hb[$i].t - $hb[$i - 1].t
        Assert-True ([Math]::Abs($gap - 1000) -le 350) ('心跳间隔偏离 1s 太多：' + $gap + 'ms')
    }

    $last = $j.received[$j.received.Count - 1].line
    Assert-True ($last.StartsWith('BYE')) ('退出前最后一帧应为 BYE，实际：' + $last)

    $log = Get-LogLines $dir
    Assert-True (@($log | Where-Object { $_ -like '*PICO 在线*' }).Count -ge 1) '日志里没有「PICO 在线」'
    Assert-True (@($log | Where-Object { $_ -like '*timeBeginPeriod(1)：成功*' }).Count -ge 1) 'timeBeginPeriod(1) 没成功'
    Assert-True (@($log | Where-Object { $_ -like '*进程优先级*' }).Count -ge 1) '日志里没有优先级记录'
    Assert-True (@($log | Where-Object { $_ -like '*心跳线程优先级*' }).Count -ge 1) '日志里没有线程优先级记录'
}

Invoke-Case '02 对端掉线后自动重连并恢复心跳' {
    $dir = New-TestDir '02'; $script:CaseDir = $dir
    $port = Get-FreePort
    $fake = Start-FakePico -Dir $dir -Port $port -Scenario 'drop' -Extra @('--drop-after', '2')
    $guard = Start-Guard -Dir $dir -ArgList @('--transport', 'tcp', '--tcp-port', $port,
        '--log-dir', $dir, '--interval', '1000', '--duration', '6500')

    Assert-True (Wait-Guard $guard 20000) '守护进程 20 秒内没有退出'
    Stop-Proc2 $fake.Proc
    Start-Sleep -Milliseconds 200

    $j = Read-Transcript $fake.Transcript
    Assert-True ($null -ne $j) 'transcript 读不出来'
    Assert-True ($j.dropped -ge 1) '假 Pico 没执行掉线（drop 场景没触发）'
    Assert-True ($j.connections -ge 2) ('只被连了 ' + $j.connections + ' 次，重连没发生')

    $hellos = @($j.received | Where-Object { $_.line -like 'HELLO*' })
    Assert-True ($hellos.Count -ge 2) ('重连后应再发一次 HELLO，实际 ' + $hellos.Count)

    $log = Get-LogLines $dir
    Assert-True (@($log | Where-Object { $_ -like '*传输断开*' }).Count -ge 1) '日志里没有断线记录'
    Assert-True (@($log | Where-Object { $_ -like '*等待 1000 ms 后重连*' }).Count -ge 1) '没有按 1s 退避重连'

    $hb = @($j.received | Where-Object { $_.line -like 'HB *' })
    Assert-True ($hb.Count -ge 4) ('重连后心跳没恢复，HB 只有 ' + $hb.Count + ' 个')
}

Invoke-Case '03 关机前发 BYE，且 BYE 之后不再发任何心跳' {
    $dir = New-TestDir '03'; $script:CaseDir = $dir
    $port = Get-FreePort
    $trigger = Join-Path $dir 'trigger.txt'
    $fake = Start-FakePico -Dir $dir -Port $port -Scenario 'ack'
    $guard = Start-Guard -Dir $dir -ArgList @('--transport', 'tcp', '--tcp-port', $port,
        '--log-dir', $dir, '--interval', '1000', '--trigger-file', $trigger, '--duration', '8000')

    Start-Sleep -Milliseconds 2200
    Set-Content -LiteralPath $trigger -Value 'shutdown' -NoNewline

    # duration 是 8s：如果真按事件退出，应该明显早于 8s 就结束
    Assert-True (Wait-Guard $guard 6000) '收到 shutdown 触发后 6 秒内没有退出'
    Stop-Proc2 $fake.Proc
    Start-Sleep -Milliseconds 200

    $j = Read-Transcript $fake.Transcript
    Assert-True ($null -ne $j) 'transcript 读不出来'

    $byeIdx = -1
    for ($i = 0; $i -lt $j.received.Count; $i++) {
        if ($j.received[$i].line.StartsWith('BYE')) { $byeIdx = $i; break }
    }
    Assert-True ($byeIdx -ge 0) '没有发出 BYE'
    Assert-True ($j.received[$byeIdx].line -like '*reason=shutdown*') ('BYE 的 reason 不对：' + $j.received[$byeIdx].line)

    $after = @($j.received | Select-Object -Skip ($byeIdx + 1))
    Assert-True ($after.Count -eq 0) ('BYE 之后还发了 ' + $after.Count + ' 帧：' + (($after | ForEach-Object { $_.line }) -join '|'))

    $log = Get-LogLines $dir
    Assert-True (@($log | Where-Object { $_ -like '*之后不再发心跳*' }).Count -ge 1) '日志里没有「之后不再发心跳」'
}

Invoke-Case '04 连不上时按 1s/2s/5s 退避重连' {
    $dir = New-TestDir '04'; $script:CaseDir = $dir
    # 故意用一个不存在的串口制造"连接失败"：SerialPort.Open 立刻抛错（几毫秒），
    # 这样量出来的间隔才是纯退避时间。改用 TCP 连本机被拒的端口实测每次要 2 秒左右，
    # 会把退避时间污染掉（初版就是这么错的）。
    $guard = Start-Guard -Dir $dir -ArgList @('--transport', 'serial', '--com', 'COM200',
        '--log-dir', $dir, '--interval', '1000', '--duration', '10000')

    Assert-True (Wait-Guard $guard 25000) '守护进程 25 秒内没有退出'

    $log = Get-LogLines $dir
    $failLines = @($log | Where-Object { $_ -like '*连接失败*' })
    Assert-True ($failLines.Count -ge 4) ('连接失败次数不足 4 次：' + $failLines.Count)

    $times = @()
    foreach ($l in $failLines) { $t = Get-LogTime $l; if ($null -ne $t) { $times += $t } }
    Assert-True ($times.Count -ge 4) ('能解析出时间的失败记录不足 4 条：' + $times.Count)

    $expects = @(1000, 2000, 5000)
    for ($i = 1; $i -le $expects.Count; $i++) {
        $gap = ($times[$i] - $times[$i - 1]).TotalMilliseconds
        Assert-True ([Math]::Abs($gap - $expects[$i - 1]) -le 400) `
            ('第 ' + $i + ' 次退避应约 ' + $expects[$i - 1] + 'ms，实际 ' + [int]$gap + 'ms')
    }
}

Invoke-Case '05 日志滚动，单文件不超上限' {
    $dir = New-TestDir '05'; $script:CaseDir = $dir
    $port = Get-FreePort
    $fake = Start-FakePico -Dir $dir -Port $port -Scenario 'ack'
    $guard = Start-Guard -Dir $dir -ArgList @('--transport', 'tcp', '--tcp-port', $port,
        '--log-dir', $dir, '--interval', '100', '--duration', '4000', '--verbose', '--log-max-bytes', '2048')

    Assert-True (Wait-Guard $guard 20000) '守护进程 20 秒内没有退出'
    Stop-Proc2 $fake.Proc
    Start-Sleep -Milliseconds 200

    $cur = Join-Path $dir 'log.txt'
    $bak = Join-Path $dir 'log.1.txt'
    Assert-True (Test-Path $bak) '没有发生滚动（log.1.txt 不存在）'
    Assert-True ((Get-Item $bak).Length -gt 0) '滚动出来的 log.1.txt 是空的'
    Assert-True (Test-Path $cur) '滚动后没有新建 log.txt'
    $sz = (Get-Item $cur).Length
    Assert-True ($sz -le 2048) ('当前日志超过上限：' + $sz + ' 字节')
}

Invoke-Case '06 文件回环传输（没有 TCP 时的备用通道）' {
    $dir = New-TestDir '06'; $script:CaseDir = $dir
    $base = Join-Path $dir 'link'
    $tx = $base + '.to_pico'
    $rx = $base + '.to_guard'
    $guard = Start-Guard -Dir $dir -ArgList @('--transport', 'file', '--file', $base,
        '--log-dir', $dir, '--interval', '300', '--duration', '4000', '--verbose')

    # 这 3.5 秒里我自己当假 Pico：读 to_pico 的 HB，回 ACK 到 to_guard
    $offset = 0
    $deadline = (Get-Date).AddSeconds(3.5)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path $tx) {
            $all = Read-SharedText $tx
            if ($all.Length -gt $offset) {
                $chunk = $all.Substring($offset)
                $offset = $all.Length
                foreach ($line in ($chunk -split "`n")) {
                    $l = $line.Trim()
                    if ($l -like 'HB *') {
                        $seq = ($l -split '\s+')[1]
                        Write-SharedAppend $rx ('ACK ' + $seq + "`n")
                    }
                }
            }
        }
        Start-Sleep -Milliseconds 60
    }

    $null = Wait-Guard $guard 8000
    $log = Get-LogLines $dir
    Assert-True (@($log | Where-Object { $_ -like '*传输已连接：file:*' }).Count -ge 1) '文件传输没有连上'
    Assert-True (@($log | Where-Object { $_ -like '*PICO 在线*' }).Count -ge 1) '文件传输下没有进入「PICO 在线」'

    $txText = ''
    if (Test-Path $tx) { $txText = Read-SharedText $tx }
    Assert-True ($txText -like '*HELLO*') '没有写出 HELLO'
    Assert-True ($txText -like '*HB *') '没有写出 HB'
}

# ---------- 汇总 ----------

$total = $script:Pass + $script:Fail
Write-Host ''
Write-Host ('---------------- 汇总 ----------------')
$color = 'Green'
if ($script:Fail -gt 0) { $color = 'Red' }
Write-Host ("通过 $($script:Pass) / 失败 $($script:Fail) / 共 $total") -ForegroundColor $color
Write-Host ('产物目录：' + (Join-Path $env:TEMP 'picoguard-test-*'))
Write-Host '注：真串口（--transport serial/auto）本轮无法验证——台架上没有板子。'

if ($script:Fail -gt 0) { exit 1 }
exit 0
