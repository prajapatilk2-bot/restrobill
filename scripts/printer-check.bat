@echo off
REM ---------------------------------------------------------------
REM  RestroBill printer check - double-click this file on the PC that
REM  will print. It lists your printers and COM ports, can send a test
REM  page, and saves printer-check-result.txt on your Desktop.
REM  It does not change anything on your PC.
REM ---------------------------------------------------------------
title RestroBill printer check
echo.
echo  RestroBill printer check
echo  ------------------------
echo  Switch your printer ON and put in paper before you continue.
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0printer-check.ps1"
echo.
pause
