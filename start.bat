@echo off
title LaserBurn Studio - Server Local
cd /d "%~dp0"

where node >nul 2>&1
if %errorlevel%==0 (
    echo Pornire LaserBurn Studio cu Node.js...
    node server.js
    goto :eof
)

where python >nul 2>&1
if %errorlevel%==0 (
    echo Pornire LaserBurn Studio cu Python...
    start "" "http://localhost:8765"
    python -m http.server 8765 --bind 127.0.0.1
    goto :eof
)

echo Pornire LaserBurn Studio cu Windows PowerShell (fara instalari)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if %errorlevel% neq 0 pause
