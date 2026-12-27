[English](README.md) | [简体中文](README.zh-CN.md) | [官网](https://yuzhoujun.github.io/RustDeskTailscale/?lang=zh) | [AtomGit 镜像](https://gitcode.com/yuzhoujun111/RustDeskTailscale)

# RustDeskTailscale

**免自建公网服务器、免公共中继：一键打通 Tailscale 私有内网 + RustDesk 加密 P2P 直连远程桌面。**

基于 **Tauri v2 + Rust** 的轻量级开源编排平台与系统托盘启动器。它的核心初衷非常简单：**把 Tailscale 的 WireGuard 点对点（P2P）私有加密组网，和 RustDesk 的 IP 直连模式（`100.x.y.z:21118`）用最省心、最安全的方式一键打通**——无需租用公网 VPS 搭建中继服务器，也不把远控端口暴露到公网，就能在自己的多台电脑与手机间获得低延迟的远程桌面直连体验。

> **开源协议与合规声明**：本仓库仅包含编排界面与自动化脚本。**v0.5.5 及更早版本采用 MIT 协议；自 v0.6.0 及后续新版本起采用 AGPL-3.0 协议。** **绝不打包、不二次分发** RustDesk 或 Tailscale 本体；两者均通过官方渠道安装，完整保留各自原始数字签名与原始许可协议。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 为什么做这个工具？核心 P2P 直连方案

用官方 RustDesk 远程自己家/办公室/实验室的设备时，常见痛点有三个：
1. **官方公共中继服务器拥堵、延迟高**，高峰期甚至卡成幻灯片；
2. **自建 `hbbs` / `hbbr` 服务器**需要购买公网 VPS、维护域名与端口，对个人用户成本偏高；
3. **直接开启 IP 直连（端口 `21118`）** 如果不做网段限制，相当于把远控入口暴露给整个公网，存在安全风险。

**RustDeskTailscale** 的原始设计与核心方案就是用 **Tailscale + RustDesk IP 直连** 一次性解决这三点：

```text
主控设备 ──(Tailscale WireGuard P2P 加密直连 / 100.64.0.0/10)──▶ 被控设备 100.x.y.z:21118 (RustDesk IP 直连)
                                                                      └─ 防火墙严格仅放行 Tailscale 网段，零公网端口暴露
```

- **免 VPS、免公共中继**：通过 Tailscale 免费个人套餐（支持最多 100 台设备）建立 WireGuard P2P 加密隧道，RustDesk 画面直接走内网点对点直连，不绕公共中继。
- **零公网端口暴露**：防火墙仅放行 `100.64.0.0/10` 与 `fd7a:115c:a1e0::/48` 访问直连端口（默认 `21118`），自动清理或禁用过宽的 `Any` 入站规则。
- **一键自动化编排与打洞优化**：自动完成官方安装、无损修改 `RustDesk2.toml`、设置固定访问密码、TSMP 隧道唤醒（解决冷启动卡在 `DERP` 中继），以及识别 Clash / Mihomo / sing-box / v2rayN 生成直连绕过规则。
- **同时兼容自建与进阶工作台**：如果你已有自部署 `hbbs` / `hbbr` 节点也可无损兼容；在此直连底座之上，还集成了终端 / SFTP、虚拟屏（RDP）、双栏文件传输、加密凭证库等个人运维工具。

## 界面预览

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dashboard-zh-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/dashboard-zh-light.webp">
    <img alt="设备面板" src="docs/assets/screenshots/dashboard-zh-dark.webp" width="92%">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/terminal-zh-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/terminal-zh-light.webp">
    <img alt="终端工作台与 SFTP" src="docs/assets/screenshots/terminal-zh-dark.webp" width="49%">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/transfer-zh-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/transfer-zh-light.webp">
    <img alt="双栏文件传输" src="docs/assets/screenshots/transfer-zh-dark.webp" width="49%">
  </picture>
</p>

*所有预览图均由零隐私沙箱脚本（`npm run screenshots`）使用占位示例数据自动渲染生成。*

---

## 下载与支持平台

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| **Windows x64** | `.exe`（NSIS 安装版） | 支持原地 `/UPDATE` 更新；手动卸载时可选移除关联软件（**默认不勾选**）。 |
| **Windows x64** | `.zip`（便携版） | 解压即用，配置随目录保存，支持内置自替换升级。 |
| **Ubuntu / Debian** | `.deb` | 推荐个人桌面与有 `sudo` 权限的服务器（支持开机即连、`tailscale0`、`ufw`）。 |
| **Linux x86_64** | `.AppImage` | Linux 专用单文件便携包，无 root 权限即可直接作为主控端运行。 |
| **macOS（Apple Silicon）** | `.dmg` | 拖入 Applications 即可使用。 |
| **Android / iOS** | 官方 App | 直接配合官方 Tailscale + RustDesk 使用，详见 [docs/ANDROID-REMOTE.md](docs/ANDROID-REMOTE.md)。 |

- **在线官网（内置镜像源切换）**：[yuzhoujun.github.io/RustDeskTailscale](https://yuzhoujun.github.io/RustDeskTailscale/?lang=zh)
- **GitHub Releases**：[github.com/yuzhoujun/RustDeskTailscale/releases](https://github.com/yuzhoujun/RustDeskTailscale/releases)
- **AtomGit / GitCode 国内镜像**：[gitcode.com/yuzhoujun111/RustDeskTailscale](https://gitcode.com/yuzhoujun111/RustDeskTailscale) *（由 GitHub Actions 自动同步代码与 Releases）*

---

## 核心特性

### 一、核心能力：私有 P2P 直连远程控制
- **四步引导式部署向导与离线新手教程**
  - **Tailscale 私有组网引导**：一键安装官方客户端（`winget` / `pkexec curl | sh`）；点击「登录账号」时同步弹出软件内 4 步离线指引卡片（授权成功后自动关闭），并附在线教程与官方文档入口。
  - **RustDesk 安装与服务校验**：内置带进度条的官方包下载（Windows 优先 `.msi` / Ubuntu `.deb`）与后台服务状态校验。
  - **自定义直连端口、安全密码与无损 TOML 配置**：使用 `toml_edit` 无损更新 `RustDesk2.toml`（直连开关 `direct-server = 'Y'`、端口 `direct-access-port`、`allow-remote-config-modification`、`verification-method`），支持检测与通过官方 `rustdesk --password` 设置固定访问密码（零明文留存），修改前自动 `.bak` 备份。
  - **仅限 Tailscale 的严格防火墙加固**：自动创建 Windows Defender / Linux `ufw` 入站规则，仅放行 Tailscale CGNAT 网段（`100.64.0.0/10` 与 `fd7a:115c:a1e0::/48`）访问直连端口，并可一键禁用过宽的 `Any` 入站规则。
  - **零黑框本软件名义提权**：Windows 直接通过 Win32 `ShellExecuteExW` 隐藏提权拉起自身（UAC 显示 `RustDeskTailscale.exe`，告别 PowerShell 闪框），Linux 通过 `pkexec` 自调用（兼容 `.AppImage` 回退），macOS 通过 `osascript` 提示软件名提权。
  - **防休眠自检**：检测 Windows 插电状态睡眠/休眠超时，提前提醒避免主机休眠掉线。
- **网络优化（P2P 打洞 / DERP 唤醒与代理 TUN 绕过）**
  - 探测延迟前先发送轻量 `tailscale ping --tsmp` 唤醒空闲隧道，解决冷启动一直卡在 `DERP(hkg)` 的问题。
  - 并行扫描运行中进程与 Windows 卸载注册表（`tasklist` + `reg.exe`，无 PowerShell 卡顿），以气泡形式按「运行中 > 已安装」展示 Clash Verge / Mihomo / sing-box / v2rayN 并提供一键复制绕过规则与 3 步指引。
- **设备面板与一键直连**
  - 主面板直观展示所有 Tailscale 节点的 `P2P` / `DERP` 链路状态与毫秒延迟，支持一键发起 **直连 / 虚拟屏 / 终端 / 文件传输**；IPv4/IPv6 上下堆叠点击即复制、单设备独立端口设置、开机启动恢复轮询及右上角「刷新」同步测速。
  - 支持侧栏收缩（`212px` / `64px`）、`TS` / `RD` 状态徽章、`简`/`En` 紧凑语言简写、全本地化系统托盘菜单与 `--tray` 静默开机自启。
- **自部署公网节点端到端兼容**
  - 在部署向导第一步与第三步完整集成 `hbbs` / `hbbr` 配置（默认安全，绝不放行 `0.0.0.0/0` 入站），并在网络优化页支持 `21115`/`21116`/`21117` 实时探测，同时无损保留现有节点配置。

### 二、进阶工作台能力
- **自动优选镜像与双形态自更新**
  - 默认 `自动优选` 并行测速（在 GitHub 直连、`ghfast.top`、`gh-proxy.org`、每周动态探测镜像与自定义前缀间择优），同步加速自更新与 RustDesk 官方安装包下载。
  - 自动识别**安装版**（NSIS `/UPDATE`）与**便携版**（存在 `.portable` 或 `data/` 时数据随目录，支持 `.zip` 自替换升级），全程校验 `SHA256SUMS.txt` 与数字签名。
- **内置终端工作台与 SFTP**
  - 多标签与可脱离多独立窗口 SSH / 本机 Shell（`PowerShell` / `CMD` / `WSL` / `bash` / `zsh`），支持 Edge 式跨窗拖拉合并、完整 `htop`/`tmux`/`vim` TUI 键鼠交互、SSH 自动保活与一键重连（`R`）、SFTP 文件侧栏（实时同步底部传输队列 + UTF-16/BOM 文本预览/编辑）及远程文本编辑器。
- **虚拟屏（RDP）与无显示器检测**
  - 多通道自动探测（`直连` / `虚拟屏` / `终端` / `传输`），自动识别无头主机并给出提醒，设备面板点击直接弹出快捷历史选择弹窗。
- **双栏文件传输工作台**
  - 支持本地 + 远程 SFTP 及 RustDesk 文件传输，提供复选框与 `Ctrl` / `Shift` 多选批量操作、主机合并、实时测速选择及全局/单会话默认下载目录。
- **加密凭证库、隐私屏管理与多用户访问白名单**
  - 基于 Argon2id + AES-256-GCM 的本地加密凭证库，支持总密码、软锁定、自动锁定策略及 `.rtvault` 加密备份导出/导入（需完全解锁）；集成 RustDesk 隐私屏模式 1/2 并列状态气泡、主控端连接自动请求偏好、一键「解除卡死的隐私屏」（Windows 设置页及托盘菜单）及系统级多用户启动白名单。
- **关联组件更新链条与统一通知栈**
  - 自动检测 Tailscale 与 RustDesk 官方新版本，在部署向导一键升级（Windows 优先官方 `.msi` + 签名校验 + 优雅停启服务，Linux 支持 `apt` / `.deb` 原地覆盖）；内置 PCL/VS Code 风格右下角通知栈、定时查更新与 15 条启动 Tips。
- **开放 JSON 语言包**
  - 内置 `en-US` 与 `zh-CN`（支持 `_meta.shortCode`），点击设置页文件夹图标打开外置 `locales` 目录时自动生成说明文档，支持免编译热重载。详见 [locales/README.md](locales/README.md)。
- **安全卸载保护**
  - Windows 安装版在手动卸载时提供可选卸载 RustDesk / Tailscale（**默认均不勾选**），在版本原地更新（`/UPDATE`）或静默模式下自动跳过，绝不误删。

### Windows OpenSSH 登录说明（推荐密钥配对）

- **密码登录说明**：在 Windows 上（尤其是使用 **Microsoft 账号 + Windows Hello PIN** 的设备），**Windows Hello PIN 不能作为 SSH 登录密码**。如需使用 SSH 密码直连，必须由用户在目标机器上自行具备可用的系统本地密码（或已缓存的 Microsoft 账号密码），并在 `C:\ProgramData\ssh\sshd_config` 中手动确认开启 `PasswordAuthentication yes`。
- **软件策略**：出于安全考虑，**本软件暂不自动修改 Windows 配置以开启 SSH 密码直连**。
- **推荐方案 — 自行配对 SSH 密钥**：使用 `ssh-keygen -t ed25519` 生成密钥对，并将公钥写入目标 Windows 机器的对应位置：
  - **普通用户**：`%USERPROFILE%\.ssh\authorized_keys`
  - **Administrators 管理员组成员**：`C:\ProgramData\ssh\administrators_authorized_keys`（需用 `icacls` 仅保留 `SYSTEM` 与 `Administrators` 权限）
- 配对完成后，在软件 **「设置 → 密钥与凭证」** 中绑定私钥，即可在内置终端工作台实现一键免密 SSH / SFTP 连接。

---

## 文档与官方参考

- **在线双语官网与教程**：[https://yuzhoujun.github.io/RustDeskTailscale/?lang=zh](https://yuzhoujun.github.io/RustDeskTailscale/?lang=zh)
- **AtomGit / GitCode 国内镜像仓库**：[https://gitcode.com/yuzhoujun111/RustDeskTailscale](https://gitcode.com/yuzhoujun111/RustDeskTailscale)
- **Android 手机端配合说明**：[docs/ANDROID-REMOTE.md](docs/ANDROID-REMOTE.md)
- **开放语言包说明**：[locales/README.md](locales/README.md)
- **Tailscale 官方 Quickstart**：[https://tailscale.com/docs/how-to/quickstart](https://tailscale.com/docs/how-to/quickstart)
- **Tailscale 官方 RustDesk 远控指南**：[https://tailscale.com/docs/solutions/access-remote-desktops-with-rustdesk](https://tailscale.com/docs/solutions/access-remote-desktops-with-rustdesk)
- **更新日志与合规声明**：[CHANGELOG.md](CHANGELOG.md) · [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

---

## 构建与运行（Windows）

### 环境要求
- Node.js 20+ 与 npm
- Rust 工具链（`x86_64-pc-windows-msvc`）与 Visual Studio Build Tools
- Microsoft Edge WebView2 Runtime（Windows 10/11 默认自带）

```powershell
# 安装前端依赖
npm install

# 前端构建与 Rust 单元测试
npm run build
cargo test --manifest-path src-tauri/Cargo.toml

# 启动开发环境
npm run tauri dev

# 构建发布包
npm run tauri build
```

启动参数：`RustDeskTailscale.exe`（正常显示主窗口）/ `RustDeskTailscale.exe --tray`（静默托盘启动，开机自启使用）。

---

## 问题排查与反馈

如遇到意外走中继（如 `DERP(hkg)`）、防火墙状态不一致或连接报错，请打开软件内的 **网络优化** 或 **系统设置 → 关于**，保持 **自动脱敏** 开启，点击 **复制 Issue 诊断报告**（或 **导出诊断文件（`.md`）**），粘贴或上传到 GitHub Issue。报告会自动汇总系统与版本信息、`tailscale netcheck`（NAT 类型、`GlobalV4`/`GlobalV6`、`HairPinning`、DERP 延迟排名）、代理/TUN 网卡与系统代理状态、设备链路摘要以及最近诊断日志，并自动脱敏主机名、用户名、`100.x` 与公网 IP、以及密码/密钥字段。

---

## 作者声明与免责条款

1. **开源范围与第三方权利保留**：**v0.5.5 及更早版本采用 MIT 协议；自 v0.6.0 及后续新版本起采用 AGPL-3.0 协议**（与 RustDesk 上游一致）。开源范围**仅限**本编排工具的界面代码、配置自动化逻辑与说明文档。本项目**不打包、不修改、不二次分发** RustDesk 或 Tailscale 本体；两者均为各自所有者的独立项目，完整保留其原始许可证、数字签名与商标权利。
2. **工具定位与客观说明**：本项目定位为**个人多设备远控工作台**。由于实际的画面传输、编解码与弱网控制完全依赖 RustDesk 原生客户端，其原生远控体验（如画质、帧率、弱网表现等）并不一定明显优于成熟的商业远控软件；本方案的主要价值在于面向个人使用提供**免费、开源透明、可控不经公共中继**的私有直连组合。
3. **合规使用与免责**：本项目**仅供学习交流与管理本人或已获明确授权的设备**，按「现状」提供，不附带任何明示或暗示担保。请妥善保管个人 Tailscale 账号、密钥及 RustDesk 设备密码，**切勿对外分发或共享**；严禁将本工具用于未授权访问或任何违法违规用途，由此产生的全部法律责任由使用者自行承担。

---

## 版本规范与许可证

- 遵循 **SemVer 2.0.0** 语义化版本与 **Keep a Changelog 1.1.0** 更新日志规范（见 [CHANGELOG.md](CHANGELOG.md)）。
- **v0.5.5 及更早版本**采用 **MIT License**；**v0.6.0 及后续新版本**采用 **AGPL-3.0 License**，详见 [LICENSE](LICENSE)。
