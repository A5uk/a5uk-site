@echo off
setlocal
chcp 65001 >nul
if not exist "%~dp0remote_agent.ps1" (
  echo [错误] 未找到 remote_agent.ps1，请确认文件与本脚本在同一目录。
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0remote_agent.ps1"
echo.
pause
