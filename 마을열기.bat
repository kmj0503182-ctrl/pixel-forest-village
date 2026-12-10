@echo off
title 픽셀 숲속 마을
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [안내] Node.js 가 설치되어 있지 않아요.
  echo  https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo.
  echo  처음 실행이라 필요한 부품을 설치하고 있어요. 1~2분 걸려요...
  echo.
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    echo.
    echo  [안내] 설치 중 문제가 생겼어요. 인터넷 연결을 확인하고 다시 실행해 주세요.
    pause
    exit /b 1
  )
)

node server\index.js --open
echo.
echo  마을 서버가 멈췄어요. 위의 메시지를 확인해 주세요.
pause
