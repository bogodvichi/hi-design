@echo off
setlocal
cd /d "%~dp0"
node server.ts --open
if errorlevel 1 pause
