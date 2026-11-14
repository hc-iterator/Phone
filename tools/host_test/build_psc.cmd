@echo off
REM ============================================================
REM  tools\host_test\build_psc.cmd
REM
REM  Build and run the psc command-dispatcher selftest on the PC.
REM
REM  Why a separate script: tools\host_test\run_all.cmd is a
REM  NON-RUNNING COPY (the pico_* tools execute the trusted copy
REM  under _picophone_trust\runtime\ via pico_amend / approval).
REM  Keeping psc on its own script means we do not have to touch
REM  that trust chain just to test new logic.
REM
REM  IMPORTANT: keep this file pure ASCII.  cmd.exe reads .cmd with
REM  the OEM code page, so UTF-8 Chinese comments get mangled and
REM  can split the command line apart.
REM ============================================================
setlocal
set "VCVARS=C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvars64.bat"
if not exist "%VCVARS%" (
  echo [error] vcvars64.bat not found: %VCVARS%
  exit /b 1
)
call "%VCVARS%" >nul 2>&1

cd /d "%~dp0\..\.."
if not exist out mkdir out

cl /nologo /W3 /utf-8 /EHsc /std:c++17 ^
   /I src\psc ^
   src\psc\psc_command.cpp ^
   src\psc\psc_builtin.cpp ^
   tools\host_test\host_psc_main.c ^
   /Fe:out\psc_test.exe ^
   /link /SUBSYSTEM:CONSOLE
if errorlevel 1 (
  echo [build failed]
  exit /b 1
)

out\psc_test.exe
exit /b %ERRORLEVEL%
