@echo off
setlocal
rem 1) Copy the script to the REAL user temp: running from a redirected Desktop/OneDrive path
rem    makes PowerShell 5.1 fail with "AuthorizationManager check failed" (path, not signature).
rem 2) Pin PSModulePath to the Windows PowerShell 5.1 built-in modules: if we inherit a
rem    PowerShell 7 module path, 5.1 cannot load Microsoft.PowerShell.Utility and Get-FileHash
rem    disappears ("The term 'Get-FileHash' is not recognized").
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
set "PSModulePath=%ProgramFiles%\WindowsPowerShell\Modules;%SystemRoot%\system32\WindowsPowerShell\v1.0\Modules"
set "SRC=%~dp0setup.ps1"
set "REALTEMP=%LOCALAPPDATA%\Temp"
if not exist "%REALTEMP%" set "REALTEMP=%SystemRoot%\Temp"
set "TMPRUN=%REALTEMP%\picophone-oneclick-setup.ps1"
copy /y "%SRC%" "%TMPRUN%" >nul
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%TMPRUN%" -Root "%~dp0.." %*
set "RC=%ERRORLEVEL%"
echo.
echo [setup.cmd] exit=%RC%
if "%~1"=="" pause
exit /b %RC%