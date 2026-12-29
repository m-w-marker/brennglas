@echo off
rem Starts ComfyUI (unless already running), backend and web, then the browser. ComfyUI folder: COMFY_DIR in app\.env
setlocal
cd /d "%~dp0app"
rem Portable Node from install.bat first; corepack fetches pnpm without a global install.
if exist "runtime\node\node.exe" set "PATH=%~dp0app\runtime\node;%PATH%"
set "COREPACK_ENABLE_DOWNLOAD_PROMPT=0"
if not exist "node_modules" (
  echo Brennglas is not set up yet - please run install.bat first.
  pause
  exit /b 1
)
rem After a Node.js update the database module needs a build for the new version.
node server\src\install\native.ts || (pause & exit /b 1)

set "PORT=3000"
if exist ".env" for /f "usebackq eol=# tokens=1,* delims==" %%a in (".env") do (
  if /i "%%a"=="COMFY_DIR" set "COMFY_DIR=%%~b"
  if /i "%%a"=="PORT" set "PORT=%%~b"
)

rem Covers need a small node of ours inside ComfyUI; must be in place before ComfyUI starts.
node server\src\install\comfy-node.ts

call :listening 8188
if not errorlevel 1 (
  echo ComfyUI is already running.
) else if not defined COMFY_DIR (
  echo COMFY_DIR is missing in app\.env - please start ComfyUI yourself.
) else if not exist "%COMFY_DIR%\python_embeded\python.exe" (
  echo No ComfyUI in "%COMFY_DIR%" - check the path in app\.env.
) else (
  echo Starting ComfyUI ...
  start "ComfyUI" /d "%COMFY_DIR%" "%COMFY_DIR%\python_embeded\python.exe" -s ComfyUI\main.py --windows-standalone-build --disable-auto-launch
)

rem Backend und Web einzeln: laeuft nur einer noch, scheitert der andere sonst am Port und reisst ihn mit (--parallel)
rem Direkt per corepack statt "pnpm dev": das Skript dev riefe pnpm ohne corepack auf, das fehlt ohne globales pnpm
rem Ein belegter Port ist nicht Brennglas: eine andere Vite-App auf localhost (::1) hielt 5173, der Browser fand nichts
set "BACKEND_URL=http://127.0.0.1:%PORT%/api/models"
set "WEB_URL=http://127.0.0.1:5173/"
call :ours "%BACKEND_URL%" "vendor"
if not errorlevel 1 (
  echo Brennglas backend is already running.
) else (
  call :listening %PORT%
  if not errorlevel 1 (call :taken %PORT% & exit /b 1)
  echo Starting Brennglas backend ...
  start "Brennglas backend" cmd /k corepack pnpm --filter @brennglas/server dev
)
call :ours "%WEB_URL%" "<title>Brennglas</title>"
if not errorlevel 1 (
  echo Brennglas web is already running.
) else (
  call :listening 5173
  if not errorlevel 1 (call :taken 5173 & exit /b 1)
  echo Starting Brennglas web ...
  start "Brennglas web" cmd /k corepack pnpm --filter @brennglas/web dev
)

rem Wait for web and backend (the page fails without the backend); ComfyUI is joined later by the backend itself.
echo Waiting for the web interface and the backend ...
for /l %%i in (1,1,60) do (
  call :ours "%WEB_URL%" "<title>Brennglas</title>"
  if not errorlevel 1 (
    call :ours "%BACKEND_URL%" "vendor"
    if not errorlevel 1 goto open
  )
  timeout /t 1 /nobreak >nul
)
echo Brennglas not reachable - check the "Brennglas backend" and "Brennglas web" windows.
pause
exit /b 1

:open
start "" http://127.0.0.1:5173
exit /b 0

:listening
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort %1 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
exit /b %errorlevel%

:ours
powershell -NoProfile -Command "try { $r = Invoke-WebRequest '%~1' -UseBasicParsing -TimeoutSec 3; if ($r.Content.Contains('%~2')) { exit 0 } } catch {}; exit 1"
exit /b %errorlevel%

:taken
echo Port %1 is used by another program, not by Brennglas. Close that program (or move it to another port) and start again.
pause
exit /b 0
