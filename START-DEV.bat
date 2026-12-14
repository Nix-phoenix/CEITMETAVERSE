@echo off
setlocal

echo ==========================================
echo  CEIT METAVERSE AND GAME - Development Setup
echo ==========================================
echo.

set "SCRIPT_DIR=%~dp0"
set "BACKEND_DIR=%SCRIPT_DIR%Script\DataBase"
set "FRONTEND_FILE=%SCRIPT_DIR%WebPage\HomePage.html"

where node >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js is not installed or not in PATH.
    echo Please install Node.js from https://nodejs.org/
    pause
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    echo ERROR: npm is not installed or not in PATH.
    pause
    exit /b 1
)

if not exist "%BACKEND_DIR%\package.json" (
    echo ERROR: Backend package.json was not found:
    echo "%BACKEND_DIR%\package.json"
    pause
    exit /b 1
)

if not exist "%FRONTEND_FILE%" (
    echo ERROR: Frontend page was not found:
    echo "%FRONTEND_FILE%"
    pause
    exit /b 1
)

echo Node.js:
node --version
echo.

echo Checking backend dependencies...
pushd "%BACKEND_DIR%"
call npm install --no-audit --no-fund
if errorlevel 1 (
    popd
    echo ERROR: Failed to install backend dependencies.
    pause
    exit /b 1
)

echo Updating Prisma client and database schema...
call npx prisma generate
if errorlevel 1 echo WARNING: "prisma generate" failed. Close any running backend window and try again.
call npx prisma migrate deploy
if errorlevel 1 echo WARNING: Could not update the database. Is PostgreSQL running and DATABASE_URL set in Script\DataBase\.env?
popd

echo Starting backend server in a new window...
start "CEIT METAVERSE AND GAME Backend" /D "%BACKEND_DIR%" cmd /k "npm run dev"

echo Waiting for the backend to start...
timeout /t 5 /nobreak >nul

echo Opening frontend in your browser...
start "" "http://localhost:5000/HomePage.html"

echo.
echo Frontend: http://localhost:5000/HomePage.html
echo API documentation: http://localhost:5000/docs
echo Backend logs are shown in the separate server window.
echo.
pause

endlocal
