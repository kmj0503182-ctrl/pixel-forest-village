@echo off
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue; if ($c) { Stop-Process -Id $c.OwningProcess -Force; Write-Host ' 마을을 닫았어요.' } else { Write-Host ' 켜져 있는 마을이 없어요.' }"
timeout /t 3 >nul
