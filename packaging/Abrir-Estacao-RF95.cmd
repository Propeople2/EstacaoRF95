@echo off
setlocal
title Estacao RF 95
if not exist "%~dp0runtime\dotnet.exe" (
  echo Runtime ausente. Extraia toda a pasta do ZIP antes de abrir.
  pause
  exit /b 1
)
if not exist "%~dp0app\EstacaoRF95.dll" (
  echo Aplicativo ausente. Confira se a pasta app foi extraida.
  pause
  exit /b 1
)
"%~dp0runtime\dotnet.exe" --roll-forward Major "%~dp0app\EstacaoRF95.dll" %*
set "RF95_RESULT=%ERRORLEVEL%"
if not "%RF95_RESULT%"=="0" (
  echo.
  echo A Estacao RF 95 terminou com codigo %RF95_RESULT%.
  pause
)
exit /b %RF95_RESULT%
