@echo off
powershell -NoProfile -ExecutionPolicy Bypass -Command "$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'PixelForestVillage.lnk'; $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk); $s.TargetPath = 'wscript.exe'; $s.Arguments = '\"%~dp0마을열기_창없이.vbs\" /quiet'; $s.WorkingDirectory = '%~dp0'; $s.Save(); Write-Host ' PC에 로그인하면 마을이 창 없이 자동으로 켜져요.'"
pause
