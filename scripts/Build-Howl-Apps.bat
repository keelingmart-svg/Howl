@echo off
setlocal
title Howl Standalone App Builder (Windows 11 EXE & Android APK)

rem Locate project root whether placed in root or inside .\scripts\
cd /d "%~dp0"
if not exist package.json (
  if exist "..\package.json" (
    cd /d "%~dp0.."
  )
)

if not exist package.json (
  echo.
  echo [!] Could not find package.json.
  echo     Export or unzip your Howl project folder first, put this file inside it
  echo     next to package.json ^(or inside .\scripts\^), and double-click again.
  echo.
  pause
  exit /b 1
)

:menu
cls
echo ======================================================================
echo   Howl - Standalone App Builder (No Terminal Commands Needed)
echo ======================================================================
echo.
echo   1. Build Windows 11 Desktop App (.exe with built-in home server)
echo   2. Build Android App (.apk)
echo   3. Build BOTH Windows 11 (.exe) and Android (.apk)
echo   4. Exit
echo.
set /p choice="Choose an option (1-4): "

if "%choice%"=="1" goto build_win
if "%choice%"=="2" goto build_apk
if "%choice%"=="3" goto build_both
if "%choice%"=="4" exit /b 0
goto menu

:build_win
echo.
powershell -ExecutionPolicy Bypass -File ".\scripts\Build-Howl-Windows-EXE.ps1"
if errorlevel 1 (
  echo.
  echo [!] Windows 11 build stopped due to an error above.
  echo     Fix the issue shown above and run option 1 again.
  pause
  goto menu
)
echo.
echo Done! Your Windows 11 installers are ready in .\release\
echo You can also open Howl and upload the .exe/.apk in Home ^& Vault
echo so every device on your home Wi-Fi can install with one tap.
pause
goto menu

:build_apk
echo.
powershell -ExecutionPolicy Bypass -File ".\scripts\Build-Howl-Android-APK.ps1"
if errorlevel 1 (
  echo.
  echo [!] Android APK build stopped due to an error above.
  echo     Tip: You can also push this folder to GitHub and run the included
  echo     "Build Standalone Apps" Action to build Howl-Android.apk automatically.
  pause
  goto menu
)
echo.
echo Done! Tip: Howl automatically detects .\release\Howl-Android.apk on your
echo home PC so family Android phones can scan the QR code and install over Wi-Fi.
pause
goto menu

:build_both
echo.
powershell -ExecutionPolicy Bypass -File ".\scripts\Build-Howl-Windows-EXE.ps1"
if errorlevel 1 (
  echo.
  echo [!] Windows 11 build stopped due to an error above.
  pause
  goto menu
)
powershell -ExecutionPolicy Bypass -File ".\scripts\Build-Howl-Android-APK.ps1"
if errorlevel 1 (
  echo.
  echo [!] Android APK build stopped due to an error above.
  pause
  goto menu
)
echo.
echo Both builds finished! Check the .\release\ folder.
pause
goto menu
