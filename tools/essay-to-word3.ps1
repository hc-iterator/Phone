# 作文最终稿 → Word（v3：每篇单独计算行距，让正文刚好占满一页）
# 用法：pwsh -File tools\essay-to-word3.ps1 -Dir <最终目录> -Out <docx> [-CharsPerLine 41] [-PageHeightPt 728]

param(
    [Parameter(Mandatory=$true)][string]$Dir,
    [Parameter(Mandatory=$true)][string]$Out,
    [int]$CharsPerLine = 41,     # 12pt 宋体 + 16.6cm 正文宽，约 41 字/行
    [double]$PageHeightPt = 728, # A4 高 29.7cm − 上下边距 4cm ≈ 25.7cm = 728pt
    [double]$MinSpacing = 15,
    [double]$MaxSpacing = 40,
    [double]$Fill = 0.97         # 目标填充率（留一点余量防止溢出）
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
    $first = $true
    $log = @()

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

        # 估算正文行数：按每行字数向上取整，段落各占整行
        $lines = 0
        for ($i = $startIdx; $i -lt $body.Count; $i++) {
            $lines += [Math]::Ceiling($body[$i].Length / $CharsPerLine)
        }
        # 标题占约 2 行 + 段后间距
        $usable = $PageHeightPt * $Fill - 2 * 18
        $spacing = [Math]::Round($usable / [Math]::Max(1, $lines), 1)
        if ($spacing -lt $MinSpacing) { $spacing = $MinSpacing }
        if ($spacing -gt $MaxSpacing) { $spacing = $MaxSpacing }
        $log += [pscustomobject]@{ 篇 = $f.BaseName; 字数 = (($body[$startIdx..($body.Count-1)] -join '').Length); 估算行 = $lines; 行距 = $spacing }

        # 用「段前分页」而不是在上一页末尾插分页符：整页刚好排满时不会多出空白页
        $first = $false

        # 标题
        $sel.ParagraphFormat.Alignment = 1
        $sel.ParagraphFormat.PageBreakBefore = 0
        $sel.ParagraphFormat.FirstLineIndent = 0
        $sel.ParagraphFormat.SpaceBefore = 0
        $sel.ParagraphFormat.SpaceAfter = $word.CentimetersToPoints(0.5)
        $sel.ParagraphFormat.LineSpacingRule = 0
        $sel.Font.Name = '黑体'; $sel.Font.Size = 15
        $sel.TypeText($title); $sel.TypeParagraph()

        # 正文（本篇专用行距）
        $sel.ParagraphFormat.Alignment = 3
        $sel.ParagraphFormat.FirstLineIndent = $word.CentimetersToPoints(0.74)
        $sel.ParagraphFormat.SpaceBefore = 0
        $sel.ParagraphFormat.SpaceAfter = 0
        $sel.ParagraphFormat.LineSpacingRule = 4     # 固定值
        $sel.ParagraphFormat.LineSpacing = $spacing
        $sel.Font.Name = '宋体'; $sel.Font.Size = 12

        for ($i = $startIdx; $i -lt $body.Count; $i++) {
            $sel.TypeText($body[$i])
            if ($i -lt $body.Count - 1) { $sel.TypeParagraph() }   # 末段不产生多余空段
        }
    }

    if (Test-Path $Out) { Remove-Item $Out -Force }
    $doc.SaveAs([ref]$Out, [ref]16)
    "已生成: $Out"
    "篇数: " + $files.Count + " 页数: " + $doc.ComputeStatistics(2)
    $log | ForEach-Object { "  " + $_.篇 + "  " + $_.字数 + "字  " + $_.估算行 + "行  行距 " + $_.行距 + "pt" }
}
finally {
    $doc.Close(0); $word.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
}
