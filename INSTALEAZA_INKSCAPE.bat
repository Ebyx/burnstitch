@echo off
title BurnStitch - Instalare in Inkscape
cd /d "%~dp0"
echo ============================================================
echo   BurnStitch - Instalare Automata in Inkscape
echo   (Panou Laser Auto-Sync Ctrl+S + Elna 830L + Profil AI)
echo ============================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0inkscape-integration\instaleaza_in_inkscape.ps1"
echo.
if %errorlevel%==0 (
    echo GATA! Poti inchide aceasta fereastra si reporni Inkscape.
) else (
    echo A aparut o eroare la instalare. Verifica mesajul de mai sus.
)
echo.
pause
