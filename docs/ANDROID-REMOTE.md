[简体中文](#简体中文) | [English](#english)

---

# 简体中文

本文说明在 **Android** 手机上如何配合 **Tailscale + RustDesk**（或其他安全方案）进行远程连接，并客观比较各种**「电脑控手机」**方案的优缺点与安全风险。

> **⚠️ 严正安全警告（必读）**
>
> **严禁在本人或家人手机上安装任何来路不明、非开源的第三方 Android 远控软件！**
>
> 由于 Android 系统自身的安全沙盒限制（每次录屏授权、模拟触控与后台保活都受到严格管控），普通 App 无法在不经用户确认的情况下实现「设一次就永久无人值守远控」。因此，市面上声称能「一劳永逸、免交互远控 Android」的第三方工具，**必然会借助 ADB（Android Debug Bridge）等开发者调试接口**。
>
> 如果这类软件是**闭源的**，或者内置了**第三方远程 ADB 隧道 / 中转服务**，就相当于把手机的 **`shell` 级高权限控制通道（甚至可读写系统设置、安装任意应用、读取敏感信息）直接暴露或拱手交给陌生的第三方服务器与作者**，风险极高且完全不可审计。**此类操作严格禁止。**

---

## 方向一：手机控电脑（推荐，开箱即用）

如果你只需要用 Android 手机远程控制自己的 Windows / Linux / macOS 电脑，流程非常简单且安全：

1. 在手机安装**官方 Tailscale App**，登录同一账号并开启 VPN 开关；
2. 在手机安装**官方 RustDesk App**；
3. 直接输入目标电脑的 Tailscale IP 与直连端口（例如 `100.x.x.x:21118`）及固定密码即可连接。

> 建议在 Android 系统设置中为 Tailscale 开启「始终开启的 VPN（Always-on VPN）」并将电池优化设为「无限制」，避免切后台断连。

---

## 方向二：电脑控手机（方案优劣对比）

受限于 Android 权限模型，目前**不存在**既「完全开源零风险」又「非 root 下永久零操作无人值守」的完美方案。请按使用场景选择：

| 方案 | 优点 | 缺点 / 限制 | 被控端操作 | 安全与可审计性 | 推荐度 |
| --- | --- | --- | --- | --- | --- |
| **手机厂商自带「远程协助 / 屏幕共享 / 家庭空间」** | 拥有系统级签名权限、界面简洁、对长辈最友好、连接稳定 | 跨品牌通常不互通；依赖厂商账号生态 | 极少（接码 / 点一次允许） | 厂商系统级签名，无额外调试权限暴露 | **协助家人首选** |
| **官方开源 RustDesk Android（被控端）** | 官方开源、端到端可控、可走 Tailscale 私有网络、无第三方 ADB 隧道 | 每次需手动打开 App 并授权录屏与无障碍服务；Android 对 Direct IP 监听支持有限，非 root 无法无人值守 | 每次均需手动确认 | 开源可审计，权限可控 | **临时协助推荐** |
| **开源 `scrcpy + ADB`（仅走 Tailscale 私有网络）** | 完全开源、画面极流畅、首次配置后 ADB 在线期间可免交互控制 | 重启、切换网络或部分 ROM 超时（如 7 天未用）会自动关闭开发者选项/无线调试，无法真正永久可用；ADB 属 `shell` 级高权限 | 首次需开启开发者选项并用 USB 授权 | 开源可审计，**但必须严格限定在本人私有 Tailscale 网络内，严禁公网暴露 5555** | **进阶个人自用** |
| **来路不明 / 闭源第三方远程 ADB 套装** | 表面上「免配置、可常驻、甚至跨公网直连」 | 闭源不可审计；通常申请高危权限并通过第三方服务器转发 ADB 调试通道 | 首次需配合 USB 调试脚本授权 | **极高风险，等同将手机最高调试权限交予陌生人** | **严格禁止** |

---

### 方案细节与安全建议

#### 1. 厂商自带远程协助（协助家人 / 老人首选）
- 同一品牌或同生态（如 OPPO / OnePlus / Realme、小米、vivo、华为等）自带的远程协助拥有系统底层权限，被控端通常只需输入协助码或点击一次允许，无需安装 Tailscale、RustDesk 或开启开发者选项。
- 这是目前对非技术用户最省心且风险最低的方案。

#### 2. 官方 RustDesk Android（有人在场时的临时协助）
- 仅用于对方在手机旁、可手动点击「允许屏幕捕获」和开启无障碍/输入控制的场景；
- 请务必从 RustDesk 官方仓库或正规应用商店下载安装。

#### 3. 纯开源 `scrcpy + ADB over Tailscale`（仅限本人设备与进阶用户）
- **不要**使用任何第三方 ADB 穿透/隧道工具，只使用官方 `adb`、开源 `scrcpy` 与你本人账号下的私有 Tailscale 网络：
  ```text
  1. 手机：开启「开发者选项」 -> 「USB 调试」
  2. 电脑：USB 连接手机，执行 adb tcpip 5555
  3. 断开 USB 后通过 Tailscale 私有 IP 连接：adb connect <手机 Tailscale IP>:5555
  4. 启动开源投屏控制：scrcpy
  ```
- **安全底线**：
  - 严禁将 `5555` 端口映射到公网或路由器端口转发；
  - 建议在 Tailscale ACL 中限制仅允许你本人的主力电脑访问该端口；
  - 使用完毕后如无需常驻，及时关闭无线/网络调试。

---

## 本项目立场说明

- **RustDeskTailscale** 现阶段专注于桌面端编排与管理，**不会**内置任何 ADB 私钥、**不会**集成第三方远程 ADB 隧道、也**不会**打包任何闭源 Android 被控端。
- 所有远程操作必须仅用于管理**本人名下或已获明确授权的设备**。

---

# English

This guide explains how to use **Android** devices safely alongside **Tailscale + RustDesk**, and objectively compares the pros, cons, and security risks of **PC-to-Android** remote-control approaches.

> **⚠️ Critical Security Warning (Please Read First)**
>
> **Do NOT install unknown-source or closed-source third-party Android remote-control apps on your own or your family's phones.**
>
> Because Android enforces strict OS-level security sandboxing (requiring explicit user prompts for screen capture, accessibility input control, and background execution), ordinary apps cannot provide permanent "set-and-forget" unattended control without user confirmation. Consequently, third-party tools that promise effortless unattended Android control **almost inevitably rely on developer tools such as ADB (Android Debug Bridge)**.
>
> When such tools are **closed-source** or route ADB traffic through **third-party remote-ADB tunnels/relays**, you are effectively handing **shell-level device control (system settings, arbitrary app installs, and sensitive data access) to untrusted third parties** with zero auditability. **This practice is strictly prohibited.**

---

## Direction 1: Phone Controlling PC (Recommended & Ready to Use)

If you only need to control your own Windows, Linux, or macOS computers from an Android phone:

1. Install the **official Tailscale app**, sign in with the same account, and enable the VPN toggle.
2. Install the **official RustDesk app**.
3. Connect directly to your PC's Tailscale IP and port (for example, `100.x.x.x:21118`) using your permanent password.

> Tip: Enable **Always-on VPN** and set battery usage to **Unrestricted** for Tailscale on Android so the connection stays alive in the background.

---

## Direction 2: PC Controlling Phone (Comparison)

Due to Android's security architecture, there is currently **no** solution that is simultaneously open-source, zero-risk, non-root, and permanently unattended. Choose according to your use case:

| Approach | Pros | Cons / Limitations | On-Phone Action | Security & Auditability | Recommendation |
| --- | --- | --- | --- | --- | --- |
| **Vendor Built-In Remote Assistance / Family Sharing** | System-level signature, simple UI, most reliable for family members | Usually vendor-locked (same ecosystem only) | Minimal (code / single tap) | Vendor system-signed; no developer debug exposure | **Best for family help** |
| **Official Open-Source RustDesk Android (Host)** | Open-source, works over private Tailscale mesh, no remote-ADB relay | Requires opening the app and granting screen capture / accessibility each time; limited Direct IP support | Required every session | Open-source & auditable | **Best for attended help** |
| **Open-Source `scrcpy + ADB` Over Tailscale** | Fully open-source, ultra-smooth video, minimal interaction while ADB stays active | Reboots, network switches, or ROM timeouts (e.g., 7-day auto-off) reset USB/wireless debugging; ADB grants shell-level power | One-time USB debug setup (until reset) | Open-source, **must stay strictly inside private tailnet; never expose port 5555 publicly** | **Advanced personal use** |
| **Unknown / Closed-Source Remote-ADB Suites** | Appears "zero-effort" or works over public relays | Closed-source, requests dangerous permissions, forwards ADB over third-party servers | Initial USB debug script | **Severe risk: effectively hands shell-level control to strangers** | **Strictly Forbidden** |

---

### Details & Safety Guidelines

#### 1. Vendor Remote Assistance (Best for Family / Non-Technical Users)
- Built-in assistance features from phone manufacturers (e.g., OPPO/OnePlus/Realme, Xiaomi, vivo, Huawei, etc.) hold system privileges and usually require only entering a session code or tapping Allow once—no Tailscale, RustDesk, or ADB required.

#### 2. Official RustDesk Android (Attended Temporary Support)
- Suitable when someone is physically holding the phone to confirm screen-capture and accessibility prompts.
- Always download from the official RustDesk repository or trusted app store.

#### 3. Open-Source `scrcpy + ADB over Tailscale` (Advanced Personal Devices Only)
- Never use third-party ADB tunnel services. Use only official `adb`, open-source `scrcpy`, and your own private Tailscale network:
  ```text
  1. Phone: Enable Developer Options -> USB Debugging
  2. PC: Connect via USB and run: adb tcpip 5555
  3. Unplug USB and connect via Tailscale IP: adb connect <phone-tailscale-ip>:5555
  4. Launch open-source control: scrcpy
  ```
- **Security rules**:
  - Never forward or expose port `5555` to the public internet;
  - Use Tailscale ACLs to restrict port `5555` access strictly to your own primary PC;
  - Turn off network/wireless debugging when no longer needed.

---

## Project Stance

- **RustDeskTailscale** focuses strictly on desktop orchestration. It **will never** embed ADB private keys, integrate third-party remote-ADB tunnels, or bundle closed-source Android host binaries.
- Use remote-control tools strictly on **your own devices or devices for which you have explicit authorization**.
