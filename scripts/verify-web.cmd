@echo off
setlocal
pushd "%~dp0.."
node pc\tests\web-test.mjs
set "CHECK_EXIT=%ERRORLEVEL%"
popd
exit /b %CHECK_EXIT%
