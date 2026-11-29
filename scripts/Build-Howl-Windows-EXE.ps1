# Howl — Standalone Windows 11 Desktop EXE Builder (Electron + Embedded Home Server)
# Run in PowerShell from the Howl project root:
#   powershell -ExecutionPolicy Bypass -File .\scripts\Build-Howl-Windows-EXE.ps1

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
Write-Host "=== Building Standalone Howl Windows 11 Desktop App (.exe) ===" -ForegroundColor Green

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

if (-not (Test-Path "node_modules")) {
  Write-Host "Installing project dependencies..." -ForegroundColor Cyan
  npm install
}

Write-Host "1/4 Building Howl frontend bundle..." -ForegroundColor Cyan
npm run build

Write-Host "2/4 Bundling embedded Howl LAN server..." -ForegroundColor Cyan
npm run build:server

Write-Host "3/4 Installing Electron desktop packager..." -ForegroundColor Cyan
npm install --no-save electron electron-builder

Write-Host "4/4 Packaging Windows 11 Setup (.exe) & Portable (.exe)..." -ForegroundColor Cyan
npx electron-builder --win --config electron-builder.yml

Write-Host ""
Write-Host "Build complete! Your Windows 11 desktop installers are in .\release\" -ForegroundColor Green
if (Test-Path "release") {
  Get-ChildItem "release\*.exe" | ForEach-Object {
    Write-Host "  -> $($_.FullName)" -ForegroundColor Cyan
  }
}
