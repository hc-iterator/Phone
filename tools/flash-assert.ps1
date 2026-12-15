<#
  烧写断言 B（B-1 + B-2）
  ===========================================================================
  目的：在"把 uf2 交给烧写器之前"，先对**映像本身**做一次可判定的断言：
    B-1 结构断言：是不是合法 UF2、块是否完整、地址是否连续、有没有越界/重叠
    B-2 哈希校验：给出 sha256，可与预期值比对；同时输出尺寸与块数供日志留痕

  只读：本脚本**不碰任何板子、不写注册表、不改任何路径解析**。
  只写自己的输出（默认控制台 + 可选 -Json 文件）。

  用法：
    .\tools\flash-assert.ps1                          # 断言最近修改的 build\*.uf2
    .\tools\flash-assert.ps1 -Uf2 build\PicoPhone.uf2
    .\tools\flash-assert.ps1 -Uf2 x.uf2 -ExpectSha256 <64位hex>
    .\tools\flash-assert.ps1 -Uf2 x.uf2 -Json out.json

  退出码：
    0 = 断言通过
    2 = 哈希不符（结构没问题，但不是我预期的那个映像）
    3 = 结构不合规（坏 UF2 / 块不完整 / 地址重叠）
    4 = 找不到映像
#>
param(
    [Parameter(Position = 0)][string]$Uf2 = '',
    [string]$ExpectSha256 = '',
    [string]$Json = '',
    [string]$SearchDir = ''
)

$ErrorActionPreference = 'Stop'

# UF2 常量（UF2 规范，非板级常量）
# 注意：PowerShell 把 >=0x80000000 的十六进制字面量当成负数 Int32，直接 [uint32] 会抛
# "Value was either too large or too small for a UInt32"。这里用十进制值避开。
$MAGIC0 = [uint32]171066965     # 0x0A324655
$MAGIC1 = [uint32]2656915799    # 0x9E5D5157
$MAGICE = [uint32]179400496     # 0x0AB16F30
$BLOCK   = 512

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }

# ── 1) 定位映像（只读；不做任何"猜路径"的写入）──────────────────────────────
function Resolve-Uf2([string]$arg, [string]$dir) {
    if ($arg -and (Test-Path $arg)) { return (Resolve-Path $arg).Path }
    $base = if ($dir) { $dir } else { Join-Path $env:TEMP '' }   # 占位，下面按优先级覆盖
    $cands = @()
    if ($dir) { $cands += $dir }
    else {
        # 顺序固定：调用者当前目录 → 脚本同级的 build → 仓库根 build
        $cands += (Get-Location).Path
        $cands += (Join-Path (Split-Path -Parent $PSScriptRoot) 'build')
    }
    foreach ($d in $cands) {
        if (-not (Test-Path $d)) { continue }
        $hit = Get-ChildItem $d -Filter '*.uf2' -File -ErrorAction SilentlyContinue |
               Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }
    return $null
}

$img = Resolve-Uf2 $Uf2 $SearchDir
if (-not $img) {
    Say "找不到 uf2（-Uf2 未给且目录里没有 *.uf2）" Red
    exit 4
}

# ── 2) B-2 哈希 ────────────────────────────────────────────────────────────
$bytes = [IO.File]::ReadAllBytes($img)
$sha   = (Get-FileHash -Path $img -Algorithm SHA256).Hash.ToLower()
$size  = $bytes.Length

# ── 3) B-1 结构断言 ────────────────────────────────────────────────────────
$problems = @()
$blocks = 0
$minAddr = [uint64]::MaxValue
$maxAddr = [uint64]0
$ranges = New-Object System.Collections.ArrayList
$families = @{}
$flagsSeen = @{}

if ($size -eq 0) { $problems += '文件为空' }
elseif ($size % $BLOCK -ne 0) {
    $problems += ("长度不是 $BLOCK 的整数倍（{0} 字节，余 {1}）" -f $size, ($size % $BLOCK))
}

for ($o = 0; $o + $BLOCK -le $size; $o += $BLOCK) {
    $b = $o / $BLOCK
    $m0 = [BitConverter]::ToUInt32($bytes, $o)
    $m1 = [BitConverter]::ToUInt32($bytes, $o + 4)
    $fl = [BitConverter]::ToUInt32($bytes, $o + 8)
    $ad = [BitConverter]::ToUInt32($bytes, $o + 12)
    $sz = [BitConverter]::ToUInt32($bytes, $o + 16)
    $mE = [BitConverter]::ToUInt32($bytes, $o + 508)
    if ($m0 -ne $MAGIC0 -or $m1 -ne $MAGIC1 -or $mE -ne $MAGICE) {
        $problems += ("第 {0} 块魔数不对（{1:X8}/{2:X8}/{3:X8}）" -f $b, $m0, $m1, $mE)
        break
    }
    if ($sz -gt ($BLOCK - 32)) {
        $problems += ("第 {0} 块 payloadSize={1} 超过 {2}" -f $b, $sz, ($BLOCK - 32))
    }
    $blocks++
    # XIP 窗口：RP 系列的 flash 映射在 0x10000000 起；16MB 机型上界 0x11000000。
    # 越窗的块不是"校验失败"，而是"这根本不是这个板子的 flash 映像"，单列出来。
    if ($ad -lt 0x10000000 -or ([uint64]$ad + [uint64]$sz) -gt 0x11000000) {
        $problems += ("第 {0} 块地址 0x{1:X8}+{2} 超出 XIP 窗口 0x10000000..0x11000000" -f $b, $ad, $sz)
    }
    if ($ad -lt $minAddr) { $minAddr = $ad }
    if (($ad + $sz) -gt $maxAddr) { $maxAddr = $ad + $sz }
    [void]$ranges.Add([pscustomobject]@{ block = $b; addr = $ad; size = $sz })
    $flagsSeen[[uint32]$fl] = 1
    if ($fl -band 0x2000) {   # familyID present
        $fam = [BitConverter]::ToUInt32($bytes, $o + 28)
        $families[('0x{0:X8}' -f $fam)] = 1
    }
}

# 地址重叠检查（按地址排序后逐段比）
if ($ranges.Count -gt 1) {
    $sorted = $ranges | Sort-Object addr
    for ($i = 1; $i -lt $sorted.Count; $i++) {
        $prevEnd = [uint64]$sorted[$i - 1].addr + [uint64]$sorted[$i - 1].size
        if ([uint64]$sorted[$i].addr -lt $prevEnd) {
            $problems += ("地址重叠：块 {0}（0x{1:X8}）与上一块结束 0x{2:X8} 相交" -f $sorted[$i].block, $sorted[$i].addr, $prevEnd)
        }
    }
}

# ── 4) 输出 ────────────────────────────────────────────────────────────────
$result = [ordered]@{
    file       = $img
    bytes      = $size
    blocks     = $blocks
    sha256     = $sha
    addressMin = ('0x{0:X8}' -f $minAddr)
    addressMax = ('0x{0:X8}' -f $maxAddr)
    familyIds  = @($families.Keys)
    flags      = @($flagsSeen.Keys | ForEach-Object { '0x{0:X4}' -f $_ })
    problems   = $problems
}

Say ("映像: " + $img) Cyan
Say ("大小: {0} 字节（{1} 块）" -f $size, $blocks)
Say ("SHA256: " + $sha)
if ($blocks -gt 0) { Say ("地址: 0x{0:X8} .. 0x{1:X8}" -f $minAddr, $maxAddr) }
if ($result.familyIds.Count) { Say ("familyID: " + ($result.familyIds -join ', ')) }

if ($Json) {
    $result | ConvertTo-Json -Depth 4 | Set-Content -Path $Json -Encoding UTF8
    Say ("已写: " + $Json)
}

if ($problems.Count -gt 0) {
    Say "结构断言失败：" Red
    $problems | ForEach-Object { Say ("  - " + $_) Red }
    exit 3
}

if ($ExpectSha256) {
    $want = $ExpectSha256.Trim().ToLower()
    if ($want -ne $sha) {
        Say "哈希不符：" Red
        Say ("  期望 " + $want) Red
        Say ("  实际 " + $sha) Red
        exit 2
    }
    Say "哈希与预期一致 ✓" Green
}

Say "断言通过 ✓" Green
exit 0
