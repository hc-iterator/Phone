@echo off
call "C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvars64.bat" >nul
cd /d "%~dp0"
cl /nologo /EHsc /std:c++20 /W3 /DUNICODE /D_UNICODE /source-charset:.936 /I stub test_main.cpp TestUI.cpp /Fe:slider_test.exe /link /SUBSYSTEM:CONSOLE gdi32.lib user32.lib

