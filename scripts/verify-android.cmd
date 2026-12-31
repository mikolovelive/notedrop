@echo off
REM ============================================================
REM  NoteDrop (SuiJi) - verify the Android half
REM
REM    1. pure-JVM logic check  (no emulator, no device needed)
REM    2. release APK build with R8
REM    3. APK identity / permission scan on the built artifact
REM
REM  Requires the offline Gradle cache. If the cache is missing the
REM  build fails honestly: this machine cannot reach Google Maven.
REM
REM  ASCII only: cmd.exe here is GBK and mangles UTF-8 batch text.
REM ============================================================
setlocal
set HERE=%~dp0
set ROOT=%HERE%..
set ANDROID=%ROOT%\android

if not exist "%ANDROID%\gradlew.bat" (
  echo [verify-android] gradlew.bat not found in "%ANDROID%"
  exit /b 1
)

pushd "%ANDROID%"
call scripts\build-apk.cmd verify
set RC=%ERRORLEVEL%
popd

if not "%RC%"=="0" (
  echo.
  echo ============================================================
  echo  VERIFY-ANDROID FAILED
  echo ============================================================
  exit /b 1
)

echo.
echo ============================================================
echo [verify 4/4] packaging release APK into dist\ ...
node "%ROOT%\android\tools\package-apk.mjs"
if errorlevel 1 (
  echo.
  echo ============================================================
  echo  PACKAGING FAILED - dist was not updated
  echo ============================================================
  exit /b 1
)

echo.
echo ============================================================
echo  VERIFY-ANDROID OK
echo    logic report : android\app\build\logic-check-report.txt
echo    release APK  : android\app\build\outputs\apk\release\app-release.apk
echo    delivered to : dist  (installable APK + SHA256SUMS.txt + README.txt)
echo ============================================================
exit /b 0

