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
REM  Offline by design: this machine cannot reach Google Maven / npm, so the build
REM  reuses the Gradle dependency cache already populated by projects\native-app.
REM  If that cache is missing, the build WILL fail - that is expected and honest.
REM ============================================================
setlocal
set ROOT=%~dp0..
set TASK=%~1
if "%TASK%"=="" set TASK=debug

set JAVA_HOME=C:\Program Files\Java\jdk-17

if not defined ANDROID_HOME if exist "%LOCALAPPDATA%\Android\Sdk" set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
set ANDROID_SDK_ROOT=%ANDROID_HOME%
set ANDROID_USER_HOME=%ROOT%\.android
set ANDROID_PREFS_ROOT=
set ANDROID_SDK_HOME=

REM Shared dependency cache + project-local Gradle home fallback
if exist "%ROOT%\.gradle-home\caches" (
  set GRADLE_USER_HOME=%ROOT%\.gradle-home
) else (
  set GRADLE_USER_HOME=%ROOT%\.gradle-home
)
set TEMP=%ROOT%\.tmp
set TMP=%ROOT%\.tmp
set JAVA_TOOL_OPTIONS=-Djava.io.tmpdir=%ROOT%\.tmp
if not exist "%ANDROID_HOME%\platforms\android-34" (
  echo Android SDK platform 34 not found: "%ANDROID_HOME%"
  exit /b 1
)
if not exist "%JAVA_HOME%\bin\java.exe" (
  echo JDK 17 not found: "%JAVA_HOME%"
  exit /b 1
)
if not exist "%ANDROID_USER_HOME%" mkdir "%ANDROID_USER_HOME%"
if not exist "%TEMP%" mkdir "%TEMP%"

if not exist "%ROOT%\keystore\notes.jks" call "%ROOT%\scripts\make-keystore.cmd"

set OFFLINE=--offline
REM The cached Maven AAPT2 cannot start on this host; the SDK copy is verified.
set "AAPT_OVERRIDE=-Pandroid.aapt2FromMavenOverride=%ANDROID_HOME%\build-tools\34.0.0\aapt2.exe"
if not exist "%ANDROID_HOME%\build-tools\34.0.0\aapt2.exe" (
  echo AAPT2 not found in SDK build-tools 34.0.0.
  exit /b 1
)
pushd "%ROOT%"

if /I "%TASK%"=="clean" (
  echo [clean] removing build outputs ...
  call gradlew.bat clean --console=plain %OFFLINE% "%AAPT_OVERRIDE%"
  popd
  exit /b 0
)

if /I "%TASK%"=="check" (
  echo [check] pure-JVM logic check ...
  call gradlew.bat :app:logicCheck --console=plain %OFFLINE% "%AAPT_OVERRIDE%"
  if errorlevel 1 goto :err
  popd
  exit /b 0
)

if /I "%TASK%"=="verify" (
  echo [verify 1/3] pure-JVM logic check ...
  call gradlew.bat :app:logicCheck --console=plain %OFFLINE% "%AAPT_OVERRIDE%"
  if errorlevel 1 goto :err
  echo [verify 2/3] release APK with R8 ...
  call gradlew.bat :app:assembleRelease --console=plain %OFFLINE% "%AAPT_OVERRIDE%"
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
  call gradlew.bat :app:assembleRelease --console=plain %OFFLINE% "%AAPT_OVERRIDE%"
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
call gradlew.bat :app:assembleDebug --console=plain %OFFLINE% "%AAPT_OVERRIDE%"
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
