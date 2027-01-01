@echo off
REM ============================================================
REM  NoteDrop receiver - foreground / debug launcher
REM  Keeps the console window open so you can read the log.
REM  For daily use (no window), use start-receiver.vbs instead.
REM  ASCII only: cmd.exe here is GBK and mangles UTF-8 batch text.
REM ============================================================
setlocal
set HERE=%~dp0
set PC=%HERE%..
set ROOT=%~1
if "%ROOT%"=="" set ROOT=%~dp0..\..\data

where node >nul 2>nul
if errorlevel 1 (
  echo [NoteDrop] Node.js not found in PATH. Install Node.js 22 or 24 first: https://nodejs.org/
  exit /b 1
)
for /f "tokens=1 delims=." %%V in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%V"
if %NODE_MAJOR% LSS 22 (
  echo [NoteDrop] Warning: Node.js %NODE_MAJOR% detected. Recommended: Node.js 22 or 24.
)

echo [NoteDrop] archive root: %ROOT%
echo [NoteDrop] starting receiver (Ctrl+C to stop) ...
echo.
if "%~2"=="" (
  node "%PC%\src\cli.mjs" --root "%ROOT%"
) else (
  node "%PC%\src\cli.mjs" --root "%ROOT%" --port "%~2"
)
