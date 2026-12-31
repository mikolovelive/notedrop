@echo off
REM ============================================================
REM  Generate the project-local debug/release keystore (sideload only).
REM  ASCII only.
REM
REM  Why a project-local keystore: keeps %USERPROFILE%\.android untouched
REM  (sandbox-friendly) and makes debug/release share one signature so that
REM  a single phone can upgrade either build over the other.
REM ============================================================
setlocal
set ROOT=%~dp0..
set KS=%ROOT%\keystore\notes.jks
set ALIAS=notes
set PASS=yukanotes

if exist "%KS%" (
  echo [keystore] already exists: %KS%
  exit /b 0
)

set "KEYTOOL=keytool.exe"
if not defined JAVA_HOME if exist "C:\Program Files\Java\jdk-17\bin\keytool.exe" set "JAVA_HOME=C:\Program Files\Java\jdk-17"
if defined JAVA_HOME set "KEYTOOL=%JAVA_HOME%\bin\keytool.exe"
if not exist "%ROOT%\keystore" mkdir "%ROOT%\keystore"

"%KEYTOOL%" -genkeypair -v ^
  -keystore "%KS%" ^
  -alias %ALIAS% ^
  -keyalg RSA -keysize 2048 -validity 10000 ^
  -storepass %PASS% -keypass %PASS% ^
  -dname "CN=NoteDrop, OU=Personal, O=Yuka, L=Local, ST=Local, C=CN"

if errorlevel 1 (
  echo [keystore] generation FAILED
  exit /b 1
)
echo [keystore] created: %KS%
