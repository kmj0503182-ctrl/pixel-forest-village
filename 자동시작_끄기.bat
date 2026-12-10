@echo off
powershell -NoProfile -ExecutionPolicy Bypass -Command "$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'PixelForestVillage.lnk'; if (Test-Path $lnk) { Remove-Item $lnk; Write-Host ' 자동 시작을 껐어요.' } else { Write-Host ' 자동 시작이 이미 꺼져 있어요.' }"
pause
