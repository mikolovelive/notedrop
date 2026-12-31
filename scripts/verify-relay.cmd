@echo off
setlocal
pushd "%~dp0.."
node relay\tests\relay-test.mjs
set "CHECK_EXIT=%ERRORLEVEL%"
popd
exit /b %CHECK_EXIT%
