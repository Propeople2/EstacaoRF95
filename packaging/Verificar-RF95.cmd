@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0Gerenciar-RF95.ps1" -Acao Verificar
set "result=%errorlevel%"
pause
exit /b %result%
