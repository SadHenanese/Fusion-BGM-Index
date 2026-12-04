@echo off
cd /d "%~dp0"

echo ============================================
echo   BGM Finder - Find bgm I like
echo ============================================
echo.

REM Clear host-injected env vars, otherwise Electron starts as plain Node and fails
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "NODE_ENV=production"

echo Starting BGM Finder, please wait...
echo (Backend service will start automatically)

"%~dp0node_modules\electron\dist\electron.exe" .

echo.
echo BGM Finder has exited.
pause
