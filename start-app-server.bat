@echo off
rem Starts a small local web server for this folder (http://localhost:8723/) and opens it.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-app-server.ps1"
