@echo off
chcp 65001 >nul 2>&1

:: 自动提权为管理员
net session >nul 2>&1 || (powershell -Command "Start-Process -FilePath '%~f0' -Verb RunAs" & exit /b)

echo [1/2] 关闭 7003 端口...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":7003" ^| findstr "LISTENING"') do taskkill /PID %%a /F >nul 2>&1

echo [2/2] npm run stop...
call npm run stop

echo 完成。
timeout /t 2 >nul
