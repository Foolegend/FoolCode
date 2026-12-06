@echo off
rem FoolCode launcher shim (Windows cmd / PowerShell).
rem
rem Locates bun, then hands off to scripts\FoolCode.ts, which resolves the
rem launch mode and starts the CLI from the repository root.
rem
rem Usage:
rem   FoolCode                 Start in the configured (default) mode
rem   FoolCode <args...>       Forward args to the CLI
rem   FoolCode --mode <mode>   Start in a specific mode for this run
rem   FoolCode --modes         List the available modes
setlocal EnableExtensions

rem Switch the console to UTF-8 so the launcher's Chinese output renders.
chcp 65001 >nul 2>&1

for %%I in ("%~dp0..") do set "FOOLCODE_ROOT=%%~fI"

set "FOOLCODE_BUN_EXE="
if defined FOOLCODE_BUN if exist "%FOOLCODE_BUN%" set "FOOLCODE_BUN_EXE=%FOOLCODE_BUN%"
if not defined FOOLCODE_BUN_EXE if exist "%APPDATA%\npm\node_modules\bun\bin\bun.exe" set "FOOLCODE_BUN_EXE=%APPDATA%\npm\node_modules\bun\bin\bun.exe"
if not defined FOOLCODE_BUN_EXE if exist "%USERPROFILE%\.bun\bin\bun.exe" set "FOOLCODE_BUN_EXE=%USERPROFILE%\.bun\bin\bun.exe"
if not defined FOOLCODE_BUN_EXE for /f "delims=" %%B in ('where bun 2^>nul') do if not defined FOOLCODE_BUN_EXE set "FOOLCODE_BUN_EXE=%%B"

if not defined FOOLCODE_BUN_EXE (
  >&2 echo [error] Bun not found. Install it from https://bun.sh
  endlocal
  exit /b 1
)

"%FOOLCODE_BUN_EXE%" "%FOOLCODE_ROOT%\scripts\FoolCode.ts" %*
set "FOOLCODE_EXIT=%ERRORLEVEL%"
endlocal & exit /b %FOOLCODE_EXIT%
