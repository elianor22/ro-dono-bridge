@echo off
rem Double-click to install, set up, build and start ro-dono-bridge.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it at https://nodejs.org, then run this file again.
  pause
  exit /b 1
)
node scripts\start.mjs
pause
