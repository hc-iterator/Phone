# 作文最终稿 → Word（v5：按"真篇目"切分，用真标题，无元信息行）
# 与 v4 的区别：
#   1. 输入不是 md 文件，而是 essay-split.mjs 产出的 JSON（真正的篇目表，35 篇）
#   2. 标题用每篇的真标题；没有标题的（名著阅读 20 题那类）用分数行当标题，不猜内容
#   3. 绝不出现"作文 NN"、绝不出现 > 元信息行
param(
    [Parameter(Mandatory=$true)][string]$Json,
    [Parameter(Mandatory=$true)][string]$Out,
    [int]$CharsPerLine = 39,
    [double]$PageHeightPt = 728,
    [double]$MinSpacing = 15,
    [double]$MaxSpacing = 40,
    [double]$Fill = 0.98
)

$essays = Get-Content -LiteralPath $Json -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $essays -or $essays.Count -eq 0) { throw "JSON 里没有篇目：$Json" }

$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
$doc = $word.Documents.Add()

try {
    $ps = $doc.PageSetup
    $ps.TopMargin    = $word.CentimetersToPoints(2.0)
    $ps.BottomMargin = $word.CentimetersToPoints(2.0)
    $ps.LeftMargin   = $word.CentimetersToPoints(2.2)
    $ps.RightMargin  = $word.CentimetersToPoints(2.2)

    $sel = $word.Selection
    $idx = 0

    foreach ($e in $essays) {
        $idx++
        $title = $e.title
        if (-not $title -or $title.Trim() -eq '') {
            # 没有标题的（名著阅读题）用分数行当标题，如实标注，不编
            $s = ($e.score -replace '^#+\s*', '').Trim()
            $num = ''
            if ($s -match '(\d{1,2})') { $num = $Matches[1] }
            $sc  = ''
            if ($s -match '(\d+)\s*分\s*[）)]') { $sc = $Matches[1] }
            if ($num -and $sc) { $title = "第 $num 题（$sc 分）" }
            elseif ($num)      { $title = "第 $num 题" }
            else               { $title = '（无标题）' }
        }
        $paras = @($e.paragraphs | Where-Object { $_ -and $_.Trim() -ne '' })
        if ($paras.Count -eq 0) { continue }

        # 每篇行距单独算：让正文铺满一页
        $lines = 0
        foreach ($p in $paras) { $lines += [Math]::Ceiling($p.Length / $CharsPerLine) }
        $usable = $PageHeightPt * $Fill - 36
        $spacing = [Math]::Round($usable / [Math]::Max(1, $lines), 1)
        if ($spacing -lt $MinSpacing) { $spacing = $MinSpacing }
        if ($spacing -gt $MaxSpacing) { $spacing = $MaxSpacing }

        # 标题
        $pf = $sel.ParagraphFormat
        $pf.Alignment = 1
        $pf.PageBreakBefore = if ($idx -eq 1) { 0 } else { -1 }
        $pf.FirstLineIndent = 0
        $pf.SpaceBefore = 0
        $pf.SpaceAfter = $word.CentimetersToPoints(0.5)
        $pf.LineSpacingRule = 0
        $sel.Font.Name = '黑体'
        $sel.Font.Size = 15
        $sel.TypeText($title)
        $sel.TypeParagraph()

        # 正文：小四(12pt)、首行缩进、按本篇行距
        $pf = $sel.ParagraphFormat
        $pf.PageBreakBefore = 0
        $pf.Alignment = 3
        $pf.FirstLineIndent = $word.CentimetersToPoints(0.74)
        $pf.SpaceBefore = 0
        $pf.SpaceAfter = 0
        $pf.LineSpacingRule = 4
        $pf.LineSpacing = $spacing
        $sel.Font.Name = '宋体'
        $sel.Font.Size = 12

        for ($i = 0; $i -lt $paras.Count; $i++) {
            $sel.TypeText($paras[$i])
            if ($i -lt $paras.Count - 1) { $sel.TypeParagraph() }
        }
        if ($idx -lt $essays.Count) { $sel.TypeParagraph() }
    }

    try { $doc.Content.ListFormat.RemoveNumbers() | Out-Null } catch {}

    if (Test-Path $Out) { Remove-Item $Out -Force }
    $doc.SaveAs([ref]$Out, [ref]16)
    "已生成: $Out"
    "篇数: " + $essays.Count + "  页数: " + $doc.ComputeStatistics(2)
}
finally {
    $doc.Close(0); $word.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
}
