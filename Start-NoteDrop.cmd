@echo off
setlocal
where node >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22 or 24 first: https://nodejs.org/
  pause
  exit /b 1
)
for /f "tokens=1 delims=." %%V in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%V"
if %NODE_MAJOR% LSS 22 (
  echo Warning: Node.js %NODE_MAJOR% detected. NoteDrop recommends Node.js 22 or 24: https://nodejs.org/
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0pc\scripts\start-tray.ps1"
if errorlevel 1 (
  echo NoteDrop failed to start. See the error above.
  pause
  exit /b 1
)
