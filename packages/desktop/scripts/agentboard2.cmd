@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0AgentBoard2.exe" --no-warnings "%~dp0resources\cli.cjs" %*
exit /b %errorlevel%
