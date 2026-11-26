# Antigravity Mobile Bridge

用于在 Windows 局域网内将 iPhone App（`MyPersonalApp`）安全连接到本机官方 `agy` CLI（Antigravity 无头流式模式）。

## 启动方式

```powershell
npm run bridge
# 或
node bridge/server.mjs
```

- 默认监听：`http://0.0.0.0:8787`
- 配对密钥自动生成并保存在 `bridge/.bridge-secret.json`（已加入 `.gitignore`，不会提交到 Git）
- 会话历史保存在 `bridge/data/sessions.json`（已加入 `.gitignore`）

## 环境变量（可选）

- `BRIDGE_PORT`：监听端口，默认 `8787`
- `BRIDGE_WORKSPACE_ROOT`：允许操作的工作区根目录，默认 `G:\workbench`
- `BRIDGE_DEFAULT_CWD`：默认会话目录，默认 `G:\workbench\MyPersonalApp`
- `BRIDGE_TOKEN`：自定义鉴权 Token（不填则自动从 `.bridge-secret.json` 读取）

## 安全说明

- 所有 `/api/*` 请求必须携带 `Authorization: Bearer <token>`
- 目录切换受 `BRIDGE_WORKSPACE_ROOT` 白名单限制，无法越界访问根目录以外路径
- 平衡模式使用官方 `agy --mode=accept-edits`；如需只读分析可切「规划模式（`plan`）」；全自动执行需在手机端显式切至「全自动（`full`）」
