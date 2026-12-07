# MyPersonalApp

个人 iOS 离线应用基座 + **Antigravity 手机远程遥控台**（Windows + Expo SDK 58 + React Native + 官方 `agy` CLI + GitHub Actions 云端 macOS 打包无签名 IPA）。

## 核心功能

1. **遥控助手（`src/app/index.tsx` + `bridge/server.mjs`）**
   - 通过本机 Bridge 驱动官方 `agy` CLI（`--output-format stream-json`），实现真正的多轮连续对话、实时工具调用进度查看与任务中断
   - 支持切换工作目录、执行模型、权限模式（平衡 `accept-edits` / 规划 `plan` / 全自动）
   - 配对地址与 Token 加密保存在 iOS Keychain；同时支持局域网（`http://192.168.x.x:8787`）与公网 HTTPS 隧道（`cloudflared`）
2. **离线笔记（`src/app/notes.tsx`）**
   - `expo-sqlite` 持久层 + `PRAGMA user_version` 版本迁移 + 冷启动计数器
3. **备份验收（`src/app/explore.tsx`）**
   - JSON 一键复制 / iOS 系统分享导出、合并导入 / 覆盖恢复、Keychain 安全存储测试与 6 项真机验收清单

## 启动手机远程控制（局域网 & 外网）

```powershell
# 1. 启动本机 Antigravity Bridge 服务（监听 8787 端口）
npm run bridge

# 2. 启动 Expo（外网/公司验收用 --tunnel，家里同 Wi-Fi 可用 --lan）
npx expo start --tunnel

# 3. 如需在公司通过 5G/外网连接家中 Bridge，启动 Cloudflare 临时 HTTPS 隧道：
cloudflared tunnel --url http://127.0.0.1:8787 --no-autoupdate
```

## 云端编译无签名 IPA & 安装到 iPhone

1. GitHub 仓库 → **Actions** → **Build unsigned iOS IPA** → **Run workflow**
2. 构建成功后下载 `ios-unsigned` artifact 解压取得 `MyPersonalApp.ipa`
3. 使用 Windows 版 [Sideloadly](https://sideloadly.io/) 签名安装，并在 iPhone 信任开发者与开启开发者模式

## 锁屏任务通知与系统分享

- FastAPI Agent 的 Web Push 依赖可用 `python -m pip install -r agent/requirements-push.txt` 安装。首次启动会在本机 `agent/data` 生成 VAPID 密钥。迁移服务时一起保留数据目录和密钥，已订阅设备才能继续收件。
- 在 iOS 16.4 或更高版本中，用 Safari 打开 HTTPS 工作台并添加到主屏幕。从主屏幕打开，粘贴 App「我的 → 复制当前配对 JSON」的内容登录，在「工作台」开启任务通知。点通知进入对应任务，可以审批、补充要求，或打开 App 对话。
- Build 4 的 iOS 分享扩展接受网页、文字、图片和文件。系统分享菜单中选择 MyPersonalApp 后可「存为笔记」或「交给 Agent」。签名需保留 Share Extension，并为主应用和扩展配置相同的 App Group。原有 Build 3 继续使用 runtime 1.0.0，Build 4 使用 1.1.0。
