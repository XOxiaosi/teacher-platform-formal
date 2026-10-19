@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-docker-preview.ps1" %*
if errorlevel 1 (
  echo Docker preview failed. Existing preview data and keys were preserved.
  pause
  exit /b 1
)
endlocal
