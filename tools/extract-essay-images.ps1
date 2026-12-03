# 提取 PPTX 里的作文图片，按幻灯片顺序编号

$pptx = 'C:\固态盘秘钥\.dsh\attachments\v1\files\4f\4f6610fa1c351654b5ff1d94887533c1f5ad52171b54b374b25e4975eff49982\2026届优秀作文范例.pptx'
$out  = 'C:\Users\Chen\Desktop\Pico\PicoPhone\docs\作文素材\2026届优秀作文范例'
New-Item -ItemType Directory -Force -Path $out | Out-Null

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($pptx)
$idx = @{}
foreach ($e in $zip.Entries) { $idx[$e.FullName] = $e }

function Read-Entry($name) {
  if (-not $idx.ContainsKey($name)) { return $null }
  $sr = New-Object System.IO.StreamReader($idx[$name].Open())
  $t = $sr.ReadToEnd(); $sr.Close(); return $t
}

$slides = $idx.Keys | Where-Object { $_ -match '^ppt/slides/slide(\d+)\.xml$' } |
  Sort-Object { [int]([regex]::Match($_, 'slide(\d+)').Groups[1].Value) }

$n = 0
$rows = @()
foreach ($s in $slides) {
  $num = [int]([regex]::Match($s, 'slide(\d+)').Groups[1].Value)
  $rels = Read-Entry ("ppt/slides/_rels/slide$num.xml.rels")
  if (-not $rels) { continue }
  $m = [regex]::Matches($rels, 'Target="\.\./media/([^"]+)"')
  if ($m.Count -eq 0) { continue }

  foreach ($mm in $m) {
    $n++
    $img = 'ppt/media/' + $mm.Groups[1].Value
    $ext = [IO.Path]::GetExtension($mm.Groups[1].Value)
    $dst = Join-Path $out ('作文{0:d2}{1}' -f $n, $ext)
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($idx[$img], $dst, $true)
    $rows += [pscustomobject]@{ 序号 = $n; 页 = $num; 文件 = (Split-Path $dst -Leaf); MB = [math]::Round($idx[$img].Length / 1MB, 1) }
  }
}
$zip.Dispose()

$rows | Export-Csv (Join-Path $out '_索引.csv') -NoTypeInformation -Encoding UTF8
$rows | ForEach-Object { '    ' + $_.序号 + '  第' + $_.页 + '页  ' + $_.文件 + '  ' + $_.MB + 'MB' }
''
'合计导出 {0} 张 → {1}' -f $rows.Count, $out
