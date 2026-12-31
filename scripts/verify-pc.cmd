@echo off
REM ============================================================
REM  NoteDrop (SuiJi) - verify the PC (receiver) half
REM
REM  Runs the in-process self-test suite. It covers the wire protocol,
REM  the on-disk store, incremental sync cursors, the exporter and the
REM  zip writer. No network access needed beyond 127.0.0.1.
REM
REM  ASCII only: cmd.exe here is GBK and mangles UTF-8 batch text.
REM ============================================================
setlocal
set HERE=%~dp0
set ROOT=%HERE%..
pushd "%ROOT%"

where node >nul 2>nul
if errorlevel 1 (
  echo [verify-pc] Node.js not found in PATH.
  exit /b 1
)

echo [verify-pc] node version:
node --version
echo.
echo [verify-pc] running self-test suite ...
echo.
node pc\tests\self-test.mjs
if errorlevel 1 goto :err

popd
echo.
echo ============================================================
echo  VERIFY-PC OK
echo ============================================================
exit /b 0

:err
popd
echo.
echo ============================================================
echo  VERIFY-PC FAILED
echo ============================================================
exit /b 1

