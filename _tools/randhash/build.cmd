@echo off
rem Build randhash.exe with MSVC (static CRT, zero runtime dependency)
setlocal
set VCVARS=C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvars64.bat
if not exist "%VCVARS%" (
  echo [error] vcvars64.bat not found: %VCVARS%
  exit /b 1
)
call "%VCVARS%" >nul 2>&1
cd /d "%~dp0"
cl /nologo /std:c++20 /EHsc /O2 /utf-8 /MT /W3 ^
   randhash.cpp ^
   /Fe:randhash.exe ^
   /link /SUBSYSTEM:CONSOLE bcrypt.lib
echo [cl exit=%ERRORLEVEL%]
