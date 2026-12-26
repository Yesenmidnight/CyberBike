@echo off
setlocal
cd /d "%~dp0"
title Changan Night Rain - LINGSHU 7.63
py -3 -X utf8 serve_integrated.py
if errorlevel 1 pause
