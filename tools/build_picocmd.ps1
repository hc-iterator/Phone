# build_picocmd.ps1 -- build `picocmd` inside the sandbox (no cmake, no ninja).
#
# WHY THIS IS HAND-ROLLED (read before "fixing" it):
#   1) cmake cannot configure inside this sandbox: it hangs for ever at
#      "Detecting C compiler ABI info" (measured: 300 s and 600 s timeouts,
#      twice, with and without CMAKE_C_COMPILER_WORKS=1). The sanctioned
#      build path therefore has to run OUTSIDE the sandbox.
#   2) The outside-sandbox path is pico_build -> tools/build_sub.ps1, whose
#      project switch has no `picocmd` entry. That file is owned by PicoPhone,
#      so it must not be edited from here.
#   => So this script does the third thing: it harvests the EXACT compile and
#      link command lines that cmake already generated for `backdoor_only`
#      (same board waveshare_rp2350_pizero, same rp2350-arm-s platform, same
#      pico_stdlib + USB stdio set), re-points them at picocmd's sources, and
#      drives arm-none-eabi-gcc / g++ directly. Direct compiler invocations DO
#      work inside the sandbox (verified: -fsyntax-only exits 0 in 1.7 s).
#   When build_sub.ps1 grows a picocmd entry, delete this file and use
#   `pico_build target=picocmd` instead.
#
# Output:
#   picocmd\build\picocmd_2350.elf / .uf2 / .map
#   debug_logs\build_picocmd_2350.txt  (full compiler log)
#
# Only the RP2350 variant is supported here; the RP2040 variant needs the
# cmake path (different platform + board, no matching command lines to harvest).
param(
    [ValidateSet('2350')][string]$Board = '2350'
)

$ErrorActionPreference = 'Continue'
Set-Location (Split-Path -Parent $PSScriptRoot)

$toolchain = "$env:USERPROFILE\.pico-sdk\toolchain\15_2_Rel1\bin"
$gcc  = "$toolchain\arm-none-eabi-gcc.exe"
$gpp  = "$toolchain\arm-none-eabi-g++.exe"
$pt   = "$env:USERPROFILE\.pico-sdk\picotool\2.3.0\picotool\picotool.exe"
$ninja = "$env:USERPROFILE\.pico-sdk\ninja\v1.12.1\ninja.exe"
foreach ($f in @($gcc, $gpp, $pt, $ninja)) {
    if (-not (Test-Path $f)) { Write-Host "missing tool: $f" -ForegroundColor Red; exit 1 }
}

$repo      = (Get-Location).Path
$rootBuild = Join-Path $repo 'build'                      # 根工程的构建目录（只读借用）
$ccJson    = Join-Path $rootBuild 'compile_commands.json'
$outDir    = Join-Path $repo 'picocmd\build'
$objDir    = Join-Path $outDir 'obj'
$logDir    = Join-Path $repo 'debug_logs'
$log       = Join-Path $logDir 'build_picocmd_2350.txt'

if (-not (Test-Path $ccJson)) { Write-Host "missing $ccJson (先跑一次根工程构建)" -ForegroundColor Red; exit 1 }
New-Item -ItemType Directory -Force $outDir | Out-Null
New-Item -ItemType Directory -Force $objDir | Out-Null
New-Item -ItemType Directory -Force $logDir | Out-Null
Set-Content -Path $log -Value "picocmd build $(Get-Date -Format s)" -Encoding utf8

# ── 1. 借一份编译旗标：backdoor_only（同板同平台，pico_stdlib + USB stdio）──
Write-Host "=== 取编译旗标（backdoor_only）===" -ForegroundColor Cyan
$cc = Get-Content $ccJson -Raw | ConvertFrom-Json
$tpl = $null
foreach ($e in $cc) {
    if ($e.file -like '*\src\backdoor_only.c') { $tpl = $e.command; break }
}
if (-not $tpl) { Write-Host "compile_commands.json 里找不到 src\backdoor_only.c" -ForegroundColor Red; exit 1 }

# 砍掉 " -o <obj> -c <src>" 尾巴，只留纯旗标
#   注意：cmake 写进 compile_commands.json 的命令里【没有 -MD】
#   （依赖文件参数只出现在 build.ninja 里），所以按最后那个 " -o " 切
$cut = $tpl.LastIndexOf(' -o ')
if ($cut -lt 0) { Write-Host "编译命令格式不符合预期（找不到 -o）" -ForegroundColor Red; exit 1 }
$flags = $tpl.Substring(0, $cut)

# 借来的命令串开头带着编译器自己的路径（compile_commands.json 里就是这么写的），
# 而下面调用时又会加一次 ⇒ gcc 把重复那份当成"输入文件"，每条编译都吐一句
# "linker input file unused because linking not done"（第三轮实测 17 条全是这个）。
# 这不是代码问题，但会把真正的告警埋掉，所以先把开头那份去掉。
$flags = $flags -replace '^\s*"?[^"\s]*arm-none-eabi-gcc\.exe"?\s*', ''

# 换掉程序名，加上本项目自己的开关与包含路径
$flags = $flags -replace ' -DPICO_PROGRAM_NAME=\\"backdoor_only\\"', ''
$flags = $flags -replace ' -DPICO_TARGET_NAME=\\"backdoor_only\\"', ''
$flags += ' -DPICO_PROGRAM_NAME=\"picocmd_2350\"'
$flags += ' -DPICO_TARGET_NAME=\"picocmd_2350\"'
$flags += ' -DPICO_STDIO_USB_STDOUT_TIMEOUT_US=2000'
$flags += " -I`"$repo\picocmd\core`" -I`"$repo\picocmd\cmds`" -I`"$repo\picocmd\board`""

# 借来的旗标只覆盖 backdoor_only 用到的库（pico_stdlib + gpio + clocks + stdio）。
# picocmd 第二轮新用了 PWM 与中断临界区，这两个头文件的搜索路径必须手动补上，
# 否则报 "hardware/pwm.h: No such file or directory"（踩过一次）。
$sdkRoot = "$env:USERPROFILE\.pico-sdk\sdk\2.3.0"
foreach ($inc in @(
    "$sdkRoot\src\rp2_common\hardware_pwm\include",
    "$sdkRoot\src\rp2_common\hardware_sync\include",
    # 第三轮新增：i2c / adc 两个库的头文件路径（借来的旗标里没有）
    "$sdkRoot\src\rp2_common\hardware_i2c\include",
    "$sdkRoot\src\rp2_common\hardware_adc\include",
    # 第五轮新增：psram（容量/时钟/可用性判断都走 SDK，不自己编协议）
    "$sdkRoot\src\rp2_common\hardware_psram\include"
)) {
    $flags += " -I`"$inc`""
}

# ── 2. 编译 ────────────────────────────────────────────────────────────
$sources = @(
    'picocmd\main.c',
    'picocmd\core\cmd_registry.c',
    'picocmd\core\cmd_parse.c',
    'picocmd\core\cmd_util.c',
    'picocmd\core\cmd_help.c',
    'picocmd\core\fw_guard.c',
    'picocmd\core\cmd_pat.c',
    'picocmd\core\usb_console.c',
    'picocmd\cmds\cmd_sys.c',
    'picocmd\cmds\cmd_gpio.c',
    'picocmd\cmds\cmd_mem.c',
    'picocmd\cmds\cmd_bp.c',
    'picocmd\cmds\cmd_wdt.c',
    'picocmd\cmds\cmd_i2c.c',
    'picocmd\cmds\cmd_adc.c',
    'picocmd\cmds\cmd_psram.c',
    'picocmd\board\board_2350.c'
)

Write-Host "=== 编译 $($sources.Count) 个源文件 ===" -ForegroundColor Cyan
$objs = @()
foreach ($src in $sources) {
    $full = Join-Path $repo $src
    $name = [System.IO.Path]::GetFileNameWithoutExtension($src)
    $obj  = Join-Path $objDir ("$name.obj")
    if (-not (Test-Path $full)) { Write-Host "missing source: $full" -ForegroundColor Red; exit 1 }
    cmd /c ("`"$gcc`" $flags -o `"$obj`" -c `"$full`" >> `"$log`" 2>&1")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "编译失败: $src" -ForegroundColor Red
        Get-Content $log -Tail 30
        exit 1
    }
    Write-Host ("  ok  {0,-22} -> {1}" -f $src, (Split-Path $obj -Leaf)) -ForegroundColor Green
    $objs += $obj
}

# 二进制元数据（"name / features"）来自 SDK 的 standard_binary_info.c，
# 借来的那份是带 -DPICO_PROGRAM_NAME=\"backdoor_only\" 编的 ⇒ picotool info 会报错名字。
# 所以自己再编一份同样的源文件，把 SDK 那份从链接清单里剔除。
$sdkBinInfo = "$env:USERPROFILE\.pico-sdk\sdk\2.3.0\src\rp2_common\pico_standard_binary_info\standard_binary_info.c"
if (Test-Path $sdkBinInfo) {
    $biObj = Join-Path $objDir 'standard_binary_info.obj'
    cmd /c ("`"$gcc`" $flags -o `"$biObj`" -c `"$sdkBinInfo`" >> `"$log`" 2>&1")
    if ($LASTEXITCODE -ne 0) { Write-Host "编译 standard_binary_info.c 失败" -ForegroundColor Red; Get-Content $log -Tail 20; exit 1 }
    $objs += $biObj
    Write-Host "  ok  standard_binary_info.c -> standard_binary_info.obj" -ForegroundColor Green
}

# 本轮新增 i2c / adc：这两个库的编译产物不在 backdoor_only 的链接清单里，
# 所以自己编两份 SDK 源文件补进对象列表（与上面 standard_binary_info.c 同样的做法）。
$sdkExtraSources = @(
    "$env:USERPROFILE\.pico-sdk\sdk\2.3.0\src\rp2_common\hardware_i2c\i2c.c",
    "$env:USERPROFILE\.pico-sdk\sdk\2.3.0\src\rp2_common\hardware_adc\adc.c",
    # 第五轮新增 psram：psram_is_available/get_size 与 QMI 时序初始化都在这里；
    # 它依赖的 flash_devinfo_* 由 backdoor_only 链接清单里的 hardware_flash/flash.c.obj 提供。
    "$env:USERPROFILE\.pico-sdk\sdk\2.3.0\src\rp2_common\hardware_psram\psram.c"
)
foreach ($ex in $sdkExtraSources) {
    if (-not (Test-Path $ex)) { Write-Host "missing sdk source: $ex" -ForegroundColor Red; exit 1 }
    $exName = [System.IO.Path]::GetFileNameWithoutExtension($ex)
    $exObj  = Join-Path $objDir ("sdk_" + $exName + ".obj")
    cmd /c ("`"$gcc`" $flags -o `"$exObj`" -c `"$ex`" >> `"$log`" 2>&1")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "编译 $exName 失败" -ForegroundColor Red
        Get-Content $log -Tail 20
        exit 1
    }
    $objs += $exObj
    Write-Host "  ok  sdk/$exName.c -> sdk_$exName.obj" -ForegroundColor Green
}

# ── 3. 借链接命令（从 ninja 的命令表里抄，输出重定向到文件，不用管道）──
Write-Host "=== 取链接命令 ===" -ForegroundColor Cyan
$ninjaDump = Join-Path $logDir 'picocmd_ninja_dump.txt'
cmd /c ("`"$ninja`" -C build -t commands backdoor_only > `"$ninjaDump`" 2>&1")
if ($LASTEXITCODE -ne 0) { Write-Host "ninja -t commands 失败" -ForegroundColor Red; exit 1 }

$linkLine = $null
foreach ($line in Get-Content $ninjaDump) {
    if ($line -like '*arm-none-eabi-g++*' -and $line -like '*-o backdoor_only.elf*') { $linkLine = $line; break }
}
if (-not $linkLine) { Write-Host "找不到 backdoor_only 的链接命令" -ForegroundColor Red; exit 1 }

$startAt = $linkLine.IndexOf("$toolchain\arm-none-eabi-g++.exe")
$endAt   = $linkLine.IndexOf(' -o backdoor_only.elf')
if ($startAt -lt 0 -or $endAt -lt 0 -or $endAt -le $startAt) { Write-Host "链接命令解析失败" -ForegroundColor Red; exit 1 }
$linkCmd = $linkLine.Substring($startAt, $endAt - $startAt)

# 对象清单：问 ninja 要 backdoor_only.elf 的输入（-t query 只读，不改任何东西）
#   取全部 *.obj 就够了 —— pico_stdlib 是 INTERFACE 库，这个链接里没有 .a 参与，
#   而 .ld / .incl 是隐式依赖、绝不能当输入喂给链接器。排除掉 backdoor_only 自己的目标文件。
$queryDump = Join-Path $logDir 'picocmd_ninja_query.txt'
cmd /c ("`"$ninja`" -C build -t query backdoor_only.elf > `"$queryDump`" 2>&1")
if ($LASTEXITCODE -ne 0) { Write-Host "ninja -t query 失败" -ForegroundColor Red; exit 1 }

$linkObjs = @()
foreach ($line in Get-Content $queryDump) {
    foreach ($tok in ($line -split '\s+')) {
        if ($tok -like '*.obj' -and $tok -notlike '*backdoor_only.dir/src/backdoor_only.c.obj') {
            $linkObjs += $tok
        }
    }
}
$linkObjs = $linkObjs | Where-Object {
    # 只剔除 SDK 那份二进制元数据（我们用自己的替换，好让 picotool info 报对名字）。
    #   注意 stdio_uart.c.obj 必须留着：借来的 stdio.c.obj 是带 PICO_STDIO_UART 编的，
    #   stdio_init_all() 里硬引用了 stdio_uart_init，删了会链接失败（实测）。
    #   代价：本固件会在 UART0 上多开一个控制台 —— 与 CMakeLists 的 uart=0 不一致，属借用旗标的已知偏差。
    $_ -notlike '*standard_binary_info.c.obj*'
} | Select-Object -Unique
if ($linkObjs.Count -lt 30) { Write-Host "对象清单看起来不对（只有 $($linkObjs.Count) 个）" -ForegroundColor Red; exit 1 }

$elf = Join-Path $outDir 'picocmd_2350.elf'
$map = Join-Path $outDir 'picocmd_2350.map'
$rsp = Join-Path $outDir 'picocmd_2350.rsp'

# 响应文件：SDK 对象（相对 build\ 的路径，链接时 cwd 设成 build\）+ 我们自己的 6 个（绝对路径）
#   ⚠️ 反斜杠必须换成正斜杠：@响应文件 里 '\' 是转义符，实测会被吞掉，
#      报 "cannot find C:UsersChen...main.obj"。
$rspLines = @()
foreach ($o in $linkObjs) { $rspLines += $o }
foreach ($o in $objs)     { $rspLines += $o.Replace('\', '/') }
Set-Content -Path $rsp -Value ($rspLines -join "`n") -Encoding ascii
Write-Host "  对象 $($rspLines.Count) 个 -> $(Split-Path $rsp -Leaf)" -ForegroundColor DarkGray

# 指向我们自己的 rsp / map
$linkCmd = $linkCmd -replace '@CMakeFiles\\backdoor_only\.rsp', "@`"$rsp`""
$linkCmd = $linkCmd -replace '-Wl,-Map=[^ ]*backdoor_only\.elf\.map', "-Wl,-Map=$map"

Write-Host "=== 链接 ===" -ForegroundColor Cyan
cmd /c ("cd /D `"$rootBuild`" && $linkCmd -o `"$elf`" >> `"$log`" 2>&1")
if ($LASTEXITCODE -ne 0) {
    Write-Host "链接失败" -ForegroundColor Red
    Get-Content $log -Tail 30
    exit 1
}
Write-Host "  ok  picocmd_2350.elf" -ForegroundColor Green

# ── 4. elf -> uf2（全家桶里的同一族）────────────────────────────────────
$uf2 = Join-Path $outDir 'picocmd_2350.uf2'
cmd /c ("`"$pt`" uf2 convert --quiet `"$elf`" `"$uf2`" --family rp2350-arm-s >> `"$log`" 2>&1")
if ($LASTEXITCODE -ne 0) {
    Write-Host "uf2 转换失败" -ForegroundColor Red
    Get-Content $log -Tail 20
    exit 1
}

Write-Host "=== 产物 ===" -ForegroundColor Cyan
Get-ChildItem $outDir -Filter 'picocmd_2350.*' |
    ForEach-Object { "  {0,-20} {1,9} B  {2}" -f $_.Name, $_.Length, $_.LastWriteTime }
Write-Host "日志: $log" -ForegroundColor DarkGray
