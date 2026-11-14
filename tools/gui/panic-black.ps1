# panic-black.ps1 —— 按 Ctrl+Q 立刻全屏显示"全 0 像素"（纯黑）画面
# ------------------------------------------------------------------
# 用法：
#   pwsh -NoProfile -File panic-black.ps1                                  # 前台
#   Start-Process pwsh -ArgumentList '-NoProfile','-File','<本文件>','-WindowStyle','Hidden'
#
# 行为：
#   Ctrl+Q  → 全屏纯黑（覆盖所有显示器、置顶、隐藏鼠标）
#   Esc     → 关闭黑屏
#   Ctrl+Q 再按 → 关闭黑屏
#
# 实现要点：
#   1. "全 0 像素" = 每像素 RGB 都是 0，即 #000000。这里直接填黑，
#      效果与贴一整张全 0 位图完全相同，但没有位图内存与绘制延迟。
#   2. 热键用"轮询 GetAsyncKeyState"而不是 RegisterHotKey ——
#      不抢占全局热键、不和别的程序打架，且实现只有十几行。

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class Key {
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
    public static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }
}
"@

$script:black = $null
$script:wasDown = $false

function Show-Black {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $f = New-Object System.Windows.Forms.Form
    $f.FormBorderStyle = 'None'
    $f.StartPosition   = 'Manual'
    $f.Bounds          = New-Object System.Drawing.Rectangle($vs.X, $vs.Y, $vs.Width, $vs.Height)
    $f.TopMost         = $true
    $f.BackColor       = [System.Drawing.Color]::FromArgb(0, 0, 0)
    $f.ShowInTaskbar   = $false
    $f.KeyPreview      = $true
    $f.add_KeyDown({ if ($_.KeyCode -eq 'Escape') { $script:black.Close(); $script:black = $null } })
    $script:black = $f
    $f.Show()
    $f.Activate()
    [System.Windows.Forms.Cursor]::Hide()
    $f.add_FormClosed({ [System.Windows.Forms.Cursor]::Show(); $script:black = $null })
}

$pump = New-Object System.Windows.Forms.Form
$pump.ShowInTaskbar = $false
$pump.WindowState   = 'Minimized'
$pump.Opacity       = 0

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 40
$timer.add_Tick({
    $ctrl = [Key]::Down(0x11)   # VK_CONTROL
    $q    = [Key]::Down(0x51)   # 'Q'
    $now  = $ctrl -and $q
    if ($now -and -not $script:wasDown) {
        if ($script:black) { $script:black.Close(); $script:black = $null }
        else { Show-Black }
    }
    $script:wasDown = $now
})
$timer.Start()

[System.Windows.Forms.Application]::Run($pump)
