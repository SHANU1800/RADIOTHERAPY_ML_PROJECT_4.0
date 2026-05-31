@echo off
setlocal EnableExtensions

REM Launch FastAPI backend + Vite frontend from repository root.
REM Usage:
REM   run_backend_and_frontend.bat
REM   run_backend_and_frontend.bat --check

set "ROOT=%~dp0"
cd /d "%ROOT%" || (
	echo [ERROR] Could not switch to repository root: "%ROOT%"
	exit /b 1
)

set "CHECK_ONLY=0"
if /I "%~1"=="--check" set "CHECK_ONLY=1"

echo [INFO] Running prerequisite checks...

if not exist "%ROOT%backend\requirements.txt" (
	echo [ERROR] backend\requirements.txt not found.
	exit /b 1
)

if not exist "%ROOT%frontend\package.json" (
	echo [ERROR] frontend\package.json not found.
	exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
	echo [ERROR] npm is not available in PATH. Install Node.js and retry.
	exit /b 1
)

set "PY_CMD="
if exist "%ROOT%backend\venv\Scripts\python.exe" (
    set "PY_CMD=%ROOT%backend\venv\Scripts\python.exe"
) else if exist "%ROOT%backend\.venv\Scripts\python.exe" (
    set "PY_CMD=%ROOT%backend\.venv\Scripts\python.exe"
)

if not defined PY_CMD (
    where py >nul 2>nul
    if not errorlevel 1 set "PY_CMD=py -3"
)

if not defined PY_CMD (
    where python >nul 2>nul
    if not errorlevel 1 set "PY_CMD=python"
)

if not defined PY_CMD (
	echo [ERROR] Python is not available in PATH. Install Python 3 and retry.
	exit /b 1
)

if not exist "%ROOT%frontend\node_modules" (
	echo [WARN] frontend\node_modules is missing. Running "npm install"...
	pushd "%ROOT%frontend"
	call npm install
	popd
)

if "%CHECK_ONLY%"=="1" (
	echo [OK] Checks passed.
	echo [OK] Backend URL:  http://localhost:8000
	echo [OK] Frontend URL: http://localhost:7575
	exit /b 0
)

echo [INFO] Starting FastAPI backend on http://localhost:8000 ...
start "rdt-backend" /D "%ROOT%" cmd /k %PY_CMD% -m uvicorn backend.app.main:app --reload --host 0.0.0.0 --port 8000

echo [INFO] Starting React frontend on http://localhost:7575 ...
start "rdt-frontend" /D "%ROOT%frontend" cmd /k npm run dev

echo [DONE] Launch commands started in separate terminals.
echo [DONE] Open: http://localhost:7575

endlocal

