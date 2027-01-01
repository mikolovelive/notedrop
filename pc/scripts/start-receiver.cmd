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
  echo [NoteDrop] Node.js not found in PATH. Install Node.js first.
  exit /b 1
)

echo [NoteDrop] archive root: %ROOT%
echo [NoteDrop] starting receiver (Ctrl+C to stop) ...
echo.
if "%~2"=="" (
  node "%PC%\src\cli.mjs" --root "%ROOT%"
) else (
  node "%PC%\src\cli.mjs" --root "%ROOT%" --port "%~2"
)
