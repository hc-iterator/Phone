# 把作文合订本 Markdown 生成 Word 文档（.docx）
# 用法：pwsh -File tools\essay-to-word.ps1 -In <md> -Out <docx>

param(
    [Parameter(Mandatory=$true)][string]$In,
    [Parameter(Mandatory=$true)][string]$Out
)

$lines = Get-Content -LiteralPath $In -Encoding UTF8

$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
$doc = $word.Documents.Add()

try {
    # 页边距与正文样式
    $doc.PageSetup.TopMargin    = $word.CentimetersToPoints(2.2)
    $doc.PageSetup.BottomMargin = $word.CentimetersToPoints(2.2)
    $doc.PageSetup.LeftMargin   = $word.CentimetersToPoints(2.5)
    $doc.PageSetup.RightMargin  = $word.CentimetersToPoints(2.5)

    $normal = $doc.Styles.Item(-1)          # wdStyleNormal
    $normal.Font.Name = '宋体'
    $normal.Font.Size = 12
    $word.Selection.ParagraphFormat.LineSpacingRule = 5   # 多倍行距
    $word.Selection.ParagraphFormat.LineSpacing = 1.4
    $word.Selection.ParagraphFormat.FirstLineIndent = $word.CentimetersToPoints(0.74)

    $sel = $word.Selection
    $essayNo = 0

    foreach ($raw in $lines) {
        $line = $raw.TrimEnd()
        if ($line -eq '' ) { continue }

        if ($line -match '^#\s+(.+)$') {
            $title = $Matches[1]
            if ($title -match '^作文(\d+)$') { $essayNo++ }
            if ($essayNo -gt 1 -and ($title -match '^作文\d+$')) { $sel.InsertBreak(7) }  # wdPageBreak
            $sel.Style = $doc.Styles.Item(-2)   # Heading 1
            $sel.Font.Name = '黑体'
            $sel.Font.Size = 16
            $sel.ParagraphFormat.Alignment = 1
            $sel.TypeText($title)
            $sel.TypeParagraph()
            $sel.Style = $doc.Styles.Item(-1)
            $sel.ParagraphFormat.FirstLineIndent = $word.CentimetersToPoints(0.74)
            continue
        }

        if ($line -match '^>\s?(.*)$') {
            $note = $Matches[1]
            if ($note -eq '') { continue }
            $sel.Font.Size = 9
            $sel.Font.Color = 8421504     # 灰
            $sel.ParagraphFormat.FirstLineIndent = 0
            $sel.ParagraphFormat.Alignment = 0
            $sel.TypeText($note)
            $sel.TypeParagraph()
            $sel.Font.Size = 12
            $sel.Font.Color = 0
            $sel.ParagraphFormat.FirstLineIndent = $word.CentimetersToPoints(0.74)
            continue
        }

        if ($line -match '^-{3,}$') { continue }

        $sel.Style = $doc.Styles.Item(-1)
        $sel.ParagraphFormat.FirstLineIndent = $word.CentimetersToPoints(0.74)
        $sel.ParagraphFormat.Alignment = 3   # 两端对齐
        $sel.TypeText($line)
        $sel.TypeParagraph()
    }

    # 页脚页码
    $sec = $doc.Sections.Item(1)
    $footer = $sec.Footers.Item(1)
    $footer.Range.ParagraphFormat.Alignment = 1
    $footer.Range.InsertAfter("第 ")
    $footer.Range.InsertAfter([char]0x0020)
    $footer.Range.Collapse(0)
    $footer.Range.Fields.Add($footer.Range, 33) | Out-Null   # wdFieldPage
    $footer.Range.InsertAfter(" 页")
    $footer.Range.Font.Size = 9
    $footer.Range.Font.Color = 8421504

    if (Test-Path $Out) { Remove-Item $Out -Force }
    $doc.SaveAs([ref]$Out, [ref]16)   # wdFormatDocumentDefault (.docx)
    "已生成: $Out"
    "段落数: " + $doc.Paragraphs.Count + " 页数: " + $doc.ComputeStatistics(2)
}
finally {
    $doc.Close(0)
    $word.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
}
