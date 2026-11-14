@echo off
chcp 65001 >nul
title 恢复探针原驱动（清掉 Zadig/libwdi 的通用 WinUSB）
echo.
echo === 1/3 删除 Zadig 装的 oem15.inf（libwdi 通用 WinUSB）===
echo     如果提示"找不到"，说明已经没了，属正常。
pnputil /delete-driver oem15.inf /uninstall /force
echo.
echo === 2/3 重新扫描设备，让 Windows 重新选驱动 ===
pnputil /scan-devices
echo.
echo === 3/3 当前 2E8A 设备状态 ===
pnputil /enum-devices | findstr /i "2E8A"
echo.
echo 完成。请把探针拔下来、等 3 秒、再插回去；
echo 然后回到对话里说一声，我立刻采样并跑 openocd。
echo.
pause
