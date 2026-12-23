@echo off
rem Starts AttestRAG on Windows without Docker. Close the two windows it opens to stop it.
cd /d "%~dp0"
if not exist data mkdir data
set "VITE_API_PROXY=http://127.0.0.1:8000"
start "AttestRAG backend" /D "%~dp0backend" cmd /k .venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
start "AttestRAG frontend" /D "%~dp0frontend" cmd /k npm run dev -- --host 127.0.0.1 --open
