@echo off
rem Build notebook.exe with MSVC (static CRT, no runtime dependency)
setlocal
set VCVARS=C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvars64.bat
if not exist "%VCVARS%" (
  echo [error] vcvars64.bat not found: %VCVARS%
  exit /b 1
)
call "%VCVARS%" >nul 2>&1
cd /d "%~dp0"
cl /nologo /std:c++20 /EHsc /O2 /utf-8 /MT /W3 ^
   notebook.cpp ^
   /Fe:notebook.exe ^
   /link /SUBSYSTEM:CONSOLE bcrypt.lib shell32.lib ole32.lib
echo [cl exit=%ERRORLEVEL%]
