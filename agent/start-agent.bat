@echo off
cd /d G:\workbench\MyPersonalApp
echo Starting Personal Agent on interactive desktop (127.0.0.1:8788)...
python -m uvicorn agent.server:app --host 127.0.0.1 --port 8788
pause
