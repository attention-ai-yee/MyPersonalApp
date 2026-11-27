# 现有桥接代码摸底与复用评估报告

> 对照文件：`docs/开发文档.md`（v0.4）  
> 摸底对象：`bridge/server.mjs`、`src/db/bridge-client.ts`、`src/db/ota-client.ts`、`src/app/index.tsx`  
> 检查时间：2026-11-27（未修改任何现有业务代码）

---

## 1. 手机是怎么连到这台电脑的

- **监听地址与端口**：`bridge/server.mjs` 默认监听 `0.0.0.0:8787`（可通过环境变量 `BRIDGE_HOST` / `BRIDGE_PORT` 覆盖），启动时通过 `detectLanIp()` 探测局域网 IPv4（本机当前为 `192.168.31.124`）。
- **公网穿透**：本机当前另起了一个 `ngrok`（`3.39.13`）进程，将 `127.0.0.1:8787` 映射为公网 HTTPS 地址（例如当前实例 `https://8684-18-138-200-243.ngrok-free.app`）。手机端请求自动附带 `ngrok-skip-browser-warning: true` 请求头。
- **通信协议**：
  - 全量走 **HTTP/1.1 REST JSON**：如 `/health`、`/api/info`、`/api/sessions`、`/api/sessions/:id/message`、`/api/runs/:id/cancel`、`/api/ota/status`。
  - **进度回传机制**：手机端未使用长连接 WebSocket（目前服务端也没有 `/ws`），而是采用 `POST /api/sessions/:id/message` 立即返回 `202 { runId }`，随后客户端以 **`450ms` 间隔游标轮询** `GET /api/runs/:runId?after=seq`（规避 iOS 锁屏断流）；服务端同时额外提供了可选的 SSE 端点 `GET /api/runs/:runId/stream`。
  - **OTA 热更新端点**：`/ota/manifest`（支持 `multipart/mixed` / `application/expo+json` / `noUpdateAvailable`）与 `/ota/assets/:runtimeVersion/:platform/...`。
- **登录与鉴权校验**：
  - **有静态 Token 鉴权**：服务端首次启动在 `bridge/.bridge-secret.json` 生成 `agy_<48位hex>` 密钥，所有 `/api/*` 与 `/ota/*` 请求均通过 `requireAuth()` 检查 `Authorization: Bearer <token>`（或 URL query 参数 `?token=`），并使用 `crypto.timingSafeEqual` 比对。
  - **无密码/Passkey 登录**：未实现 WebAuthn / Passkey 或用户态登录，仅靠静态配对密钥；`/health` 接口无需鉴权（返回主机局域网 IP、端口和 `agy` 版本）。

## 2. 桥接是怎么驱动 Antigravity 的

- **调用方式**：**直接拉起官方无头 CLI 子进程** `%LOCALAPPDATA%\agy\bin\agy.exe`（当前版本 `1.5.18`），未调用 `--remote-control`、`acp` 子命令或 Python SDK。
- **核心启动命令**（`bridge/server.mjs` `buildAgyArgs` 与 `startAgentRun`）：
  ```text
  agy.exe -p <用户输入> --output-format stream-json [--conversation <agyConversationId>] [--model <slug>] [<权限模式参数>]
  ```
  - 工作目录通过 `child_process.spawn(..., { cwd: resolvedCwd, windowsHide: true })` 指定（由 `isAllowedWorkspace()` 限制在 `WORKSPACE_ROOT = G:\workbench` 下）。
  - 权限模式参数三选一：`--mode=plan`（规划模式）、`--mode=accept-edits`（默认平衡模式）、`--dangerously-skip-permissions`（全自动模式）。
- **元信息探测**：启动时额外执行 `agy --version` 与 `agy models` 刷新版本与可用模型列表。

## 3. 能不能拿到任务的实时进度和最终结果

- **能完整拿到**。`bridge/server.mjs` 通过 `readline` 逐行读取 `agy.exe` 的 `stdout` NDJSON 流：
  - `event === "init"`：读取 `conversation_id`（写入 `session.agyConversationId` 以支持多轮 `--conversation` 续接）、`permission_mode`、`cwd`、`model`。
  - `event === "step_update"`：
    - `step_type === "agent_response"`：增量拼接 `text_delta` 到回复正文并推送 `delta` 事件。
    - `step_type === "tool"`：提取 `step_index`、`tool_name`、`state`（`ACTIVE`/`DONE`）、参数摘要、输出预览（前 260 字符）、`error.message` 与 `duration_seconds`，推送 `tool` 事件。
  - `event === "result"`：读取最终 `response`、`status`（`SUCCESS` 等）、`error`、`duration_seconds` 与 `usage`（token 统计），推送 `done` 事件并持久化到 `bridge/data/sessions.json`。
  - **中止任务**：`POST /api/runs/:id/cancel` 在 Windows 上调用 `taskkill /PID <pid> /T /F` 强制结束进程树。

## 4. Antigravity 需要批准某个操作时，桥接是怎么处理的

- **目前没有交互式审批流（无「待你处理」）**：
  - 当会话处于 `balanced`（`--mode=accept-edits`）或 `plan`（`--mode=plan`）模式时，受限操作（例如部分危险终端命令）会被 `agy` 无头模式拒绝/拦截。
  - 桥接目前**不会**解析软拒绝并挂起生成审批项，只是被动监听 `stderr` 中包含 `warning:|denied|permission|error` 的行，塞进 `assistantMsg.warnings` 提示用户“可在顶部将模式切换为「全自动」”。
  - 若用户在手机端切到 `full` 模式，桥接会直接传入 `--dangerously-skip-permissions` 跳过所有审批。

## 5. 有没有安全风险

对照 `docs/开发文档.md` 第 12 节，当前桥接存在以下明确安全风险：

1. **公网暴露风险（高）**：监听 `0.0.0.0:8787` 且通过 `ngrok` 暴露到公网 HTTPS，一旦 Token 泄露或存在漏洞，外部即可直接访问，违背“只监听 Tailscale 地址、不在公网开端口”的要求。
2. **使用 `--dangerously-skip-permissions`（高）**：`full` 模式直接禁用所有权限拦截，与新文档第 6.3 节和第 12 节“禁止使用 `--dangerously-skip-permissions`”冲突。
3. **静态密钥与 URL Query 传参（中）**：缺少 Passkey（Face ID / WebAuthn）认证；OTA 资源 URL 使用 `?token=<AUTH_TOKEN>` 传参，Token 易出现在代理/请求日志中；`/health` 未鉴权直接暴露内网 IP 与版本号。
4. **缺少全局安全防护与审计（中）**：无 `audit_log` 审计表、无全局急停（`/api/panic`）接口、无全局并发上限（仅限制同一会话同时 1 个运行中任务），且当前以交互式后台进程运行，未注册为 Windows 服务，电脑重启或未登录时不可用。

---

## 6. 对照 `docs/开发文档.md` 的代码复用评估

| 新规格模块 / 能力 | 现有代码现状 | 复用建议 | 说明 |
| --- | --- | --- | --- |
| **Windows 服务外壳 + Tailscale 绑定** | 无（当前手动 Node 进程 + `0.0.0.0` + `ngrok`） | **新建** | 按第 8 节用 NSSM/WinSW 注册服务（个人账号身份），只绑定 Tailscale IP |
| **技术栈（Python + FastAPI vs Node.js）** | 现有桥接为零依赖 Node.js 24 (`bridge/server.mjs`) | **建议新服务按第 5 节用 Python + FastAPI 实现；或保留现有桥接作对照** | 本机已装 Python 3.12.4 + `fastapi`/`uvicorn`/`pydantic`/`websockets`，适合承接新 Agent 核心、MCP 与后续方案 B（Python SDK） |
| **`agy` `stream-json` 解析与进程树强杀** | `bridge/server.mjs` 已验证可用（L390–L555、L278–L289） | **直接复用设计/逻辑** | `init`/`step_update`/`result` 字段映射与 `taskkill /PID /T /F` 逻辑已在 Windows 实测通过 |
| **项目目录白名单校验** | `bridge/server.mjs` `isAllowedWorkspace`（L93–L127） | **复用逻辑** | 改为读取 `agent.config.yaml` 的显式 `projects` 白名单映射 |
| **大模型大脑适配（主对话路由 + 软拒绝审批）** | 现有仅直接把用户输入透传给任务会话，无路由器与软拒绝恢复 | **新建** | 新增 `Brain` 抽象层、`--json-schema` 路由、任务队列（并发=2）、软拒绝解析与审批放行 |
| **存储（SQLite 7 表 + `memory.md`）** | 现有仅 `bridge/data/sessions.json` 单文件 | **新建** | 新建第 9.4 节 7 张 SQLite 表与 `home/memory.md` 管理 |
| **MCP 服务（`/mcp`）与桌面插件** | 无 | **新建** | 实现 `notify_phone`、`ask_phone`、`send_file_to_phone` |
| **手机端（PWA vs 现有 Expo iOS App）** | 现有已建成 Expo SDK 58 原生 App（含 SQLite、Keychain、ChatGPT/Gemini 风格 UI、OTA 热更新） | **可并行共存 / 客户端复用** | 第 10 节规划为托管 PWA（含 Web Push 与 Passkey）；现有原生 iOS App 也可后续作为客户端之一对接第 9 节新 API |
