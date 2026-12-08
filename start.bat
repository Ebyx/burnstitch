@echo off
title LaserBrodery - Server Local
cd /d "%~dp0"

where node >nul 2>&1
if %errorlevel%==0 (
    echo Pornire LaserBrodery cu Node.js...
    node server.js
    goto :eof
)

where python >nul 2>&1
if %errorlevel%==0 (
    echo Pornire LaserBrodery cu Python...
    start "" "http://localhost:8765"
    python -m http.server 8765 --bind 127.0.0.1
    goto :eof
)

echo Pornire LaserBrodery cu Windows PowerShell (fara instalari)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if %errorlevel% neq 0 pause
