# 作文最终稿 → Word（v4：段前分页、无空白页、每篇行距单独计算）
param(
    [Parameter(Mandatory=$true)][string]$Dir,
    [Parameter(Mandatory=$true)][string]$Out,
    [int]$CharsPerLine = 39,
    [double]$PageHeightPt = 728,
    [double]$MinSpacing = 15,
    [double]$MaxSpacing = 40,
    [double]$Fill = 0.98
)

$files = Get-ChildItem $Dir -Filter '作文*.md' | Sort-Object Name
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

    foreach ($f in $files) {
        $raw = Get-Content -LiteralPath $f.FullName -Encoding UTF8
        $body = @()
        $skip = $false
        foreach ($l in $raw) {
            if ($l -match '^##\s*看不清') { $skip = $true }
            if ($skip) { continue }
            if ($l -match '^#\s*') { continue }
            if ($l -match '^>') { continue }
            if ($l.Trim() -eq '') { continue }
            $body += $l.Trim()
        }
        if ($body.Count -eq 0) { continue }

        $title = $f.BaseName
        $startIdx = 0
        if ($body[0].Length -le 20 -and $body[0] -notmatch '。') { $title = $body[0]; $startIdx = 1 }

        $lines = 0
        for ($i = $startIdx; $i -lt $body.Count; $i++) {
            $lines += [Math]::Ceiling($body[$i].Length / $CharsPerLine)
        }
        $usable = $PageHeightPt * $Fill - 36
        $spacing = [Math]::Round($usable / [Math]::Max(1, $lines), 1)
        if ($spacing -lt $MinSpacing) { $spacing = $MinSpacing }
        if ($spacing -gt $MaxSpacing) { $spacing = $MaxSpacing }

        $idx++

        # ── 标题：第一篇不加段前分页，其余加（避免多出空白页）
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

        # ── 正文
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

        for ($i = $startIdx; $i -lt $body.Count; $i++) {
            $sel.TypeText($body[$i])
            if ($i -lt $body.Count - 1) { $sel.TypeParagraph() }
        }
        # 每篇结束后换段，供下一篇段前分页
        if ($idx -lt $files.Count) { $sel.TypeParagraph() }
    }

    # 全文去掉项目符号/编号（标题前的点）

    try { $doc.Content.ListFormat.RemoveNumbers() | Out-Null } catch {}

    if (Test-Path $Out) { Remove-Item $Out -Force }
    $doc.SaveAs([ref]$Out, [ref]16)
    "已生成: $Out"
    "篇数: " + $files.Count + " 页数: " + $doc.ComputeStatistics(2)
}
finally {
    $doc.Close(0); $word.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
}
