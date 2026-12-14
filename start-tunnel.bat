@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Script\start-cloudflare-tunnel.ps1" > "%~dp0tunnel-output.txt" 2>&1
