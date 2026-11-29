$ErrorActionPreference = 'SilentlyContinue'
$appDir = 'G:\workbench\MyPersonalApp'
$logDir = 'G:\workbench\MyPersonalApp\agent\data'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# 1. Start Personal Agent if port 8788 is not listening
$agentUp = Get-NetTCPConnection -LocalPort 8788 -State Listen -ErrorAction SilentlyContinue
if (-not $agentUp) {
    Start-Process -FilePath 'python.exe' `
        -ArgumentList '-m uvicorn agent.server:app --host 127.0.0.1 --port 8788' `
        -WorkingDirectory $appDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput "$logDir\agent-stdout.log" `
        -RedirectStandardError "$logDir\agent-stderr.log"
}

# 2. Start frpc if not already running
$frpRunning = Get-Process -Name 'frpc' -ErrorAction SilentlyContinue
if (-not $frpRunning) {
    Start-Process -FilePath 'G:\soft\frp\frpc.exe' `
        -ArgumentList '-c G:\soft\frp\frpc.toml' `
        -WorkingDirectory 'G:\soft\frp' `
        -WindowStyle Hidden `
        -RedirectStandardOutput "$logDir\frpc-stdout.log" `
        -RedirectStandardError "$logDir\frpc-stderr.log"
}
