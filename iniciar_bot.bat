@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Magic Market Bot Manager (Simulacion)

echo Iniciando Magic Market Bot Manager (Simulacion)...
echo Pulsa Ctrl + C para detener el bot y el tunel Cloudflare.
echo.

node src/server.js

echo.
echo El proceso se ha detenido.
pause
