@echo off
setlocal
python -X utf8 "%~dp0pack.py" %*
exit /b %ERRORLEVEL%
