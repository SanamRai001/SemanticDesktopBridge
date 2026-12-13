@echo off
rem Maple one-click launcher (local-only by default).
rem Starts the unified supervisor once, reuses a healthy instance, and opens the Control Center.
rem No secrets, no dependency installation, no process killing.
setlocal
set "MAPLE_ROOT=%~dp0"
set "MAPLE_LAUNCHER=%MAPLE_ROOT%packages\maple-gateway\scripts\start-maple.cjs"

where node >nul 2>nul
if errorlevel 1 (
  echo [Maple] Node.js 22 or newer is required, but "node" was not found on PATH.
  echo [Maple] Install Node.js from https://nodejs.org/ and run Maple again.
  pause
  endlocal
  exit /b 1
)

node "%MAPLE_LAUNCHER%" %*
set "MAPLE_EXIT=%ERRORLEVEL%"
if not "%MAPLE_EXIT%"=="0" (
  rem The launcher already showed a dialog for actionable failures; keep the console open
  rem briefly so a double-click user can read the exit code when no dialog appeared.
  echo [Maple] Launcher exited with code %MAPLE_EXIT%.
  pause
)
endlocal
exit /b %MAPLE_EXIT%
