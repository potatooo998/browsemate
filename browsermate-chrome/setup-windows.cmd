@echo off
setlocal DisableDelayedExpansion
set "runner=py -3"
py -3 -I -c "import sys" >nul 2>&1
if errorlevel 1 set "runner=python"
%runner% -I -c "import sys; sys.exit(sys.version_info.major != 3)" >nul 2>&1
if errorlevel 1 (
  echo Install Python 3 for Windows, then reopen this setup.
  pause
  exit /b 1
)
set "result=0"
echo Checking Gemini and OpenRouter credential storage...
%runner% -I "%~dp0native\keyring.py" --install
if errorlevel 1 set "result=1"
echo Checking ChatGPT through Codex...
%runner% -I "%~dp0native\chatgpt.py" --install
if errorlevel 1 set "result=1"
if "%result%"=="0" (
  echo Ready. Reopen Browsermate and choose a provider in Settings.
) else (
  echo Review the messages above, fix any missing dependencies and run setup again.
)
pause
exit /b %result%
