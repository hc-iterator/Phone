# 裁小图 + 锐化：给看不清的段落做"放大镜"
# 用法：
#   pwsh -File tools\essay-zoom.ps1 -Image <作文NN.png> -Out x.png -X 0.10 -Y 0.30 -W 0.60 -H 0.12
#   -X/-Y/-W/-H 为相对比例(0-1)；-Zoom 放大倍数(默认2)；-Sharp 锐化强度(0-100，默认0=不锐化)
#   只给 -Image/-Out 时，输出整图（可用于整体重看）

param(
    [Parameter(Mandatory=$true)][string]$Image,
    [Parameter(Mandatory=$true)][string]$Out,
    [double]$X = 0, [double]$Y = 0, [double]$W = 1, [double]$H = 1,
    [double]$Zoom = 2,
    [int]$Sharp = 0
)

Add-Type -AssemblyName System.Drawing

if (-not (Test-Path $Image)) { Write-Error "找不到图片: $Image"; exit 1 }
$src = [System.Drawing.Image]::FromFile((Resolve-Path $Image))
try {
    $sx = [int]($src.Width  * $X)
    $sy = [int]($src.Height * $Y)
    $sw = [Math]::Max(1, [int]($src.Width  * $W))
    $sh = [Math]::Max(1, [int]($src.Height * $H))
    if ($sx + $sw -gt $src.Width)  { $sw = $src.Width  - $sx }
    if ($sy + $sh -gt $src.Height) { $sh = $src.Height - $sy }

    $dstW = [int]($sw * $Zoom)
    $dstH = [int]($sh * $Zoom)
    if ($dstW -gt 4000) { $dstW = 4000 }
    if ($dstH -gt 4000) { $dstH = 4000 }

    $bmp = New-Object System.Drawing.Bitmap $dstW, $dstH
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode   = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.DrawImage($src, (New-Object System.Drawing.Rectangle 0,0,$dstW,$dstH), (New-Object System.Drawing.Rectangle $sx,$sy,$sw,$sh), [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()

    if ($Sharp -gt 0) {
        # 简易锐化：3x3 卷积核
        $k = $Sharp / 100.0
        $data = $bmp.LockBits((New-Object System.Drawing.Rectangle 0,0,$dstW,$dstH), [System.Drawing.Imaging.ImageLockMode]::ReadWrite, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $stride = $data.Stride
        $bytes = New-Object byte[] ($stride * $dstH)
        [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
        $copy = $bytes.Clone()
        $center = 1 + 4*$k
        $side = -$k
        for ($yy = 1; $yy -lt $dstH-1; $yy++) {
            for ($xx = 1; $xx -lt $dstW-1; $xx++) {
                $i = $yy*$stride + $xx*3
                for ($c = 0; $c -lt 3; $c++) {
                    $v = $center*$copy[$i+$c] + $side*($copy[$i-3+$c] + $copy[$i+3+$c] + $copy[$i-$stride+$c] + $copy[$i+$stride+$c])
                    if ($v -lt 0) { $v = 0 } elseif ($v -gt 255) { $v = 255 }
                    $bytes[$i+$c] = [byte]$v
                }
            }
        }
        [System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $data.Scan0, $bytes.Length)
        $bmp.UnlockBits($data)
    }

    $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    "已生成: $Out  ({0}x{1} 像素, 来自 X={2} Y={3} W={4} H={5}, 放大 {6}x, 锐化 {7})" -f $dstW,$dstH,$X,$Y,$W,$H,$Zoom,$Sharp
} finally {
    $src.Dispose()
}
