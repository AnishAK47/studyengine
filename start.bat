@echo off
title Study & CTF Engine
cd /d C:\study_engine\backend

:: Start FastAPI in the background on port 8000
start "StudyEngineServer" /min .\venv\Scripts\uvicorn main:app --host 127.0.0.1 --port 8000

:: Give uvicorn a moment to boot
timeout /t 2 /nobreak >nul

:: Open as a clean standalone app window (no tabs/address bar)
:: Falls back to default browser if Chrome isn't found
where chrome >nul 2>nul
if %errorlevel%==0 (
    start "" chrome --app=http://127.0.0.1:8000
) else (
    start "" http://127.0.0.1:8000
)
