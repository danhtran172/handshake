# Builds the Android app (android-app/) into dist\Handshake-android.apk with a local toolchain:
# JDK 17, Android SDK (platform 35, build-tools 34) and Gradle 8.10, unpacked in one folder.
# Nothing is installed system-wide; JAVA_HOME and the SDK path are only set for this build.
#   npm run android:build
#   powershell -File tools/build-android.ps1 -Toolchain D:\path\to\android-toolchain
param([string]$Toolchain = (Join-Path (Split-Path (Split-Path $PSScriptRoot)) 'android-toolchain'))

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$app = Join-Path $root 'android-app'

$jdk = Join-Path $Toolchain 'jdk17'
$sdk = Join-Path $Toolchain 'sdk'
$gradle = Get-ChildItem $Toolchain -Directory -Filter 'gradle-*' | Sort-Object Name -Descending | Select-Object -First 1
if (-not (Test-Path "$jdk\bin\java.exe") -or -not (Test-Path "$sdk\platforms") -or -not $gradle) {
  throw "Toolchain not found in $Toolchain (needs jdk17\, sdk\ and gradle-*\). See android-app/README.md."
}

$env:JAVA_HOME = $jdk
$env:PATH = "$jdk\bin;$env:PATH"
Set-Content -Path (Join-Path $app 'local.properties') -Value ('sdk.dir=' + ($sdk -replace '\\', '/')) -Encoding ascii

& (Join-Path $gradle.FullName 'bin\gradle.bat') -p $app assembleDebug --no-daemon --console=plain
if ($LASTEXITCODE -ne 0) { throw "Gradle failed ($LASTEXITCODE)" }

$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$out = Join-Path $dist 'Handshake-android.apk'
Copy-Item (Join-Path $app 'app\build\outputs\apk\debug\app-debug.apk') $out -Force
Write-Host "APK: $out ($([math]::Round((Get-Item $out).Length / 1KB)) KB)"
