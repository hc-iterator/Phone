$ErrorActionPreference = 'Continue'
$cdb = 'C:\Program Files\WindowsApps\Microsoft.WinDbg_1.2610.1001.0_x64__8wekyb3d8bbwe\amd64\cdb.exe'
$dump = 'C:\Windows\MEMORY.DMP'
$out = "$env:TEMP\bsod_analyze.txt"
$env:_NT_SYMBOL_PATH = 'srv*C:\Symbols*https://msdl.microsoft.com/download/symbols'
& $cdb -z $dump -logo $out -c "!analyze -v; !thread; q"
Write-Host ("cdb exit=" + $LASTEXITCODE)
Write-Host ("输出: " + $out)
Start-Sleep -Seconds 3
