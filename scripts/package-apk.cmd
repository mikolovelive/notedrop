@echo off
REM Package the release APK into dist\ for delivery.
REM Called automatically by scripts\verify-android.cmd after a green build.
setlocal
cd /d "%~dp0.."
node android\tools\package-apk.mjs %*
exit /b %ERRORLEVEL%