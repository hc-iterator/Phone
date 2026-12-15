@echo off
REM WARNING: this is the NON-RUNNING copy. pico_* tools execute the file with the same name under C:\Users\Chen\Desktop\Pico\_picophone_trust\runtime\ (synced via pico_amend / approval).

REM ============================================================================
REM  tools\build.cmd - configure + build the PicoPhone firmware
REM
REM  Why this exists: the shell sandbox blocks capturing a child process's
REM  output through a pipe, so cmake/ninja cannot be run directly from the
REM  agent's PowerShell. Redirecting their output to a file inside the
REM  workspace and reading that file afterwards avoids the pipe entirely.
REM
REM  It writes only inside this repository:
REM     build\            (cmake + ninja output)
REM     debug_logs\build_log.txt  (captured stdout+stderr of both steps)
REM
REM  Read debug_logs\build_log.txt to see the result. Last line is BUILD_EXIT=<code>.
REM ============================================================================

REM  A0-3: explicit repo root via -Repo <path>. Given but missing => error exit.
REM  Without it we fall back to "%~dp0.." (the runtime copy's parent = trust dir) and warn.
set "REPO="
:parse_args
if "%~1"=="" goto args_done
if /i "%~1"=="-Repo" goto take_repo
shift
goto parse_args
:take_repo
if "%~2"=="" goto repo_no_value
set "REPO=%~2"
shift
shift
goto parse_args
:repo_no_value
echo ERROR: -Repo requires a path
echo BUILD_EXIT=1
exit /b 1
:args_done
if not defined REPO goto repo_fallback
if not exist "%REPO%\" goto repo_missing
cd /d "%REPO%"
echo REPO: %CD%
goto repo_ready
:repo_missing
echo ERROR: -Repo path does not exist: %REPO%
echo BUILD_EXIT=1
exit /b 1
:repo_fallback
cd /d "%~dp0.."
echo WARNING: -Repo not given; falling back to derived repo "%CD%"
:repo_ready
REM  C-1 state-only dry run: write both phase states and exit BEFORE any cmake/ninja runs.
if defined PICOPHONE_BUILD_STATE_DRYRUN goto state_dryrun

REM  2026-11-20: gcc cannot create temp files under the runtime tree or %TEMP%
REM  (the sandbox only allows the workspace). build\ is a junction into the real
REM  workspace build dir, so writing there is allowed after path resolution.
set "TMP=%CD%\build\.tmp"
set "TEMP=%TMP%"
if not exist "%TMP%" mkdir "%TMP%"

set "CMAKE=%USERPROFILE%\.pico-sdk\cmake\v3.31.5\bin\cmake.exe"
set "NINJA=%USERPROFILE%\.pico-sdk\ninja\v1.12.1\ninja.exe"
if not exist debug_logs mkdir debug_logs
set "LOG=debug_logs\build_log.txt"

if not exist "%CMAKE%" ( echo ERROR: cmake not found at %CMAKE% > "%LOG%" & echo BUILD_EXIT=1 >> "%LOG%" & exit /b 1 )
if not exist "%NINJA%" ( echo ERROR: ninja not found at %NINJA% > "%LOG%" & echo BUILD_EXIT=1 >> "%LOG%" & exit /b 1 )

echo ==== cmake configure ==== > "%LOG%"

for /f "delims=" %%t in ('powershell -NoProfile -Command "[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()"') do set "PB_STARTED=%%t"
call :write_state configure

REM  2026-10-05: stale-cache guard (ASCII only).
REM  Symptom hit for real: with an EXISTING build\CMakeCache.txt that records a
REM  different toolchain, cmake prints
REM    "You have changed variables that require your cache to be deleted"
REM  then re-runs configure FROM THE CACHE ONLY (command-line -D values are dropped),
REM  where CMAKE_MAKE_PROGRAM may point at an old/nonexistent ninja => configure fails with
REM    "CMake was unable to find a build program corresponding to Ninja".
REM  build_sub.ps1 already wipes stale caches; this file did not. Do the same here:
REM  if the cached toolchain is not the one declared below, wipe build and configure clean.
REM  NOTE: no parentheses and no nested if-blocks in this guard - cmd.exe parses the
REM  whole block first, so a paren inside an echo text closes the block early.
set "STALECACHE="
if exist "build\CMakeCache.txt" findstr /C:"toolchain/15_2_Rel1" "build\CMakeCache.txt" > nul 2>&1
if exist "build\CMakeCache.txt" if errorlevel 1 set "STALECACHE=1"
if defined STALECACHE echo ==== stale build cache: toolchain mismatch, wiping build folder ==== >> "%LOG%"
if defined STALECACHE rmdir /s /q build

REM  Explicitly pass CMAKE_MAKE_PROGRAM and the compilers.
REM  Trap we already hit: after deleting build\CMakeCache.txt, CMake reports
REM    "CMake was unable to find a build program corresponding to Ninja"
REM  because it no longer remembers ninja from the cache and ninja is not in PATH.
REM  Keep the command on ONE line: with ^ continuation, a trailing space at the
REM  end of a line breaks parsing.
REM  KEEP THIS FILE PURE ASCII.  cmd.exe reads .cmd with the OEM code page, so
REM  UTF-8 non-ASCII comments get mangled and can split the command line apart
REM  (this file had 210 non-ASCII bytes and worked only by luck - see cuotiben 14).
REM  Toolchain declaration. Must match toolchainVersion in CMakeLists.txt (15_2_Rel1).
REM  NOTE: the -DCMAKE_*_COMPILER paths below are only a fallback. CMakeLists.txt
REM  includes pico-vscode.cmake, which sets PICO_TOOLCHAIN_PATH from its
REM  toolchainVersion variable, and the SDK's find_compiler.cmake overwrites the
REM  environment/cache value with it (proved by a controlled test on 2026-10-05).
REM  To change the toolchain, change toolchainVersion in CMakeLists.txt first.
set "TOOLCHAIN=%USERPROFILE%\.pico-sdk\toolchain\15_2_Rel1\bin"
"%CMAKE%" -G Ninja -S . -B build -DCMAKE_MAKE_PROGRAM="%NINJA%" -DCMAKE_C_COMPILER="%USERPROFILE%\.pico-sdk\toolchain\15_2_Rel1\bin\arm-none-eabi-gcc.exe" -DCMAKE_CXX_COMPILER="%USERPROFILE%\.pico-sdk\toolchain\15_2_Rel1\bin\arm-none-eabi-g++.exe" -DCMAKE_ASM_COMPILER="%USERPROFILE%\.pico-sdk\toolchain\15_2_Rel1\bin\arm-none-eabi-gcc.exe" >> "%LOG%" 2>&1
set CFG=%ERRORLEVEL%

echo. >> "%LOG%"
echo ==== ninja build ==== >> "%LOG%"
"%NINJA%" -C build -n -v > "build\.tmp\pending.txt" 2>&1
set "PB_PENDING_FILE=%CD%\build\.tmp\pending.txt"
call :write_state ninja
if defined PB_PENDING_FILE del "%PB_PENDING_FILE%" > nul 2>&1
"%NINJA%" -C build >> "%LOG%" 2>&1
set BLD=%ERRORLEVEL%
call :clear_state

echo. >> "%LOG%"
echo ---- artifacts ---- >> "%LOG%"
if exist "build\PicoPhone.uf2" (
    for %%F in ("build\PicoPhone.uf2") do echo uf2: %%~zF bytes  %%~tF >> "%LOG%"
) else (
    echo uf2: MISSING >> "%LOG%"
)
echo CMAKE_EXIT=%CFG% >> "%LOG%"
echo BUILD_EXIT=%BLD% >> "%LOG%"

if not "%BLD%"=="0" exit /b %BLD%
exit /b 0

REM ---- C-1: phase state file helpers (ASCII only) ---------------------------
:write_state
set "PB_PHASE=%~1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$dsh=$env:DSH_HOME; if(-not $dsh){$dsh=Join-Path $env:USERPROFILE '.dsh'}; $repo=(Resolve-Path -LiteralPath (Get-Location).Path).Path; $norm=$repo.Replace('\','/').ToLowerInvariant(); $sha=[Security.Cryptography.SHA256]::Create(); $hex=-join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($norm)) | ForEach-Object { $_.ToString('x2') }); $id=$hex.Substring(0,16); $dir=Join-Path $dsh 'picophone-build'; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $cpid=$PID; try { $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -ErrorAction Stop; if($p){$cpid=[int]$p.ParentProcessId} } catch { $cpid=$PID }; $started=$env:PB_STARTED; if(-not $started){$started=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}; $buildDirAbs=Join-Path $repo 'build'; $pinned=@(); $pf=$env:PB_PENDING_FILE; if($env:PB_PHASE -eq 'ninja' -and $pf -and (Test-Path -LiteralPath $pf)){ try { $txt=Get-Content -Raw -LiteralPath $pf; if($txt){ $ms=[regex]::Matches($txt,'\S+\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|s|S|asm)\b'); foreach($m in $ms){ $x=$m.Value; if(-not [IO.Path]::IsPathRooted($x)){ $x=Join-Path $buildDirAbs $x }; $full=[IO.Path]::GetFullPath($x); if($pinned -notcontains $full){ $pinned+=$full } } } } catch {} }; $obj=@{repo=$repo; buildDir=$buildDirAbs; phase=$env:PB_PHASE; sessionId=[string]$env:DSH_SESSION_ID; pid=[int]$cpid; startedAt=[int64]$started; pinned=@($pinned)}; $json=$obj | ConvertTo-Json -Compress; $tmp=Join-Path $dir ($id+'.tmp-'+$PID); [IO.File]::WriteAllText($tmp,$json,(New-Object Text.UTF8Encoding($false))); Move-Item -LiteralPath $tmp -Destination (Join-Path $dir ($id+'.json')) -Force"
goto :eof

:clear_state
powershell -NoProfile -ExecutionPolicy Bypass -Command "$dsh=$env:DSH_HOME; if(-not $dsh){$dsh=Join-Path $env:USERPROFILE '.dsh'}; $repo=(Resolve-Path -LiteralPath (Get-Location).Path).Path; $norm=$repo.Replace('\','/').ToLowerInvariant(); $sha=[Security.Cryptography.SHA256]::Create(); $hex=-join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($norm)) | ForEach-Object { $_.ToString('x2') }); $f=Join-Path (Join-Path $dsh 'picophone-build') ($hex.Substring(0,16)+'.json'); if(Test-Path -LiteralPath $f){ Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }"
goto :eof

:state_dryrun
call :write_state configure
if /i "%PICOPHONE_BUILD_STATE_DRYRUN%"=="configure" exit /b 0
call :write_state ninja
if /i "%PICOPHONE_BUILD_STATE_DRYRUN%"=="cleanup" call :clear_state
exit /b 0
