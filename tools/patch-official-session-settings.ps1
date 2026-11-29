# tools\patch-official-session-settings.ps1
#
# 让官方终端工具认会话级超时（sessionSettings 服务由 @local/dsh-admin-gate 提供）。
#
# 为什么是这两个文件：`tools/pre-execute` 是 waterfall，返回值只有 PreToolDecision，
# 没有"改写参数"的通道（arguments 还 readonly+冻结），所以会话级超时只能在终端工具
# 自己组装请求的那一行读服务。
#
# 改动形态：在 pwsh / bash 的 `request` 对象里，紧跟 `...{ timeoutMs: args.timeoutMs }`
# 之后再 spread 一个"会话覆盖"对象；缺服务 / 缺 agentId / 值非法一律返回 {}（fail-open）。
#
# 幂等：文件里已含 "terminalTimeoutMs" 就跳过（可反复重跑）。
# 每处替换断言"恰好命中 1 次"，命中 0 或 >1 立即中止且不写任何文件。
param(
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$base = 'C:\Users\Chen\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

# 要改的锚点：两个工具里各出现一次（args.timeoutMs 的 spread）
$anchor = '...args.timeoutMs !== void 0 ? { timeoutMs: args.timeoutMs } : {},'

# 插入的会话覆盖 spread（单表达式、自包含、失败即空对象）
$inject = @'
...(() => {
					try {
						const s = ctx.get?.("sessionSettings");
						const id = exec?.agent?.id;
						if (s !== void 0 && s !== null && id !== void 0 && typeof s.get === "function") {
							const t = s.get(String(id), "terminalTimeoutMs", void 0);
							if (Number.isFinite(t) && t > 0) return { timeoutMs: t };
						}
					} catch { /* 覆盖读不到就回落全局，绝不影响执行 */ }
					return {};
				})(),
'@

$targets = @(
    (Join-Path $base 'dsh-tool-pwsh\lib\index.js'),
    (Join-Path $base 'dsh-tool-bash\lib\index.js')
)

$plan = @()
foreach ($file in $targets) {
    if (-not (Test-Path $file)) { Write-Host "跳过（不存在）: $file" -ForegroundColor Yellow; continue }
    $text = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

    if ($text.Contains('terminalTimeoutMs')) {
        Write-Host "已打过（含 terminalTimeoutMs），跳过: $(Split-Path $file -Leaf)" -ForegroundColor DarkGray
        continue
    }
    $count = ([regex]::Matches($text, [regex]::Escape($anchor))).Count
    if ($count -ne 1) {
        throw "锚点命中 $count 次（期望 1 次），中止，未写任何文件：$file"
    }
    # 插在锚点之后，保留原缩进
    $replacement = $anchor + "`r`n`t`t`t`t`t" + ($inject -replace "`r?`n", "`r`n`t`t`t`t`t").TrimEnd()
    $plan += [pscustomobject]@{ File = $file; Text = $text.Replace($anchor, $replacement); AnchorCount = $count }
}

if ($plan.Count -eq 0) {
    Write-Host '没有需要改的文件（全部已打过或不存在）。' -ForegroundColor Green
    exit 0
}

# 先全部改成内存里的新内容，再统一写盘（避免改一半）
foreach ($item in $plan) {
    $bak = "$($item.File).bak-$stamp"
    if ($DryRun) { Write-Host ("[dry-run] 将备份 " + (Split-Path $bak -Leaf)); continue }
    Copy-Item -LiteralPath $item.File -Destination $bak -Force
    Write-Host ("备份 -> " + (Split-Path $bak -Leaf))
}
foreach ($item in $plan) {
    if ($DryRun) { Write-Host ("[dry-run] 将写入 " + $item.File); continue }
    [System.IO.File]::WriteAllText($item.File, $item.Text, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ("写入 " + $item.File + "  ($((Get-Item $item.File).Length) B)")
}

if ($DryRun) { Write-Host '[dry-run] 结束，未落盘'; exit 0 }

Write-Host '=== node --check ==='
$bad = 0
foreach ($item in $plan) {
    & node --check $item.File 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Host ("语法错误: " + $item.File) -ForegroundColor Red; $bad = 1 }
    else { Write-Host ("ok  " + (Split-Path $item.File -Leaf)) }
}
if ($bad -ne 0) { exit 1 }
Write-Host "完成（备份后缀 .bak-$stamp）。注意：需重启 DSH 才生效。" -ForegroundColor Green
