# 作文最终稿 → Word（v2：无元数据、标题居中放大、小四、行距收紧到一页一篇）
# 用法：pwsh -File tools\essay-to-word2.ps1 -Dir <最终目录> -Out <docx>

param(
    [Parameter(Mandatory=$true)][string]$Dir,
    [Parameter(Mandatory=$true)][string]$Out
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

    foreach ($f in $files) {
        $raw = Get-Content -LiteralPath $f.FullName -Encoding UTF8
        # 去标题行(# 作文NN)、去引用行(>)、去「## 看不清」之后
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

        # 标题：首行短且无句号 → 当标题，正文从第二行起
        $title = $f.BaseName   # 作文NN 兜底
        $startIdx = 0
        if ($body[0].Length -le 20 -and $body[0] -notmatch '。') {
            $title = $body[0]
            $startIdx = 1
        }

        if (-not $first) { $sel.InsertBreak(7) }   # 分页
        $first = $false

        # 标题
        $sel.ParagraphFormat.Alignment = 1
        $sel.ParagraphFormat.FirstLineIndent = 0
        $sel.ParagraphFormat.SpaceBefore = 0
        $sel.ParagraphFormat.SpaceAfter = $word.CentimetersToPoints(0.5)
        $sel.ParagraphFormat.LineSpacingRule = 0
        $sel.Font.Name = '黑体'
        $sel.Font.Size = 15
        $sel.TypeText($title)
        $sel.TypeParagraph()

        # 正文
        $sel.ParagraphFormat.Alignment = 3        # 两端对齐
        $sel.ParagraphFormat.FirstLineIndent = $word.CentimetersToPoints(0.74)
        $sel.ParagraphFormat.SpaceBefore = 0
        $sel.ParagraphFormat.SpaceAfter = 0
        $sel.ParagraphFormat.LineSpacingRule = 4   # 固定值
        $sel.ParagraphFormat.LineSpacing = 15      # 15 磅
        $sel.Font.Name = '宋体'
        $sel.Font.Size = 12                        # 小四

        for ($i = $startIdx; $i -lt $body.Count; $i++) {
            $sel.TypeText($body[$i])
            $sel.TypeParagraph()
        }
    }

    if (Test-Path $Out) { Remove-Item $Out -Force }
    $doc.SaveAs([ref]$Out, [ref]16)
    "已生成: $Out"
    "篇数: " + $files.Count + " 页数: " + $doc.ComputeStatistics(2)
}
finally {
    $doc.Close(0)
    $word.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
}
