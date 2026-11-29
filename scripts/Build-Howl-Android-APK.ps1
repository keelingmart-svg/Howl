# Howl — Standalone Android APK Builder (Capacitor)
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

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js 20+ is required. Install from https://nodejs.org and re-run." -ForegroundColor Yellow
  Read-Host "Press Enter to close"
  exit 1
}

if (-not (Get-Command java -ErrorAction SilentlyContinue)) {
  Write-Host "Java 17/21 (JDK) and Android SDK are required for local APK builds." -ForegroundColor Yellow
  Write-Host "Tip: Push this project to GitHub and run the included 'Build Standalone Apps' Action to build Howl-Android.apk automatically without installing Android Studio." -ForegroundColor Cyan
  Read-Host "Press Enter to close"
  exit 1
}

if (-not (Test-Path "node_modules")) {
  Write-Host "Installing project dependencies..." -ForegroundColor Cyan
  npm install
}

Write-Host "1/5 Building Howl frontend bundle..." -ForegroundColor Cyan
npm run build

Write-Host "2/5 Installing Capacitor Android packager..." -ForegroundColor Cyan
npm install --no-save @capacitor/core @capacitor/cli @capacitor/android

if (-not (Test-Path "android")) {
  Write-Host "3/5 Initializing native Android project..." -ForegroundColor Cyan
  npx cap add android
} else {
  Write-Host "3/5 Syncing web bundle into Android project..." -ForegroundColor Cyan
  npx cap sync android
}

Write-Host "4/5 Configuring Howl wolf launcher icons, camera, and home Wi-Fi permissions..." -ForegroundColor Cyan
node scripts/configure-android.mjs
npx cap sync android

Write-Host "5/5 Compiling Howl-Android.apk with Gradle..." -ForegroundColor Cyan
Push-Location android
try {
  .\gradlew.bat assembleDebug
} finally {
  Pop-Location
}

New-Item -ItemType Directory -Force -Path "release" | Out-Null
$apkSource = "android\app\build\outputs\apk\debug\app-debug.apk"
$apkDest = "release\Howl-Android.apk"
if (Test-Path $apkSource) {
  Copy-Item -Force $apkSource $apkDest
  Write-Host ""
  Write-Host "Build complete! Transfer this APK to your Android phone and tap to install:" -ForegroundColor Green
  Write-Host "  -> $(Resolve-Path $apkDest)" -ForegroundColor Cyan
} else {
  Write-Host "Gradle completed, but APK was not found at $apkSource." -ForegroundColor Yellow
}
