[English](README.md) | [简体中文](README.zh-CN.md)

# RustDeskTailscale

基于 **Tauri v2 + Rust** 的轻量级开源编排平台与系统托盘启动器，用于一键打通 **Tailscale + RustDesk IP 直连**。

面向个人用户提供友好的引导式部署向导：从官方渠道部署 Tailscale 与 RustDesk、引导个人注册免费 Tailscale 账户、配置自定义安全监听端口与 **仅限 Tailscale 网段的严格防火墙规则**，同时无损兼容 **自部署公网节点**（`hbbs` / `hbbr`）。

> **开源协议与合规声明**：本仓库仅包含编排界面与自动化脚本（MIT 协议），**绝不打包、不二次分发** RustDesk 或 Tailscale 本体；两者均通过官方渠道安装，完整保留各自原始数字签名与原始许可协议。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

## 核心特性

- **四步引导式部署向导（Setup Wizard）**
  - **Tailscale 账户与安装引导**：通过 `winget` 一键安装官方 Tailscale（失败时自动跳转官网），提供 3 步免费个人账户注册指引、`tailscale up` 自动拉起浏览器登录与状态轮询、以及无人值守模式开关。
  - **RustDesk 安装与服务校验**：一键安装官方 RustDesk 并检测系统后台服务运行状态。
  - **自定义直连端口与无损 TOML 配置**：使用 `toml_edit` 无损更新 `RustDesk2.toml` 中的 `direct-server` 与 `direct-access-port`，修改前自动生成带时间戳的 `.bak` 备份。
  - **仅限 Tailscale 的严格防火墙加固**：自动创建 Windows Defender 入站规则，仅放行 Tailscale CGNAT 网段（`100.64.0.0/10` 与 `fd7a:115c:a1e0::/48`）访问直连端口，并可一键禁用 RustDesk 默认的 `Any` 宽泛放行规则。
  - **自部署公网节点兼容**：自动识别现有的 `custom-rendezvous-server`、`relay-server`、`api-server`、`key` 配置，默认**无损保留不动**，也支持在向导中更新或重置，并在主面板提供 ID 快速连接入口。
  - **防休眠自检**：检测 Windows 插电状态睡眠/休眠超时，提前提醒避免主机休眠导致 Tailscale 断连。
- **设备面板与低占用托盘**
  - 实时展示 tailnet 设备列表、系统类型、在线状态、Tailscale IP、MagicDNS 与单设备独立端口设置。
  - 双击任意在线设备即可拉起 `RustDesk --connect <ip>:<port>`。
  - 支持单实例互斥、`--tray` 静默开机自启、关闭窗口最小化到托盘。
- **P2P / DERP 实时诊断与 Clash TUN 绕过**
  - 直观展示每台设备的链路状态（`P2P 直连` 或 `DERP 中继`），支持一键 `tailscale ping` 测试实时延迟与打洞端点。
  - 自动检测 Clash Verge / Mihomo / sing-box / v2rayN 等代理进程，生成可一键复制的 Clash YAML 规则与 Clash Verge 全局扩展 JS 脚本，防止 TUN 接管 `tailscaled.exe` UDP 打洞。
- **国内镜像加速与安装版/便携版双形态自更新**
  - 自动识别**安装版**（NSIS 原地升级）与**便携版**（存在 `.portable` 或 `data/` 时数据随目录，支持下载 `.zip` 自替换升级）。
  - 严格离线优先的更新检测（GitHub API + `releases.atom` 限流兜底 + `SHA256SUMS.txt` 校验），支持 **GitHub 官方直连 / `ghfast.top` / `gh-proxy.org` / 自定义镜像前缀**，并同步用于加速拉取 RustDesk 官方安装包（安装前校验官方数字签名）。
- **开放 JSON 语言包**
  - 内置 `en-US` 与 `zh-CN`，并支持免编译读取外置 `locales/*.json` 翻译文件。详见 [locales/README.md](locales/README.md)。
- **跨平台架构准备**
  - **Windows (x64)**：`v0.1.0` 完整功能实现并验证通过。
  - **Ubuntu / Linux 与 macOS**：已内置对应平台适配模块（`src-tauri/src/platform/linux.rs`、`macos.rs`），后续版本将逐步完善三端原生安装包与校验。

---

## 构建与运行

### 环境要求（Windows）
- Node.js 20+ 与 npm
- Rust 工具链（`x86_64-pc-windows-msvc`）与 Visual Studio Build Tools
- Microsoft Edge WebView2 Runtime（Windows 10/11 默认自带）

### 常用命令

```powershell
# 安装前端依赖
npm install

# 运行 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 启动开发环境
npm run tauri dev

# 构建发布包
npm run tauri build
```

### 启动参数

```powershell
# 正常启动（显示主窗口）
RustDeskTailscale.exe

# 静默托盘启动（开机自启使用）
RustDeskTailscale.exe --tray
```

---

## 版本规范与许可证

- 遵循 **SemVer 2.0.0** 语义化版本与 **Keep a Changelog 1.1.0** 更新日志规范（见 [CHANGELOG.md](CHANGELOG.md)）。
- 本项目基于 **MIT License** 开源，详见 [LICENSE](LICENSE)。
