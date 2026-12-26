@echo off
setlocal
cd /d "%~dp0quehun-miniapp"
title Que - Five Skills Mahjong
set "PORT=0"
node preview/server.js --open-skill
if errorlevel 1 pause
