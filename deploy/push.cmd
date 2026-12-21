@echo off
setlocal
set "SHELL_BIN=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%SHELL_BIN%" set "SHELL_BIN=%LocalAppData%\Programs\Git\bin\bash.exe"
if not exist "%SHELL_BIN%" (
    echo Git Bash is required.
    exit /b 1
)
"%SHELL_BIN%" "%~dp0push.sh" %*
exit /b %ERRORLEVEL%
