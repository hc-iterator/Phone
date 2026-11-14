@echo off
REM ASCII only: cmd.exe reads .bat in the OEM code page.
echo === delete oem15.inf (libwdi generic winusb) ===
pnputil /delete-driver oem15.inf /uninstall /force
echo.
echo === rescan devices ===
pnputil /scan-devices
echo.
echo === remaining oem15 in driver store ===
pnputil /enum-drivers | findstr /i "oem15"
echo.
echo === 2E8A devices present ===
pnputil /enum-devices /connected | findstr /i "2E8A"
echo DONE
