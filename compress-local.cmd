@echo off
setlocal
chcp 65001 >nul
echo ClipHarbor 本地视频压缩，原文件保留，视频不会上传。
echo 1. 画质优先
echo 2. 均衡压缩
choice /c 12 /n /m "选择模式 [1/2] "
set "MODE=quality"
if errorlevel 2 set "MODE=balanced"
python "%~dp0local_tools\compress.py" --mode %MODE%
pause
