@echo off
REM RestroBill Windows Setup Script
REM *** FOR DEVELOPERS ONLY. Never give this to a client. Clients double-click RestroBill-Setup.exe (see docs/INSTALLER.md). ***
REM Run as Administrator.
REM Set RESTROBILL_CI_MODE=1 to skip the final pause (CI / automation).

setlocal EnableDelayedExpansion

for %%i in ("%~dp0..") do set "APP_DIR=%%~fi"
if not defined DATA_DIR set "DATA_DIR=%APP_DIR%\data"
if not defined LOG_DIR  set "LOG_DIR=%APP_DIR%\logs"
set SERVICE_NAME=RestroBill
if not defined PORT set "PORT=3000"

echo ===================================================
echo  RestroBill Windows Setup
echo ===================================================

REM ── Check Node.js ────────────────────────────────────
where node >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo ERROR: Node.js not found. Install from https://nodejs.org ^(LTS ^>= 20^)
    exit /b 1
)

REM ── Check pnpm ───────────────────────────────────────
where pnpm >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo Installing pnpm 10.28.0 ...
    call npm install -g pnpm@10.28.0
    if errorlevel 1 (
        echo ERROR: pnpm install failed.
        exit /b 1
    )
)

REM ── Check nssm ───────────────────────────────────────
where nssm >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo ERROR: NSSM not found.
    echo Download from https://nssm.cc/download and add to PATH.
    exit /b 1
)

REM ── Create data directories ──────────────────────────
if not exist "%DATA_DIR%"               mkdir "%DATA_DIR%"
if not exist "%DATA_DIR%\backups"       mkdir "%DATA_DIR%\backups"
if not exist "%DATA_DIR%\whatsapp-auth" mkdir "%DATA_DIR%\whatsapp-auth"
if not exist "%LOG_DIR%"                mkdir "%LOG_DIR%"

REM ── Create .env if missing ───────────────────────────
if not exist "%APP_DIR%\.env" (
    echo Creating .env with random JWT_SECRET...

    REM  RandomNumberGenerator.Create^(^) + GetBytes work in PS 5.1 and PS 7+.
    REM  -replace [char]45 removes hyphens without using single-quote literals,
    REM  which would break the for-loop single-quote delimiters.
    for /f "delims=" %%r in ('powershell -NoProfile -Command ^
        "$r=[System.Security.Cryptography.RandomNumberGenerator]::Create();$b=New-Object byte[] 48;$r.GetBytes($b);[System.BitConverter]::ToString($b) -replace [char]45" 2^>nul') do set "RAND_SECRET=%%r"

    if not defined RAND_SECRET set "RAND_SECRET=CHANGE_THIS_TO_A_RANDOM_SECRET_NOW"

    REM  Use delayed expansion ^(!RAND_SECRET!^) so the variable is read at
    REM  run-time, not at block-parse time (which would expand it to empty).
    (
        echo DATA_DIR=%DATA_DIR%
        echo PORT=%PORT%
        echo JWT_SECRET=!RAND_SECRET!
    ) > "%APP_DIR%\.env"

    echo JWT_SECRET written to .env ^(keep it secret^).
)

REM ── Install dependencies and build ───────────────────
cd /d "%APP_DIR%"

echo.
echo Installing dependencies...
call pnpm install --frozen-lockfile
if errorlevel 1 (
    echo.
    echo ERROR: pnpm install failed. See output above.
    exit /b 1
)

echo.
echo Building shared package...
call pnpm --filter @restrobill/shared build
if errorlevel 1 (
    echo.
    echo ERROR: shared package build failed.
    exit /b 1
)

echo.
echo Building web app...
call pnpm --filter @restrobill/web build
if errorlevel 1 (
    echo.
    echo ERROR: web app build failed.
    exit /b 1
)

echo.
echo Building server...
call pnpm --filter @restrobill/server build
if errorlevel 1 (
    echo.
    echo ERROR: server build failed.
    exit /b 1
)

REM ── Open firewall port ───────────────────────────────
echo.
echo Opening firewall port %PORT%...
netsh advfirewall firewall delete rule name="RestroBill" >nul 2>&1
netsh advfirewall firewall add rule name="RestroBill" dir=in action=allow protocol=TCP localport=%PORT%

REM ── Install Windows service via nssm ─────────────────
echo.
echo Installing Windows service: %SERVICE_NAME%...
nssm stop   %SERVICE_NAME% >nul 2>&1
nssm remove %SERVICE_NAME% confirm >nul 2>&1

set NODE_EXE=
for /f "delims=" %%i in ('where node') do (
    if not defined NODE_EXE set "NODE_EXE=%%i"
)

nssm install %SERVICE_NAME% "%NODE_EXE%"
nssm set %SERVICE_NAME% AppDirectory   "%APP_DIR%"
nssm set %SERVICE_NAME% AppParameters  "%APP_DIR%\apps\server\dist\main.js"
nssm set %SERVICE_NAME% AppStdout      "%LOG_DIR%\restrobill.log"
nssm set %SERVICE_NAME% AppStderr      "%LOG_DIR%\restrobill-error.log"
nssm set %SERVICE_NAME% AppRotateFiles 1
nssm set %SERVICE_NAME% AppRotateSeconds 86400
nssm set %SERVICE_NAME% Start          SERVICE_AUTO_START
nssm set %SERVICE_NAME% DisplayName    "RestroBill POS Server"
nssm set %SERVICE_NAME% Description    "RestroBill Restaurant POS – NestJS server"

REM  Read JWT_SECRET from .env.  tokens=1,* preserves values that contain '='.
for /f "tokens=1,* delims==" %%a in ('findstr /i "^JWT_SECRET=" "%APP_DIR%\.env"') do set "JWT_SECRET=%%b"
nssm set %SERVICE_NAME% AppEnvironmentExtra "DATA_DIR=%DATA_DIR%" "PORT=%PORT%" "JWT_SECRET=%JWT_SECRET%"

echo.
echo Starting service...
nssm start %SERVICE_NAME%
if errorlevel 1 (
    echo.
    echo ERROR: Service failed to start.
    nssm status %SERVICE_NAME%
    if exist "%LOG_DIR%\restrobill.log"       type "%LOG_DIR%\restrobill.log"
    if exist "%LOG_DIR%\restrobill-error.log"  type "%LOG_DIR%\restrobill-error.log"
    exit /b 1
)

echo.
echo ===================================================
echo  Setup complete!
echo ===================================================
echo.
echo Admin panel : http://localhost:%PORT%/admin
echo POS panel   : http://localhost:%PORT%/pos
echo Waiter URL  : http://localhost:%PORT%/waiter
echo.
echo IMPORTANT:
echo   1. Keep .env private – it contains JWT_SECRET ^(auto-generated^).
echo   2. Login with any user shown, PIN = 0000, then change PIN immediately.
echo   3. Go to Admin ^> Settings and fill in restaurant details.
echo   4. Add tables, menu categories, and menu items.
echo   5. For WhatsApp: go to Admin ^> WhatsApp and scan the QR.
echo.
echo To view logs: type "%LOG_DIR%\restrobill.log"
echo To restart:   nssm restart %SERVICE_NAME%
echo To stop:      nssm stop %SERVICE_NAME%
echo.

if defined RESTROBILL_CI_MODE (
    echo [CI] RESTROBILL_CI_MODE set – skipping pause.
) else (
    pause
)
