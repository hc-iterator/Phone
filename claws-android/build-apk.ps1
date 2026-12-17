# ClawsTerm APK 构建（aapt2 → javac → d8 → jar → zipalign → apksigner）
$ErrorActionPreference = 'Stop'
$root = 'C:\Users\Chen\Desktop\Pico\PicoPhone\_agents\hand1216\claws-android'
$app  = Join-Path $root 'app'
$out  = Join-Path $root 'out'
$sdk  = 'C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\tools\android\sdk'

$jdkDir = Get-Item 'C:\Users\Chen\Desktop\Pico\PicoPhone\DeepSeekCode\tools\android\jdk\jdk-17.0.13+11'
$env:JAVA_HOME = $jdkDir.FullName
$java    = Join-Path $jdkDir.FullName 'bin\java.exe'
$javac   = Join-Path $jdkDir.FullName 'bin\javac.exe'
$jar     = Join-Path $jdkDir.FullName 'bin\jar.exe'
$keytool = Join-Path $jdkDir.FullName 'bin\keytool.exe'

$bt         = Join-Path $sdk 'build-tools\33.0.2'
$aapt2      = Join-Path $bt 'aapt2.exe'
$zipAlign   = Join-Path $bt 'zipalign.exe'
$apksigner  = Join-Path $bt 'apksigner.bat'
$d8jar      = Join-Path $bt 'lib\d8.jar'
$androidJar = Join-Path $sdk 'platforms\android-28\android.jar'
$libs = @(Get-ChildItem (Join-Path $root 'libs') -Filter '*.jar' | ForEach-Object { $_.FullName })
$cp = (@($androidJar) + $libs) -join ';'

New-Item -ItemType Directory -Force -Path $out | Out-Null
$gen = Join-Path $out 'gen'; New-Item -ItemType Directory -Force -Path $gen | Out-Null
$obj = Join-Path $out 'obj'; New-Item -ItemType Directory -Force -Path $obj | Out-Null

Write-Host "1/6 aapt2 compile"
& $aapt2 compile --dir (Join-Path $app 'res') -o (Join-Path $out 'res.zip')

Write-Host "2/6 aapt2 link"
& $aapt2 link -o (Join-Path $out 'base.apk') -I $androidJar --manifest (Join-Path $app 'AndroidManifest.xml') -A (Join-Path $app 'assets') --java $gen (Join-Path $out 'res.zip') --auto-add-overlay

# 修正 aapt2 在 Windows 上写入的反斜杠路径（Android 只认 /）
$pyFix = @'
import sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        zout.writestr(item.filename.replace(chr(92), '/'), zin.read(item.filename))
'@
$pyPath = Join-Path $out 'fixpaths.py'
Set-Content -LiteralPath $pyPath -Value $pyFix -Encoding utf8
& python $pyPath (Join-Path $out 'base.apk') (Join-Path $out 'base2.apk')
if (Test-Path (Join-Path $out 'base2.apk')) { Move-Item (Join-Path $out 'base2.apk') (Join-Path $out 'base.apk') -Force }

Write-Host "3/6 javac"
$files = @()
$files += @(Get-ChildItem (Join-Path $app 'src') -Recurse -Include '*.java' | ForEach-Object { $_.FullName })
$files += @(Get-ChildItem $gen -Recurse -Include '*.java' | ForEach-Object { $_.FullName })
Write-Host ("   源文件 " + $files.Count + " 个")
$args = @('-encoding', 'UTF-8', '-source', '8', '-target', '8', '-classpath', $cp, '-d', $obj) + $files
& $javac @args 2>&1 | ForEach-Object { Write-Host ('   ' + $_) }
if ($LASTEXITCODE -ne 0) { throw 'javac 失败，停止打包（避免把旧 class 打进包）' }

Write-Host "4/6 d8"
$classes = @(Get-ChildItem $obj -Recurse -Include '*.class' | ForEach-Object { $_.FullName })
if ($classes.Count -eq 0) { throw '没有生成 class，javac 失败了' }
$libInputs = $libs
& $java -cp $d8jar com.android.tools.r8.D8 --min-api 27 --lib $androidJar --output $out @classes @libInputs
if (-not (Test-Path (Join-Path $out 'classes.dex'))) { throw 'classes.dex 未生成' }

Write-Host "5/6 打包 + 对齐"
Copy-Item (Join-Path $out 'base.apk') (Join-Path $out 'unsigned.apk') -Force
Push-Location $out
& $jar uf 'unsigned.apk' 'classes.dex'
Pop-Location

Write-Host "5.5/6 打入 GeckoView native 库（不压缩）"
$abiName = if ($env:GECKO_ABI) { $env:GECKO_ABI } else { 'arm64-v8a' }
$natDir = Join-Path $root ('gecko-libs\' + $abiName)
if ((Test-Path $natDir) -and ($env:SKIP_NATIVE -ne '1')) {
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $apkPath = Join-Path $out 'unsigned.apk'
  $zip = [System.IO.Compression.ZipFile]::Open($apkPath, 'Update')
  try {
    Get-ChildItem $natDir -File | ForEach-Object {
      $entryName = 'lib/' + $abiName + '/' + $_.Name
      $old = $zip.GetEntry($entryName)
      if ($old) { $old.Delete() }
      $e = $zip.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
      $s = $e.Open()
      $fs = [System.IO.File]::OpenRead($_.FullName)
      $fs.CopyTo($s)
      $fs.Close(); $s.Close()
      Write-Host ('   + ' + $entryName + '  ' + [math]::Round($_.Length/1MB,1) + ' MB')
    }
  } finally { $zip.Dispose() }
}
& $zipAlign -f 4 (Join-Path $out 'unsigned.apk') (Join-Path $out 'aligned.apk')

Write-Host "6/6 签名"
$ks = Join-Path $root 'debug.keystore'
if (-not (Test-Path $ks)) {
  & $keytool -genkeypair -keystore $ks -storepass android -keypass android -alias androiddebugkey `
    -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 10000 2>&1 | Out-Null
}
$apk = Join-Path $root 'ClawsTerm.apk'
if (Test-Path $apk) { Remove-Item $apk -Force }
& $apksigner sign --ks $ks --ks-pass pass:android --key-pass pass:android `
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled false `
  --out $apk (Join-Path $out 'aligned.apk')

if (Test-Path $apk) {
  $i = Get-Item $apk
  Write-Host ('APK OK: ' + $i.FullName + '  ' + [math]::Round($i.Length/1KB) + ' KB')
} else { throw '签名失败' }













