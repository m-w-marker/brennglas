@echo off
rem Uninstaller: the page in the browser selects, nothing is removed before you confirm it there.
setlocal
cd /d "%~dp0app"
if exist "runtime\node\node.exe" set "PATH=%~dp0app\runtime\node;%PATH%"
call :nodeok || (echo Node.js 22.18 or newer was not found, so the uninstaller cannot start. Run install.bat once or delete the folder yourself. & pause & exit /b 1)
node server\src\install\uninstall.ts
rem Code 10: remove the portable Node as well, it was running until now.
if not "%errorlevel%"=="10" goto end
rmdir /s /q "runtime\node"
if exist "runtime\node" echo The folder app\runtime\node is still in use, please delete it yourself.
rem Without /s: goes only when empty.
rmdir "runtime" 2>nul
:end
pause
exit /b

:nodeok
where node >nul 2>nul || exit /b 1
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
exit /b %errorlevel%
