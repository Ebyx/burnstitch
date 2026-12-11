@echo off
title BurnStitch - Server Local
cd /d "%~dp0"

where node >nul 2>&1
if %errorlevel%==0 (
    echo Pornire BurnStitch cu Node.js...
    node server.js
    goto :eof
)

where python >nul 2>&1
if %errorlevel%==0 (
    echo Pornire BurnStitch cu Python...
    python server.py
    goto :eof
)

echo Pornire BurnStitch cu Windows PowerShell (fara instalari)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if %errorlevel% neq 0 pause
