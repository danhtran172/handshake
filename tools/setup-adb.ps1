# Downloads Android platform-tools (adb) into adb\ next to the project, for the USB cable link (src/main/usb.js).
# Nothing is installed system-wide. Skip it when an Android SDK is already on this PC: Handshake looks in
# ..\android-toolchain, ANDROID_HOME, %LOCALAPPDATA%\Android\Sdk and PATH too.
#   npm run usb:setup
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$dir = Join-Path $root 'adb'
$adb = Join-Path $dir 'platform-tools\adb.exe'
if (Test-Path $adb) {
  Write-Host "adb already in $adb"
  & $adb version
  exit 0
}

New-Item -ItemType Directory -Force $dir | Out-Null
$zip = Join-Path $dir 'platform-tools.zip'
Write-Host 'Downloading Android platform-tools from dl.google.com...'
$ProgressPreference = 'SilentlyContinue'
Invoke-WebRequest 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip
Expand-Archive $zip -DestinationPath $dir -Force
Remove-Item $zip
& $adb version
Write-Host "Done. Restart Handshake if it is open (it also checks again every 15 seconds)."
