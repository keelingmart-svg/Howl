# Howl - Standalone Android APK Builder (Capacitor)
# Run in PowerShell from the Howl project root (requires Node.js 20+, Java 17/21, and Android SDK):
#   powershell -ExecutionPolicy Bypass -File .\scripts\Build-Howl-Android-APK.ps1
# Tip: Prefer zero local Android SDK setup? Push to GitHub and run the included "Build Standalone Apps" GitHub Action!

$ErrorActionPreference = "Stop"

# Auto-locate project root if script was launched from inside .\scripts\
if (-not (Test-Path "package.json")) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  if ($scriptDir -and (Test-Path (Join-Path $scriptDir "package.json"))) {
    Set-Location $scriptDir
  } elseif ($scriptDir -and (Test-Path (Join-Path (Split-Path -Parent $scriptDir) "package.json"))) {
    Set-Location (Split-Path -Parent $scriptDir)
  }
}

Write-Host ""
Write-Host "=== Building Standalone Howl Android App (.apk) ===" -ForegroundColor Green

if (-not (Test-Path "package.json")) {
  Write-Host "Could not find package.json in the current folder." -ForegroundColor Red
  Write-Host "Export or unzip the Howl project folder first, place this script inside it (or in .\scripts\), and run again." -ForegroundColor Yellow
  Read-Host "Press Enter to close"
  exit 1
}

$requiredFiles = @("index.html", "vite.config.ts", "capacitor.config.ts", "src\App.tsx", "scripts\configure-android.mjs")
$missingFiles = @($requiredFiles | Where-Object { -not (Test-Path $_) })
if ($missingFiles.Count -gt 0) {
  Write-Host ""
  Write-Host "[ERROR] This Howl folder is missing required source files:" -ForegroundColor Red
  $missingFiles | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
  Write-Host "Please extract the entire Howl-Windows11-Kit.zip (freshly downloaded from your live Howl web app, not an older .exe) and try again." -ForegroundColor Cyan
  exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js 20+ is required. Install from https://nodejs.org and re-run." -ForegroundColor Yellow
  Read-Host "Press Enter to close"
  exit 1
}

function Refresh-SessionPath {
  $machinePath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$machinePath;$userPath"
}

function Get-JavaMajorVersion {
  param([string]$JdkHome)
  $javaExe = Join-Path $JdkHome "bin\java.exe"
  if (-not (Test-Path $javaExe)) { return 0 }
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $out = (& $javaExe -version 2>&1) -join "`n"
    if ($out -match 'version "(\d+)(?:\.(\d+))?') {
      $major = [int]$Matches[1]
      if ($major -eq 1 -and $Matches[2]) { return [int]$Matches[2] }
      return $major
    }
  } catch {} finally {
    $ErrorActionPreference = $prevPref
  }
  return 0
}

function Find-JavaHome {
  $candidates = New-Object System.Collections.Generic.List[string]

  # Prefer dedicated Java 21 installations first (Gradle 8.14 supports Java 17-24; Java 25+ fails with major version 69)
  $searchGlobs = @(
    "C:\Program Files\Eclipse Adoptium\jdk-21*",
    "C:\Program Files\Microsoft\jdk-21*",
    "C:\Program Files\Java\jdk-21*",
    "C:\Program Files\Eclipse Adoptium\jdk-17*",
    "C:\Program Files\Microsoft\jdk-17*",
    "C:\Program Files\Java\jdk-17*",
    "C:\Program Files\Android\Android Studio\jbr"
  )
  foreach ($glob in $searchGlobs) {
    $items = Get-Item $glob -ErrorAction SilentlyContinue | Sort-Object Name -Descending
    foreach ($item in $items) {
      if ($item.FullName -and -not $candidates.Contains($item.FullName)) {
        $candidates.Add($item.FullName)
      }
    }
  }

  if ($env:JAVA_HOME -and -not $candidates.Contains($env:JAVA_HOME)) {
    $candidates.Add($env:JAVA_HOME)
  }
  $javaCmd = Get-Command java -ErrorAction SilentlyContinue
  if ($javaCmd -and $javaCmd.Source) {
    $binDir = Split-Path -Parent $javaCmd.Source
    $candidate = Split-Path -Parent $binDir
    if ($candidate -and -not $candidates.Contains($candidate)) {
      $candidates.Add($candidate)
    }
  }

  foreach ($dir in $candidates) {
    if (-not (Test-Path (Join-Path $dir "bin\java.exe"))) { continue }
    $ver = Get-JavaMajorVersion -JdkHome $dir
    if ($ver -ge 17 -and $ver -le 24) {
      return $dir
    } elseif ($ver -ge 25) {
      Write-Host "Skipping $dir (Java $ver is too new for Gradle 8.14; Java 21 required)." -ForegroundColor Yellow
    }
  }
  return $null
}

function Ensure-JavaJdk {
  $jdkHome = Find-JavaHome
  if (-not $jdkHome) {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
      Write-Host "Compatible Java 21 JDK not found. Installing Eclipse Temurin JDK 21 automatically via winget..." -ForegroundColor Cyan
      $global:LASTEXITCODE = 0
      & winget install --id EclipseAdoptium.Temurin.21.JDK --exact --accept-source-agreements --accept-package-agreements
      Refresh-SessionPath
      $jdkHome = Find-JavaHome
    }
  }
  if (-not $jdkHome) {
    Write-Host ""
    Write-Host "[ERROR] A compatible Java 17-24 JDK (recommended: Java 21) is required for Gradle." -ForegroundColor Red
    Write-Host "Install Eclipse Temurin JDK 21 from https://adoptium.net/ and re-run option 2." -ForegroundColor Yellow
    Write-Host "Tip: Or push this folder to GitHub and run the included 'Build Standalone Apps' Action." -ForegroundColor Cyan
    exit 1
  }
  $ver = Get-JavaMajorVersion -JdkHome $jdkHome
  $env:JAVA_HOME = $jdkHome
  $javaBin = Join-Path $jdkHome "bin"
  $env:Path = "$javaBin;$env:Path"
  Write-Host "Using compatible Java $ver JDK: $jdkHome" -ForegroundColor Green
  return $jdkHome
}

function Find-AndroidSdk {
  $candidates = @(
    $env:ANDROID_HOME,
    $env:ANDROID_SDK_ROOT,
    (Join-Path $env:LOCALAPPDATA "Android\Sdk"),
    (Join-Path $env:LOCALAPPDATA "Howl-Android-SDK")
  ) | Where-Object { $_ -and (Test-Path $_) }

  foreach ($dir in $candidates) {
    if ((Test-Path (Join-Path $dir "platforms")) -or (Test-Path (Join-Path $dir "cmdline-tools\latest\bin\sdkmanager.bat"))) {
      return $dir
    }
  }
  return $null
}

function Ensure-AndroidSdk {
  $sdkRoot = Find-AndroidSdk
  if (-not $sdkRoot) {
    $sdkRoot = Join-Path $env:LOCALAPPDATA "Howl-Android-SDK"
  }

  $sdkManager = Join-Path $sdkRoot "cmdline-tools\latest\bin\sdkmanager.bat"
  if (-not (Test-Path $sdkManager)) {
    Write-Host "Android SDK command-line tools not found. Downloading lightweight tools (no Android Studio required)..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $sdkRoot | Out-Null
    $zipPath = Join-Path $env:TEMP "howl-android-cmdline-tools.zip"
    $extractTmp = Join-Path $env:TEMP "howl-android-cmdline-extract"
    $toolsUrl = "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"

    $oldProgress = $ProgressPreference
    $ProgressPreference = "SilentlyContinue"
    try {
      Invoke-WebRequest -Uri $toolsUrl -OutFile $zipPath -UseBasicParsing
      if (Test-Path $extractTmp) { Remove-Item -Recurse -Force $extractTmp }
      Expand-Archive -Path $zipPath -DestinationPath $extractTmp -Force
    } finally {
      $ProgressPreference = $oldProgress
      if (Test-Path $zipPath) { Remove-Item -Force $zipPath -ErrorAction SilentlyContinue }
    }

    $cmdlineParent = Join-Path $sdkRoot "cmdline-tools"
    $latestDir = Join-Path $cmdlineParent "latest"
    New-Item -ItemType Directory -Force -Path $cmdlineParent | Out-Null
    if (Test-Path $latestDir) { Remove-Item -Recurse -Force $latestDir }
    Move-Item -Path (Join-Path $extractTmp "cmdline-tools") -Destination $latestDir
    if (Test-Path $extractTmp) { Remove-Item -Recurse -Force $extractTmp -ErrorAction SilentlyContinue }
  }

  $env:ANDROID_HOME = $sdkRoot
  $env:ANDROID_SDK_ROOT = $sdkRoot

  $hasLicense = Test-Path (Join-Path $sdkRoot "licenses\android-sdk-license")
  $hasPlatform = (Test-Path (Join-Path $sdkRoot "platforms\android-35")) -or (Test-Path (Join-Path $sdkRoot "platforms\android-36"))
  if ((Test-Path $sdkManager) -and (-not $hasLicense -or -not $hasPlatform)) {
    Write-Host "Accepting Android SDK licenses and verifying minimal build tools..." -ForegroundColor Cyan
    $prevErrPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
      $yesInput = (@("y") * 25) -join "`n"
      $yesInput | & $sdkManager "--sdk_root=$sdkRoot" "--licenses" | Out-Null
      if (-not $hasPlatform) {
        $global:LASTEXITCODE = 0
        & $sdkManager "--sdk_root=$sdkRoot" "platform-tools" "platforms;android-35" "build-tools;35.0.0"
        if ($LASTEXITCODE -ne 0) {
          Write-Host "[ERROR] Failed to install Android SDK components (exit code $LASTEXITCODE)." -ForegroundColor Red
          exit $LASTEXITCODE
        }
      }
    } finally {
      $ErrorActionPreference = $prevErrPref
    }
  }

  Write-Host "Using Android SDK: $sdkRoot" -ForegroundColor Green
  return $sdkRoot
}

function Invoke-Step {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][scriptblock]$Command
  )
  $global:LASTEXITCODE = 0
  & $Command
  if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "[ERROR] Step failed: $Label (exit code $LASTEXITCODE)" -ForegroundColor Red
    exit $LASTEXITCODE
  }
}

function Install-NpmPackages {
  param(
    [string[]]$ExtraArgs = @()
  )
  $baseArgs = @("install", "--no-audit", "--no-fund") + $ExtraArgs
  $global:LASTEXITCODE = 0
  & npm @baseArgs
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Retrying npm install with --legacy-peer-deps..." -ForegroundColor Yellow
    $fallbackArgs = @("install", "--legacy-peer-deps", "--no-audit", "--no-fund") + $ExtraArgs
    $global:LASTEXITCODE = 0
    & npm @fallbackArgs
    if ($LASTEXITCODE -ne 0) {
      Write-Host ""
      Write-Host "[ERROR] Dependency installation failed (exit code $LASTEXITCODE)." -ForegroundColor Red
      exit $LASTEXITCODE
    }
  }
}

$javaHomeDir = Ensure-JavaJdk
$androidSdkDir = Ensure-AndroidSdk

if (-not (Test-Path "node_modules\.bin\vite.cmd")) {
  Write-Host "Installing project dependencies..." -ForegroundColor Cyan
  Install-NpmPackages
}

Write-Host "1/5 Building Howl frontend bundle..." -ForegroundColor Cyan
Invoke-Step "Build Howl frontend (npm run build)" { npm run build }

Write-Host "2/5 Installing Capacitor Android packager..." -ForegroundColor Cyan
if (-not (Test-Path "node_modules\@capacitor\android\package.json")) {
  Install-NpmPackages -ExtraArgs @("--no-save", "@capacitor/core", "@capacitor/cli", "@capacitor/android")
}

if (-not (Test-Path "android")) {
  Write-Host "3/5 Initializing native Android project..." -ForegroundColor Cyan
  Invoke-Step "Initialize Capacitor Android project" { npx cap add android }
} else {
  Write-Host "3/5 Syncing web bundle into Android project..." -ForegroundColor Cyan
  Invoke-Step "Sync Capacitor Android project" { npx cap sync android }
}

Write-Host "4/5 Configuring Howl wolf launcher icons, camera, and home Wi-Fi permissions..." -ForegroundColor Cyan
Invoke-Step "Configure Android icons and permissions" { node scripts/configure-android.mjs }
Invoke-Step "Sync Android project assets" { npx cap sync android }

# Write android\local.properties so Gradle always locates the SDK cleanly
$escapedSdk = $androidSdkDir.Replace("\", "\\").Replace(":", "\:")
Set-Content -Path "android\local.properties" -Value "sdk.dir=$escapedSdk" -Encoding ASCII

Write-Host "5/5 Compiling Howl-Android.apk with Gradle..." -ForegroundColor Cyan
Push-Location android
try {
  # gradlew.bat uses $env:JAVA_HOME directly (safe with spaces in Program Files); --no-daemon avoids stale Java 25 daemons
  Invoke-Step "Gradle assembleDebug" { .\gradlew.bat assembleDebug --no-daemon }
} finally {
  Pop-Location
}

New-Item -ItemType Directory -Force -Path "release" | Out-Null
$apkSource = "android\app\build\outputs\apk\debug\app-debug.apk"
$apkDest = "release\Howl-Android.apk"
if (Test-Path $apkSource) {
  Copy-Item -Force $apkSource $apkDest
  Write-Host ""
  Write-Host "Build complete! Transfer this APK to your Android phone (or open Howl on this PC to scan the Wi-Fi QR code):" -ForegroundColor Green
  Write-Host "  -> $(Resolve-Path $apkDest)" -ForegroundColor Cyan
  exit 0
} else {
  Write-Host "[ERROR] Gradle completed, but APK was not found at $apkSource." -ForegroundColor Red
  exit 1
}
