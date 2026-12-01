# Howl - Standalone Windows 11 Desktop EXE Builder (Electron + Embedded Home Server)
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

$requiredFiles = @("index.html", "server.ts", "vite.config.ts", "electron-builder.yml", "src\App.tsx", "electron\main.cjs")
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
      Write-Host "Check your internet connection and verify Node.js 20+ is installed, then try again." -ForegroundColor Yellow
      exit $LASTEXITCODE
    }
  }
}

$hasVite = Test-Path "node_modules\.bin\vite.cmd"
$hasEsbuild = Test-Path "node_modules\.bin\esbuild.cmd"
if (-not $hasVite -or -not $hasEsbuild) {
  Write-Host "Installing project dependencies..." -ForegroundColor Cyan
  Install-NpmPackages
}

if (-not (Test-Path "node_modules\.bin\vite.cmd") -or -not (Test-Path "node_modules\.bin\esbuild.cmd")) {
  Write-Host "[ERROR] Required build tools (vite / esbuild) are still missing in node_modules." -ForegroundColor Red
  exit 1
}

Write-Host "1/4 Building Howl frontend bundle..." -ForegroundColor Cyan
Invoke-Step "Build Howl frontend (npm run build)" { npm run build }

Write-Host "2/4 Bundling embedded Howl LAN server..." -ForegroundColor Cyan
Invoke-Step "Bundle embedded home server (npm run build:server)" { npm run build:server }

if (-not (Test-Path "dist\index.html") -or -not (Test-Path "dist-electron\server.mjs")) {
  Write-Host "[ERROR] Expected build outputs (dist\index.html or dist-electron\server.mjs) were not created." -ForegroundColor Red
  exit 1
}

Write-Host "3/4 Installing Electron desktop packager..." -ForegroundColor Cyan
if (-not (Test-Path "node_modules\electron\package.json") -or -not (Test-Path "node_modules\electron-builder\package.json")) {
  Install-NpmPackages -ExtraArgs @("--no-save", "electron", "electron-builder")
}

if (-not (Test-Path "node_modules\electron\package.json")) {
  Write-Host "[ERROR] Electron was not installed in node_modules\electron." -ForegroundColor Red
  exit 1
}

Write-Host "4/4 Packaging Windows 11 Setup (.exe) & Portable (.exe)..." -ForegroundColor Cyan
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
$global:LASTEXITCODE = 0
& npx electron-builder --win --config electron-builder.yml
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "Retrying Windows packaging in standard non-admin mode (skipping executable resource edit)..." -ForegroundColor Yellow
  $global:LASTEXITCODE = 0
  & npx electron-builder --win --config electron-builder.yml -c.win.signAndEditExecutable=false
  if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "[ERROR] Electron Windows packaging failed (exit code $LASTEXITCODE)." -ForegroundColor Red
    exit $LASTEXITCODE
  }
}

$exeFiles = if (Test-Path "release") { Get-ChildItem "release\*.exe" -ErrorAction SilentlyContinue } else { @() }
if (-not $exeFiles -or $exeFiles.Count -eq 0) {
  Write-Host ""
  Write-Host "[ERROR] Packaging finished, but no .exe installer was found in .\release\." -ForegroundColor Red
  exit 1
}

Write-Host ""
Write-Host "Build complete! Your Windows 11 desktop installers are in .\release\" -ForegroundColor Green
$exeFiles | ForEach-Object {
  Write-Host "  -> $($_.FullName)" -ForegroundColor Cyan
}
exit 0
