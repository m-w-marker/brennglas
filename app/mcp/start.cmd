@echo off
rem MCP-Start fuer Claude Code: portables Node aus install.bat vor dem System-Node.
if exist "%~dp0..\runtime\node\node.exe" set "PATH=%~dp0..\runtime\node;%PATH%"
node "%~dp0src\index.ts"
