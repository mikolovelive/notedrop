@echo off
setlocal
where node >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22 or 24 first: https://nodejs.org/
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0pc\scripts\start-tray.ps1"
if errorlevel 1 (
  echo NoteDrop failed to start. See the error above.
  pause
  exit /b 1
)
