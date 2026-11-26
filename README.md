# MyPersonalApp

个人 iOS 离线应用基座（Windows + Expo SDK 58 + React Native + GitHub Actions 云端 macOS 打包无签名 IPA + Sideloadly 安装）。

## 内置验证能力

- **离线 SQLite 数据持久化 + 迁移机制**（`expo-sqlite` + `PRAGMA user_version` 版本迁移 + 冷启动计数器）
- **JSON 备份与恢复**（支持复制到剪贴板、调用 iOS 系统分享保存到文件/备忘录，以及合并导入 / 覆盖恢复）
- **iOS Keychain 安全存储测试**（`expo-secure-store`）
- **真机验收清单**（勾选状态持久化在 SQLite，便于验证重启及覆盖升级后沙盒数据完整性）
- **手动触发云端打包无签名 IPA**（`.github/workflows/ios.yml`，`macos-26` + Node 24 + Expo CNG + `main.jsbundle` 嵌入校验）

## 本地开发调试（Windows）

```bash
npm install
npx expo start
```

## 云端编译无签名 IPA

1. 进入 GitHub 仓库 → **Actions** → **Build unsigned iOS IPA** → **Run workflow**
2. 构建成功后，在本次运行页面下载 `ios-unsigned` artifact 并解压得到 `MyPersonalApp.ipa`

## 安装到个人 iPhone（Sideloadly）

1. 从 [sideloadly.io](https://sideloadly.io/) 下载 Windows 版，并安装 Apple 官网非商店版 iTunes / iCloud 依赖
2. USB 连接已解锁的 iPhone 并信任此电脑
3. 在 Sideloadly 中载入 `MyPersonalApp.ipa`，选择 Apple ID sideload 模式签名安装
4. 在 iPhone：**设置 → 通用 → VPN 与设备管理** 信任开发者；如提示需开启开发者模式，前往 **设置 → 隐私与安全性 → 开发者模式** 开启并重启
5. 关闭 Windows 开发服务器后从主屏幕打开 App，核对「离线笔记」与「备份验收」页中的全部验收项

## 日常续签与覆盖升级

- **7 天续签**：在 Sideloadly 开启自动刷新并保持后台运行，确保 iPhone 与 Windows 处于同一局域网并已完成 USB 配对
- **覆盖升级**：直接用同一 Apple 账号与同一 Bundle ID 覆盖安装新 IPA，**不要先卸载旧版**；升级前建议先在「备份验收」页复制一份 JSON 备份
