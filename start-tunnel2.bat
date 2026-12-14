@echo off
wsl -d Debian -e bash -lc "which cloudflared; cloudflared --version" > "%~dp0tunnel-check.txt" 2>&1
start "Cloudflare Tunnel" wsl -d Debian -e bash -lc "cloudflared tunnel --url http://localhost:5000 2>&1 | tee /tmp/cloudflared.log"
timeout /t 20 /nobreak >nul
wsl -d Debian -e bash -lc "grep -o https://[a-z0-9-]*.trycloudflare.com /tmp/cloudflared.log | head -1" > "%~dp0tunnel-url.txt" 2>&1
