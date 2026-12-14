@echo off
REM RestroBill Windows Setup Script
REM Run as Administrator
REM Requirements: Node.js 20+, pnpm, nssm

setlocal

set APP_DIR=%~dp0..
set DATA_DIR=%APP_DIR%\data
set LOG_DIR=%APP_DIR%\logs
set SERVICE_NAME=RestroBill
set PORT=3000

echo ===================================================
echo  RestroBill Windows Setup
echo ===================================================

REM Check Node.js
where node >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo ERROR: Node.js not found. Install from https://nodejs.org (LTS ^>= 20)
    pause & exit /b 1
)

REM Check pnpm
where pnpm >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo Installing pnpm...
    npm install -g pnpm@10.28.0
)

REM Check nssm
where nssm >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo ERROR: NSSM not found.
    echo Download from https://nssm.cc/download and add to PATH.
    pause & exit /b 1
)

REM Create data directories
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"
if not exist "%DATA_DIR%\backups" mkdir "%DATA_DIR%\backups"
if not exist "%DATA_DIR%\whatsapp-auth" mkdir "%DATA_DIR%\whatsapp-auth"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"

REM Create .env if missing
if not exist "%APP_DIR%\.env" (
    echo Creating .env with random JWT_SECRET ...
    for /f "delims=" %%r in ('powershell -NoProfile -Command "[System.BitConverter]::ToString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(48)).Replace('-','')" 2^>nul') do set RAND_SECRET=%%r
    if not defined RAND_SECRET set RAND_SECRET=CHANGE_THIS_TO_A_RANDOM_SECRET_NOW
    (
        echo DATA_DIR=%DATA_DIR%
        echo PORT=%PORT%
        echo JWT_SECRET=%RAND_SECRET%
    ) > "%APP_DIR%\.env"
    echo JWT_SECRET written to .env (keep it secret^).
)

REM Install dependencies and build
cd /d "%APP_DIR%"
echo Installing dependencies...
call pnpm install --frozen-lockfile
echo Building shared package...
call pnpm --filter @restrobill/shared build
echo Building web app...
call pnpm --filter @restrobill/web build
echo Building server...
call pnpm --filter @restrobill/server build

REM Open firewall port
echo Opening firewall port %PORT%...
netsh advfirewall firewall delete rule name="RestroBill" >nul 2>&1
netsh advfirewall firewall add rule name="RestroBill" dir=in action=allow protocol=TCP localport=%PORT%

REM Install Windows service
echo Installing Windows service: %SERVICE_NAME%...
nssm stop %SERVICE_NAME% >nul 2>&1
nssm remove %SERVICE_NAME% confirm >nul 2>&1

set NODE_EXE=
for /f "delims=" %%i in ('where node') do set NODE_EXE=%%i

nssm install %SERVICE_NAME% "%NODE_EXE%"
nssm set %SERVICE_NAME% AppDirectory "%APP_DIR%"
nssm set %SERVICE_NAME% AppParameters "%APP_DIR%\apps\server\dist\main.js"
nssm set %SERVICE_NAME% AppEnvironmentExtra "DATA_DIR=%DATA_DIR%" "PORT=%PORT%"
nssm set %SERVICE_NAME% AppStdout "%LOG_DIR%\restrobill.log"
nssm set %SERVICE_NAME% AppStderr "%LOG_DIR%\restrobill-error.log"
nssm set %SERVICE_NAME% AppRotateFiles 1
nssm set %SERVICE_NAME% AppRotateSeconds 86400
nssm set %SERVICE_NAME% Start SERVICE_AUTO_START
nssm set %SERVICE_NAME% DisplayName "RestroBill POS Server"
nssm set %SERVICE_NAME% Description "RestroBill Restaurant POS – NestJS server"

REM Read JWT_SECRET from .env
for /f "tokens=2 delims==" %%a in ('findstr /i "JWT_SECRET" "%APP_DIR%\.env"') do set JWT_SECRET=%%a
nssm set %SERVICE_NAME% AppEnvironmentExtra "DATA_DIR=%DATA_DIR%" "PORT=%PORT%" "JWT_SECRET=%JWT_SECRET%"

echo Starting service...
nssm start %SERVICE_NAME%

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
echo   1. Keep .env private – it contains the JWT_SECRET (auto-generated).
echo   2. Login with any user shown, PIN = 0000, then change PIN immediately
echo   3. Go to Admin ^> Settings and fill in restaurant details
echo   4. Add tables, menu categories, and menu items
echo   5. For WhatsApp: go to Admin ^> WhatsApp and scan the QR
echo.
echo To view logs: type "%LOG_DIR%\restrobill.log"
echo To restart:   nssm restart %SERVICE_NAME%
echo To stop:      nssm stop %SERVICE_NAME%
echo.
pause
