@echo off
setlocal
if "%~1"=="" (
  echo Drag a NoteDrop ZIP backup onto restore-backup.cmd
  pause
  exit /b 1
)
set "ND_FILE=%~f1"
set "ND_BASE=%~dp0..\.."
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $dest=Join-Path $env:ND_BASE ('restored-'+(Get-Date -Format yyyyMMdd-HHmmss)); $dir=Join-Path $env:TEMP ([guid]::NewGuid().ToString()); try { Expand-Archive -LiteralPath $env:ND_FILE -DestinationPath $dir; node (Join-Path $env:ND_BASE 'pc/src/backup.mjs') $dir $dest; if ($LASTEXITCODE) {throw 'Backup verification or restore failed'} } finally {if (Test-Path -LiteralPath $dir) {Remove-Item -LiteralPath $dir -Recurse -Force}}"
if errorlevel 1 (
  echo Restore failed. Keep using the original data directory.
  pause
  exit /b 1
)
echo Restored into a separate folder. No existing files replaced.
pause
