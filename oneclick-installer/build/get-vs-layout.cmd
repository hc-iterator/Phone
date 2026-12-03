@echo off
rem DEPRECATED: the VS bootstrapper always wants UI/network/zone confirmation, so this
rem path is no longer used. Kept only for reference. See docs/DESIGN.md.
rem Run it from YOUR OWN terminal (not through the DSH sandbox).
setlocal
set "ROOT=%~dp0.."
set "BOOT=%ROOT%\payloads\vs_BuildTools.exe"
set "LAYOUT=%ROOT%\payloads\vs_layout"
if not exist "%BOOT%" (
  echo [x] bootstrapper missing: %BOOT%
  pause
  exit /b 1
)
if not exist "%LAYOUT%" mkdir "%LAYOUT%"
"%BOOT%" --layout "%LAYOUT%" --add Microsoft.VisualStudio.Workload.VCTools --add Microsoft.VisualStudio.Component.Windows11SDK.22621 --includeRecommended --lang zh-CN --quiet --wait
echo [get-vs-layout] exit=%ERRORLEVEL%
pause