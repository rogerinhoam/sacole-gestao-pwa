@echo off
title Sacole Facil PWA - Servidor Local
echo Iniciando servidor local em http://localhost:4173/ ...
start "" "http://localhost:4173/"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\serve.ps1" -Port 4173
pause
