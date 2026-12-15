@echo off
rem Run from a Command Prompt opened as administrator, in this folder:
rem   eco-paie restore backup.dump --remplacer
rem   eco-paie reset-password username
chcp 65001 >nul
if "%~1"=="" (type "%~f0" & exit /b 1)
"%~dp0node\node.exe" --env-file="%ProgramData%\ECO Paie\config\eco-paie.env" "%~dp0app\api\scripts\%~1.mjs" %2 %3 %4 %5
