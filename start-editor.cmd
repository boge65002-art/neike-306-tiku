@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if not errorlevel 1 goto :use_node

set "QUARK_NODE=%LOCALAPPDATA%\Quark\User Data\quark-agent\resources\bins\node.exe"
if exist "%QUARK_NODE%" goto :use_quark

echo Node.js 18+ not found. Please install Node.js and try again.
pause
exit /b 1

:use_node
node scripts\question-editor\server.mjs --open %*
goto :check

:use_quark
"%QUARK_NODE%" scripts\question-editor\server.mjs --open %*
goto :check

:check
if errorlevel 1 (
  echo.
  echo Editor server exited with an error. See the message above.
  pause
)
endlocal
