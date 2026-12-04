<#
.SYNOPSIS
  Dong goi Handshake thanh bo cai Velopack va (tuy chon) phat hanh len repo public.
  Lam theo tools\release.ps1 cua QuestLog.

.DESCRIPTION
  Thu muc cai dat:
    Handshake.exe                                  Electron (tools\package-app.js)
    resources\app\src, assets, node_modules        ma JS cua app
    resources\app\engine\bin\hs-engine.exe         engine stream 120 fps (.NET 10)
    resources\app\taskbar\bin\hs-taskbar.exe       DoubleTaskbar (.NET 10, WPF)
    resources\app\dist\Handshake-android.apk       cai qua cap USB (neu co)
    resources\app\adb\platform-tools\adb.exe       cap USB Android (neu da chay npm run usb:setup)

  Engine va taskbar build framework-dependent: Setup.exe cua Velopack tu cai .NET 10 Desktop
  Runtime neu may chua co. Truoc khi dong goi, script chan neu co .pdb/.map, file cau hinh
  cua nguoi dung, hoac gia tri bi mat lay tu %APPDATA%\Handshake tren may nay.

.EXAMPLE
  .\tools\release.ps1                     # version lay tu package.json, chi dong goi
  .\tools\release.ps1 -Version 0.2.0      # phai khop package.json (npm version 0.2.0 --no-git-tag-version)
  .\tools\release.ps1 -Upload             # dong goi + phat hanh len GitHub
#>
param(
    [ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')]
    [string]$Version,

    [switch]$Upload
)

$ErrorActionPreference = 'Stop'

$PackId = 'Handshake'
$ReleasesRepo = 'https://github.com/danhtran172/handshake-releases'
$Runtimes = 'net10-x64-desktop'

$Root = Split-Path $PSScriptRoot -Parent
$Work = Join-Path $Root '.artifacts\release'
$Stage = Join-Path $Work 'stage'
$Publish = Join-Path $Stage 'Handshake-win32-x64'
$App = Join-Path $Publish 'resources\app'
$Releases = Join-Path $Work 'releases'

function Invoke-Native([string]$What, [scriptblock]$Command, [switch]$AllowFailure) {
    Write-Host "==> $What" -ForegroundColor Cyan
    # PowerShell 5.1 bien moi dong stderr (npm/dotnet canh bao) thanh loi; voi
    # 'Stop' la dung ca script. Chi ma thoat moi quyet dinh thanh/bai.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $Command | Out-Host }
    finally { $ErrorActionPreference = $previous }
    $ok = $LASTEXITCODE -eq 0
    if (-not $ok -and -not $AllowFailure) { throw "$What that bai (exit $LASTEXITCODE)." }
    if ($AllowFailure) { return $ok }
}

if (-not (Get-Command vpk -ErrorAction SilentlyContinue)) {
    throw 'Chua co vpk. Cai bang: dotnet tool install -g vpk'
}

# app.getVersion() doc package.json trong resources\app, nen version cua goi phai khop no.
$packageVersion = (Get-Content (Join-Path $Root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if (-not $Version) { $Version = $packageVersion }
if ($Version -ne $packageVersion) {
    throw "package.json dang la $packageVersion. Doi truoc: npm version $Version --no-git-tag-version"
}

if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
# Luon bat dau trong: vpk tu choi dong goi lai cung version, con ban truoc de tao delta
# chi lay tu GitHub (-Upload), khong bao gio day nham goi thu nghiem con nam o day.
if (Test-Path $Releases) { Remove-Item $Releases -Recurse -Force }
New-Item -ItemType Directory -Force $Stage, $Releases | Out-Null

# ---------- 1. App Electron ----------
Push-Location $Root
try {
    if (-not (Test-Path 'node_modules')) { Invoke-Native 'npm ci' { npm ci --no-audit --no-fund } }
    Invoke-Native "Dong goi Electron $Version" { node (Join-Path $Root 'tools\package-app.js') $Version $Stage }
}
finally { Pop-Location }
if (-not (Test-Path (Join-Path $Publish 'Handshake.exe'))) { throw "Khong thay $Publish\Handshake.exe sau khi dong goi." }

# ---------- 2. Engine + taskbar (.NET) ----------
$publishArgs = @(
    '-c', 'Release', '-r', 'win-x64', '--self-contained', 'false', '--nologo', '-clp:ErrorsOnly',
    "-p:Version=$Version", '-p:DebugType=none', '-p:DebugSymbols=false',
    '-p:IncludeSourceRevisionInInformationalVersion=false'
)
Invoke-Native 'Publish hs-engine' {
    dotnet publish (Join-Path $Root 'engine\HsEngine\HsEngine.csproj') @publishArgs -o (Join-Path $App 'engine\bin')
}
Invoke-Native 'Publish hs-taskbar' {
    dotnet publish (Join-Path $Root 'taskbar\src\DoubleTaskbar.App\DoubleTaskbar.App.csproj') @publishArgs -o (Join-Path $App 'taskbar\bin')
}

# ---------- 3. Phan tuy chon ----------
$apk = Join-Path $Root 'dist\Handshake-android.apk'
if (Test-Path $apk) {
    New-Item -ItemType Directory -Force (Join-Path $App 'dist') | Out-Null
    Copy-Item $apk (Join-Path $App 'dist') -Force
    Write-Host '==> Kem Handshake-android.apk' -ForegroundColor Cyan
}
else { Write-Warning 'Khong co dist\Handshake-android.apk (npm run android:build): ban cai se khong tu cai app Android qua cap USB.' }

$adb = Join-Path $Root 'adb\platform-tools'
if (Test-Path (Join-Path $adb 'adb.exe')) {
    New-Item -ItemType Directory -Force (Join-Path $App 'adb') | Out-Null
    Copy-Item $adb (Join-Path $App 'adb') -Recurse -Force
    Write-Host '==> Kem adb (platform-tools)' -ForegroundColor Cyan
}
else { Write-Warning 'Khong co adb\platform-tools (npm run usb:setup): cap USB Android chi chay khi may da co Android SDK.' }

# ---------- 4. Chan ro ri ----------
Write-Host '==> Kiem tra ro ri bi mat' -ForegroundColor Cyan
$files = Get-ChildItem $Publish -Recurse -File

$debugFiles = $files | Where-Object { $_.Extension -in '.pdb', '.map' -and $_.FullName -notlike '*\node_modules\*' }
if ($debugFiles) { throw "Con file debug trong ban cai: $($debugFiles.FullName -join ', ')" }

# File trong userData (%APPDATA%\Handshake): cau hinh, ma ghep noi, chung chi HTTPS, token Spotify.
$userFiles = $files | Where-Object { $_.Name -match '^(handshake|spotify|butz|https\.pfx)\.json$|\.pfx$' }
if ($userFiles) { throw "File cua nguoi dung lot vao ban cai: $($userFiles.FullName -join ', ')" }

$secretSources = Get-ChildItem (Join-Path $env:APPDATA 'Handshake') -Filter '*.json' -File -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty FullName

$secrets = New-Object System.Collections.Generic.HashSet[string]
function Add-Secrets($node, [string]$name) {
    if ($null -eq $node) { return }
    if ($node -is [string]) {
        if ($name -match '(?i)key|secret|pass|token' -and $node.Length -ge 12) { [void]$secrets.Add($node) }
        return
    }
    if ($node -is [System.Management.Automation.PSCustomObject]) {
        foreach ($p in $node.PSObject.Properties) { Add-Secrets $p.Value $p.Name }
    }
    elseif ($node -is [System.Collections.IEnumerable]) {
        foreach ($item in $node) { Add-Secrets $item $name }
    }
}
foreach ($source in $secretSources) {
    try { Add-Secrets (Get-Content $source -Raw -Encoding UTF8 | ConvertFrom-Json) '' }
    catch { throw "Khong doc duoc $source de kiem tra bi mat: $($_.Exception.Message)" }
}

$leaks = @()
if ($secrets.Count -gt 0) {
    $latin1 = [Text.Encoding]::GetEncoding(28591)
    # Electron/Chromium nhi phan rat lon va khong do du lieu cua minh vao: chi quet file cua app.
    foreach ($file in ($files | Where-Object { $_.FullName.StartsWith($App, [StringComparison]::OrdinalIgnoreCase) })) {
        $bytes = [IO.File]::ReadAllBytes($file.FullName)
        $texts = @($latin1.GetString($bytes), [Text.Encoding]::Unicode.GetString($bytes))
        foreach ($text in $texts) {
            foreach ($secret in $secrets) {
                if ($text.Contains($secret)) { $leaks += "$($file.FullName): gia tri bi mat tu %APPDATA%\Handshake" }
            }
        }
    }
}
if ($leaks) { throw "DUNG: ban cai chua bi mat:`n$(($leaks | Select-Object -Unique) -join "`n")" }
Write-Host "    $($files.Count) file sach (doi chieu $($secrets.Count) gia tri bi mat)."

# ---------- 5. Dong goi ----------
$token = $null
if ($Upload) {
    $token = (gh auth token).Trim()
    if (-not $token) { throw 'Chua dang nhap gh (gh auth login).' }

    # Lay ban truoc ve de vpk tao goi delta (cap nhat chi tai phan khac biet).
    $downloaded = Invoke-Native 'Tai ban truoc de tao delta' -AllowFailure {
        vpk download github --repoUrl $ReleasesRepo --token $token -o $Releases
    }
    if (-not $downloaded) { Write-Warning 'Chua co ban truoc (lan phat hanh dau?) - bo qua delta.' }
}

Invoke-Native "Dong goi $PackId $Version" {
    vpk pack `
        --packId $PackId `
        --packVersion $Version `
        --packTitle 'Handshake' `
        --packAuthors 'Handshake' `
        --packDir $Publish `
        --runtime 'win-x64' `
        --mainExe 'Handshake.exe' `
        --icon (Join-Path $Root 'assets\icon.ico') `
        --framework $Runtimes `
        --outputDir $Releases
}

# ---------- 6. Bo cai chon thu muc ----------
# Setup.exe cua Velopack cai thang vao %LOCALAPPDATA%\Handshake, khong hoi. Handshake-Setup.exe
# (.NET Framework 4.8, co san tren Windows) nhung no vao, hoi thu muc roi goi --installto.
$installerOut = Join-Path $Work 'installer'
if (Test-Path $installerOut) { Remove-Item $installerOut -Recurse -Force }
$velopackSetup = Join-Path $Releases "$PackId-win-Setup.exe"
Invoke-Native 'Build Handshake-Setup.exe' {
    dotnet build (Join-Path $Root 'installer\Handshake.Installer.csproj') `
        -c Release --nologo -clp:ErrorsOnly `
        "-p:Version=$Version" '-p:DebugType=none' '-p:DebugSymbols=false' `
        "-p:VelopackSetup=$velopackSetup" `
        -o $installerOut
}
# Bo cai thanh pham ra thu muc Downloads cua nguoi dung; .artifacts chi giu file trung gian.
$Downloads = (New-Object -ComObject Shell.Application).Namespace('shell:Downloads').Self.Path
if (-not $Downloads) { $Downloads = Join-Path $env:USERPROFILE 'Downloads' }
$setupOut = Join-Path $Downloads 'Handshake-Setup.exe'
Move-Item (Join-Path $installerOut 'Handshake-Setup.exe') $setupOut -Force

if ($Upload) {
    Invoke-Native "Phat hanh v$Version len $ReleasesRepo" {
        vpk upload github `
            --repoUrl $ReleasesRepo `
            --token $token `
            --outputDir $Releases `
            --publish `
            --releaseName "Handshake $Version" `
            --tag "v$Version"
    }
    # vpk upload chi day cac file no tao ra.
    Invoke-Native "Them Handshake-Setup.exe vao v$Version" {
        gh release upload "v$Version" $setupOut --repo ($ReleasesRepo -replace '^https://github.com/', '') --clobber
    }
    Write-Host "Xong. Ban cai: $ReleasesRepo/releases/latest" -ForegroundColor Green
}
else {
    Write-Host "Xong. Bo cai o $setupOut (chua phat hanh; them -Upload de day len GitHub)." -ForegroundColor Green
}
