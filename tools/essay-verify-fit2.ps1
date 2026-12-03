# 验证：每页正文最低点占页面可用高度的比例（检查"刚好一页"）
param([string]$Path = "$env:USERPROFILE\Desktop\2026届优秀作文范例-转写稿.docx")

$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
$doc = $word.Documents.Open($Path, $false, $true)

try {
    $pageH  = $doc.PageSetup.PageHeight
    $bottom = $pageH - $doc.PageSetup.BottomMargin

    $rows = @()
    foreach ($p in $doc.Paragraphs) {
        $txt = $p.Range.Text
        if ($null -eq $txt) { continue }
        $txt = $txt.Trim()
        if ($txt.Length -eq 0) { continue }
        $rows += [pscustomobject]@{
            页 = $p.Range.Information(3)
            底 = [double]$p.Range.Information(6)
        }
    }

    $byPage = $rows | Group-Object 页 | ForEach-Object {
        $m = ($_.Group | Measure-Object -Property 底 -Maximum).Maximum
        [pscustomobject]@{
            页   = [int]$_.Name
            底部 = [math]::Round($m, 0)
            填充 = [math]::Round($m / $bottom * 100, 0)
        }
    }

    "页数: " + $byPage.Count
    $min = ($byPage | Measure-Object -Property 填充 -Minimum).Minimum
    $max = ($byPage | Measure-Object -Property 填充 -Maximum).Maximum
    $avg = ($byPage | Measure-Object -Property 填充 -Average).Average
    "填充率 最低 " + $min + "% / 最高 " + $max + "% / 平均 " + [math]::Round($avg, 0) + "%"
    $byPage | Sort-Object 填充 | Select-Object -First 3 | ForEach-Object { "  偏空: 第" + $_.页 + "页 " + $_.填充 + "%" }
    $byPage | Sort-Object 填充 -Descending | Select-Object -First 3 | ForEach-Object { "  最满: 第" + $_.页 + "页 " + $_.填充 + "%" }
}
finally {
    $doc.Close(0)
    $word.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
}
