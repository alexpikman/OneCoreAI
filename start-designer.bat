@echo off
setlocal

cd /d "%~dp0"
if errorlevel 1 (
  echo [ERROR] Cannot open the OneCoreAI project directory.
  pause
  exit /b 1
)

echo.
echo ========================================
echo       OneCore Designer Launcher
echo ========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or is not available in PATH.
  echo Install Node.js 22 or newer, then run this file again.
  pause
  exit /b 1
)

node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 (
  echo [ERROR] Node.js 22 or newer is required.
  echo Current version:
  node --version
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm is not available in PATH.
  pause
  exit /b 1
)

if not exist "node_modules\vite" (
  echo [INFO] Project dependencies are missing. Installing them...
  call npm install --legacy-peer-deps
  if errorlevel 1 (
    echo.
    echo [ERROR] Dependency installation failed.
    pause
    exit /b 1
  )
)

echo [INFO] Starting OneCore Designer...
echo [INFO] The main OneCoreAI server must already be running.
echo [INFO] Close this window to stop the Designer development process.
echo.

call npm run designer:tauri:dev
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo [ERROR] Designer exited with code %EXIT_CODE%.
  echo Check that Rust and the Visual Studio C++ Build Tools are installed.
)

echo.
pause
exit /b %EXIT_CODE%
