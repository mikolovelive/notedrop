@echo off
setlocal
REM Usage: start-bridge.cmd PRIVATE_CONFIG_JSON [LOCAL_PORT] [ARCHIVE_ROOT]
if "%~1"=="" (
  echo Usage: start-bridge.cmd PRIVATE_CONFIG_JSON [LOCAL_PORT] [ARCHIVE_ROOT]
  exit /b 1
)
set "BRIDGE_PORT=%~2"
if "%BRIDGE_PORT%"=="" set "BRIDGE_PORT=18788"
set "BRIDGE_ROOT=%~3"
if "%BRIDGE_ROOT%"=="" set "BRIDGE_ROOT=%~dp0..\..\data"
node "%~dp0..\src\relay-client.mjs" --root "%BRIDGE_ROOT%" --config "%~f1" --local-port "%BRIDGE_PORT%"
