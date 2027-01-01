@echo off
REM ============================================================
REM  NoteDrop (SuiJi) - one-click APK build (Windows)
REM  ASCII only: cmd.exe here is GBK and mangles UTF-8 batch text.
REM
REM  Usage:
REM    scripts\build-apk.cmd              -> debug APK
REM    scripts\build-apk.cmd release      -> release APK (R8 minified)
REM    scripts\build-apk.cmd check        -> pure-JVM logic check (no APK, no device)
REM    scripts\build-apk.cmd clean        -> delete build outputs
REM    scripts\build-apk.cmd verify       -> logicCheck + release + APK identity scan
REM
REM  Set NOTEDROP_OFFLINE=1 to reuse an existing dependency cache.
setlocal
set "ROOT=%~dp0.."
set "TASK=%~1"
if not defined TASK set TASK=debug
if exist "%ROOT%\local-build.cmd" call "%ROOT%\local-build.cmd"
if not defined JAVA_HOME if exist "C:\Program Files\Java\jdk-17\bin\java.exe" set "JAVA_HOME=C:\Program Files\Java\jdk-17"
if not defined ANDROID_HOME set "ANDROID_HOME=%ANDROID_SDK_ROOT%"
if not defined ANDROID_HOME set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
set "ANDROID_SDK_ROOT=%ANDROID_HOME%"
if not defined GRADLE_USER_HOME if exist "%ROOT%\.gradle-home\caches" set "GRADLE_USER_HOME=%ROOT%\.gradle-home"
if not exist "%ANDROID_HOME%" (
  echo Android SDK not found: "%ANDROID_HOME%"
  exit /b 1
)
if not exist "%ROOT%\keystore\notes.jks" call "%ROOT%\scripts\make-keystore.cmd"
if not exist "%ROOT%\keystore\notes.jks" exit /b 1
set "OFFLINE="
if "%NOTEDROP_OFFLINE%"=="1" set "OFFLINE=--offline"
set "AAPT_OVERRIDE="
if not defined NOTEDROP_AAPT2 for /f "delims=" %%D in ('dir /b /ad /o-n "%ANDROID_HOME%\build-tools" 2^>nul') do if not defined NOTEDROP_AAPT2 if exist "%ANDROID_HOME%\build-tools\%%D\aapt2.exe" set "NOTEDROP_AAPT2=%ANDROID_HOME%\build-tools\%%D\aapt2.exe"
if defined NOTEDROP_AAPT2 set AAPT_OVERRIDE="-Pandroid.aapt2FromMavenOverride=%NOTEDROP_AAPT2%"
pushd "%ROOT%"

if /I "%TASK%"=="clean" (
  echo [clean] removing build outputs ...
  call gradlew.bat clean --console=plain %OFFLINE% %AAPT_OVERRIDE%
  if errorlevel 1 goto :err
  popd
  exit /b 0
)

if /I "%TASK%"=="check" (
  echo [check] pure-JVM logic check ...
  call gradlew.bat :app:logicCheck --console=plain %OFFLINE% %AAPT_OVERRIDE%
  if errorlevel 1 goto :err
  popd
  exit /b 0
)

if /I "%TASK%"=="verify" (
  echo [verify 1/3] pure-JVM logic check ...
  call gradlew.bat :app:logicCheck --console=plain %OFFLINE% %AAPT_OVERRIDE%
  if errorlevel 1 goto :err
  echo [verify 2/3] release APK with R8 ...
  call gradlew.bat :app:assembleRelease --console=plain %OFFLINE% %AAPT_OVERRIDE%
  if errorlevel 1 goto :err
  echo [verify 3/3] APK identity / permission scan ...
  call node tools\check-apk.mjs --expect-release
  if errorlevel 1 goto :err
  popd
  echo.
  echo ============================================================
  echo  VERIFY OK: logic + release + package scan
  echo ============================================================
  exit /b 0
)

if /I "%TASK%"=="release" (
  echo [build] release APK with R8 ...
  call gradlew.bat :app:assembleRelease --console=plain %OFFLINE% %AAPT_OVERRIDE%
  if errorlevel 1 goto :err
  echo [build] APK identity / permission scan ...
  call node tools\check-apk.mjs --expect-release
  if errorlevel 1 goto :err
  popd
  echo.
  echo ============================================================
  echo  BUILD OK: app\build\outputs\apk\release\app-release.apk
  echo ============================================================
  exit /b 0
)

echo [build] debug APK ...
call gradlew.bat :app:assembleDebug --console=plain %OFFLINE% %AAPT_OVERRIDE%
if errorlevel 1 goto :err
popd
echo.
echo ============================================================
echo  BUILD OK: app\build\outputs\apk\debug\app-debug.apk
echo ============================================================
exit /b 0

:err
popd
echo.
echo  BUILD FAILED - see the log above.
exit /b 1
