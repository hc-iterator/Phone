@echo off
REM ============================================================
REM  picocmd\tests\run_host_test.cmd
REM
REM  Build and run picocmd's HOST-SIDE unit tests on the PC.
REM
REM  Why: the board is away. The command registry, the tokenizer,
REM  the numeric parser, the hexdump formatter and the auto-generated
REM  help do NOT need hardware -- so they get verified here instead of
REM  being "compiled but never run".
REM
REM  What this does NOT prove: gpio / pwm / mem / bp behaviour on the
REM  real chip. Those are compile-only (see the README / 设计文档).
REM
REM  ASCII only: cmd.exe reads .cmd in the OEM code page.
REM ============================================================
setlocal
cd /d "%~dp0"

REM -- locate vcvars64.bat: known editions first, then vswhere ------
set "VCVARS="
if not defined VCVARS call :try "%ProgramFiles%\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvars64.bat"
if not defined VCVARS call :try "%ProgramFiles%\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
if not defined VCVARS call :try "%ProgramFiles%\Microsoft Visual Studio\2022\Enterprise\VC\Auxiliary\Build\vcvars64.bat"
if not defined VCVARS call :try "%ProgramFiles%\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if not defined VCVARS call :try "%ProgramFiles(x86)%\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if not defined VCVARS call :try "%ProgramFiles%\Microsoft Visual Studio\2019\Professional\VC\Auxiliary\Build\vcvars64.bat"
if not defined VCVARS call :try "%ProgramFiles%\Microsoft Visual Studio\2019\Community\VC\Auxiliary\Build\vcvars64.bat"
if not defined VCVARS call :try "%ProgramFiles(x86)%\Microsoft Visual Studio\2019\BuildTools\VC\Auxiliary\Build\vcvars64.bat"

if not defined VCVARS (
    set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
    if exist "%VSWHERE%" (
        for /f "usebackq tokens=*" %%I in (`"%VSWHERE%" -latest -products * -property installationPath`) do (
            if not defined VCVARS call :try "%%I\VC\Auxiliary\Build\vcvars64.bat"
        )
    )
)
if not defined VCVARS goto :novc
goto :havevc

:try
if exist %1 set "VCVARS=%~1"
goto :eof

:havevc
call "%VCVARS%" >nul 2>&1
if errorlevel 1 goto :novc

set "OUT=..\build\host_test"
if not exist "%OUT%" mkdir "%OUT%"

echo [picocmd] compiling host test...
cl /nologo /W3 /utf-8 /I ..\core host_test.c ..\core\cmd_registry.c ..\core\cmd_parse.c ..\core\cmd_util.c ..\core\cmd_help.c ..\core\fw_guard.c ..\core\cmd_pat.c /Fo:%OUT%\ /Fe:%OUT%\picocmd_host_test.exe > "%OUT%\build_log.txt" 2>&1
set RC=%ERRORLEVEL%
if not "%RC%"=="0" goto :buildfail

echo [picocmd] build ok, running
echo.
"%OUT%\picocmd_host_test.exe"
set "RUNRC=%ERRORLEVEL%"
echo.
echo HOST_RUN_EXIT=%RUNRC%
echo HOST_BUILD_EXIT=0
REM The test's own exit code MUST propagate: a failing self-test reported
REM as success is the exact failure this project keeps fighting.
exit /b %RUNRC%

:buildfail
echo [picocmd] BUILD FAILED rc=%RC%
type "%OUT%\build_log.txt"
echo HOST_BUILD_EXIT=%RC%
exit /b %RC%

:novc
echo [picocmd] cannot set up MSVC - no vcvars64.bat found.
echo [picocmd] install "Desktop development with C++" or set VCVARS manually.
echo HOST_BUILD_EXIT=1
exit /b 1
