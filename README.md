[English](README.md) | [简体中文](README.zh-CN.md) | [Website](https://yuzhoujun.github.io/RustDeskTailscale/?lang=en) | [AtomGit Mirror](https://gitcode.com/yuzhoujun111/RustDeskTailscale)

# RustDeskTailscale

An open-source, lightweight **Tauri v2 + Rust** orchestrator and tray launcher for **Tailscale + RustDesk Direct IP Access**.

It provides a beginner-friendly Setup Wizard to deploy official Tailscale & RustDesk, guide personal Tailscale account creation, harden direct-access ports with **Tailscale-only firewall rules**, diagnose and bypass proxy/TUN interference, and preserve compatibility with **self-hosted RustDesk public servers** (`hbbs` / `hbbr`).

> **License & Compliance**: This repository contains only the orchestrator GUI and automation code. **Versions 0.5.5 and earlier are licensed under the MIT License; version 0.6.0 and later versions are licensed under the AGPL-3.0 License.** It **does not bundle or redistribute** RustDesk or Tailscale binaries—both are installed via official vendor channels, preserving their original signatures and licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Screenshots

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dashboard-en-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/dashboard-en-light.webp">
    <img alt="Dashboard" src="docs/assets/screenshots/dashboard-en-dark.webp" width="92%">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/terminal-en-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/terminal-en-light.webp">
    <img alt="Terminal & SFTP" src="docs/assets/screenshots/terminal-en-dark.webp" width="49%">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/transfer-en-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/transfer-en-light.webp">
    <img alt="Dual-Pane File Transfer" src="docs/assets/screenshots/transfer-en-dark.webp" width="49%">
  </picture>
</p>

*Rendered via our zero-PII sandbox generator (`npm run screenshots`) using placeholder data only.*

---

## Downloads & Supported Platforms

| Platform | Package | Notes |
| --- | --- | --- |
| **Windows x64** | `.exe` (NSIS Setup) | In-place `/UPDATE` upgrades; optional companion uninstall (**unchecked by default**). |
| **Windows x64** | `.zip` (Portable) | Self-contained directory with built-in zip self-update. |
| **Ubuntu / Debian** | `.deb` | Recommended for personal desktops & sudo servers (boot auto-connect, `tailscale0`, `ufw`). |
| **Linux x86_64** | `.AppImage` | Single-file portable Linux binary; run as an unprivileged client (no root needed). |
| **macOS (Apple Silicon)** | `.dmg` | Drag into Applications to launch. |
| **Android / iOS** | Official Apps | Use official Tailscale + RustDesk apps directly. See [docs/ANDROID-REMOTE.md](docs/ANDROID-REMOTE.md). |

- **Online Download Portal (with Mirror Selector)**: [yuzhoujun.github.io/RustDeskTailscale](https://yuzhoujun.github.io/RustDeskTailscale/?lang=en)
- **GitHub Releases**: [github.com/yuzhoujun/RustDeskTailscale/releases](https://github.com/yuzhoujun/RustDeskTailscale/releases)
- **AtomGit / GitCode China Mirror**: [gitcode.com/yuzhoujun111/RustDeskTailscale](https://gitcode.com/yuzhoujun111/RustDeskTailscale) *(auto-synced via GitHub Actions)*

---

## Key Features

- **4-Step Guided Setup Wizard & Offline Onboarding**
  - **Tailscale Onboarding**: One-click official installation (`winget` / `pkexec curl | sh`), offline 4-step registration modal that auto-opens on **Sign In** and auto-closes once connected, live login polling, and unattended mode toggle.
  - **RustDesk Deployment**: Official installation with download progress bar (Windows `.exe` / Ubuntu `.deb`) and service status verification.
  - **Custom Direct IP Port, Security & Lossless TOML Patching**: Configures `direct-server = 'Y'`, `direct-access-port`, `allow-remote-config-modification`, `verification-method`, and optional permanent password (via official `rustdesk --password`, never storing plaintext) with timestamped `.bak` backups.
  - **Zero-Window App-Branded Elevation**: Uses direct Win32 `ShellExecuteExW` (`SW_HIDE`, UAC shows `RustDeskTailscale.exe`), Linux `pkexec` self-helper (with `.AppImage` fallback), and macOS `osascript` branded prompt.
  - **Strict Tailscale-Only Firewall Hardening**: Restricts inbound access on the chosen port **only to `100.64.0.0/10` and `fd7a:115c:a1e0::/48`** (Windows Defender Firewall / Linux `ufw`), with one-click cleanup for broad `Any`-IP RustDesk rules.
  - **Self-Hosted Public Node Compatibility**: End-to-end `hbbs` / `hbbr` mode inside Setup Wizard Step 1 & Step 3 (safe defaults, no `0.0.0.0/0` inbound rule), live TCP connectivity & latency probes (`21115`/`21116`/`21117`), and lossless preservation of existing server keys.
  - **Anti-Sleep Health Check**: Detects Windows AC sleep/hibernate timeouts so unattended machines stay reachable.
- **Dashboard & Native Desktop Experience**
  - Collapsible sidebar (`212px` / `64px`) with `TS`/`RD` health ring badges, compact language switcher (`简`/`En`), WebKitGTK/WebView2-safe dropdowns, native interaction guards, and hover-pausing startup tips.
  - Stacked IPv4/IPv6 click-to-copy, editable per-device ports, window-open & focus auto-refresh, boot recovery polling, and **Refresh** button that probes all online peers in parallel.
  - Localized system tray menu with real-time `--tray` autostart sync and close-to-tray mode.
- **Network Optimization (P2P / DERP & Proxy TUN Bypass)**
  - Sends a lightweight `tailscale ping --tsmp` wakeup probe before Disco ping so idle peers upgrade cleanly from `DERP(hkg)` to direct P2P endpoints.
  - Scans running processes and Windows installed apps (parallel `tasklist` + `reg.exe`) for Clash Verge / Mihomo / sing-box / v2rayN, rendering instant clickable bubbles with tailored bypass rules & 3-step guides.
- **Auto-Best Mirror & Dual-Mode Self-Updater**
  - Supports **Installed** (NSIS `/UPDATE`) and **Portable** (`.portable` / `data/` + zip self-replace) runtime modes.
  - Defaults to parallel `"Auto (Fastest)"` mirror racing across GitHub Direct, `ghfast.top`, `gh-proxy.org`, dynamic weekly-probed mirrors, and custom prefix, with `SHA256SUMS.txt` and signature verification.
- **Built-in Terminal Workbench & SFTP**
  - Multi-tab & detachable multi-window SSH and local shells (`PowerShell` / `CMD` / `WSL` / `bash` / `zsh`) with Edge-style cross-window drag merging, full `htop`/`tmux`/`vim` TUI mouse & keyboard support, SSH auto-keepalive & quick reconnect (`R`), integrated SFTP file side pane (synced to the File Transfer queue + UTF-16/BOM preview), and remote text editor (`CRLF` / `LF` / `CR` + external editor watch).
- **Virtual Screen (RDP) & Headless Detection**
  - Multi-channel probing (`Direct` / `RDP` / `SSH` / `Files`), automatic headless display detection & warnings, and a Dashboard Quick History Picker for saved sessions.
- **Dual-Pane File Transfer Workbench**
  - Local + Remote SFTP and RustDesk transfer with checkbox & `Ctrl`/`Shift` multi-select, merged host rows, live latency picker, and configurable global / per-session download directories.
- **Encrypted Credential Vault, Privacy Mode & Multi-User Access Whitelist**
  - Argon2id + AES-256-GCM vault with optional master password, soft-lock mode, auto-lock policy, and encrypted `.rtvault` backup export/import (requires full UI unlock); RustDesk Privacy Mode 1/2 parallel status badges, viewer auto-request preference, one-click stuck-overlay reset (Windows + tray), and OS-level multi-user whitelist.
- **Companion Update Chain & Unified Notification Stack**
  - Detects and upgrades official Tailscale & RustDesk directly from Setup Wizard (Windows MSI-first + Authenticode signature verification, Linux `apt`/`.deb`), periodic background update checks, PCL/VS Code-style bottom-right notification stack, and 15 startup tips.
- **Open JSON Language Packs**
  - Built-in `en-US` and `zh-CN` (with `_meta.shortCode`) plus zero-recompile external `locales/*.json` hot reload. See [locales/README.md](locales/README.md).
- **Safe Windows Uninstall**
  - Manual uninstall offers optional removal of RustDesk / Tailscale (**both unchecked by default**); `/UPDATE` and silent upgrades bypass the prompt completely.

### Windows OpenSSH Authentication Note (Key Pairing Recommended)

- **Password login caveat**: On Windows—especially accounts using a **Microsoft Account + Windows Hello PIN**—your **Windows Hello PIN cannot be used as an SSH password**. Password-based SSH login requires a real local (or cached Microsoft account) password and explicit `PasswordAuthentication yes` configuration in `C:\ProgramData\ssh\sshd_config`.
- **Policy**: To avoid weakening host security defaults, **RustDeskTailscale intentionally does not enable Windows SSH password login automatically**.
- **Recommended — SSH Key Pairing**: Generate an Ed25519 key pair (`ssh-keygen -t ed25519`) and add your public key on the target Windows host:
  - **Standard user**: `%USERPROFILE%\.ssh\authorized_keys`
  - **Administrators group member**: `C:\ProgramData\ssh\administrators_authorized_keys` *(restrict ACLs to `SYSTEM` and `Administrators` only)*
- Once paired, bind the private key under **Settings → Keys & Credentials** for one-click passwordless SSH & SFTP in the built-in Terminal Workbench.

---

## Documentation & Official Guides

- **Project Website & Bilingual Quickstart**: [https://yuzhoujun.github.io/RustDeskTailscale/?lang=en](https://yuzhoujun.github.io/RustDeskTailscale/?lang=en)
- **AtomGit / GitCode Mirror**: [https://gitcode.com/yuzhoujun111/RustDeskTailscale](https://gitcode.com/yuzhoujun111/RustDeskTailscale)
- **Android Remote Control Guide**: [docs/ANDROID-REMOTE.md](docs/ANDROID-REMOTE.md)
- **Open Language Packs Guide**: [locales/README.md](locales/README.md)
- **Tailscale Official Quickstart**: [https://tailscale.com/docs/how-to/quickstart](https://tailscale.com/docs/how-to/quickstart)
- **Access Remote Desktops Using RustDesk (Tailscale Docs)**: [https://tailscale.com/docs/solutions/access-remote-desktops-with-rustdesk](https://tailscale.com/docs/solutions/access-remote-desktops-with-rustdesk)
- **Changelog & Compliance**: [CHANGELOG.md](CHANGELOG.md) · [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

---

## Project Structure

```text
RustDeskTailscale/
├── .github/                  # CI, cross-platform Release, Pages, and AtomGit sync workflows
├── docs/                     # GitHub Pages bilingual portal + ANDROID-REMOTE.md
├── locales/                  # Open JSON language packs (en-US, zh-CN)
├── src/                      # Vite + TypeScript frontend
├── src-tauri/
│   ├── icons/                # Original SVG / PNG / ICO brand icons
│   ├── windows/              # NSIS installer hooks & optional companion uninstaller
│   └── src/                  # Rust backend (tailscale, rustdesk_toml, network, updater, platform/)
├── CHANGELOG.md              # Keep a Changelog 1.1.0 + SemVer 2.0.0
└── THIRD_PARTY_NOTICES.md    # Third-party license & signature notice
```

---

## Development & Build

### Prerequisites (Windows)
- Node.js 20+ & npm
- Rust toolchain (`x86_64-pc-windows-msvc`) + Visual Studio Build Tools
- Microsoft Edge WebView2 Runtime (pre-installed on Windows 10/11)

```powershell
# Install frontend dependencies
npm install

# Run frontend build & Rust unit tests
npm run build
cargo test --manifest-path src-tauri/Cargo.toml

# Run in development mode
npm run tauri dev

# Build production release
npm run tauri build
```

Runtime flags: `RustDeskTailscale.exe` (normal GUI) / `RustDeskTailscale.exe --tray` (silent tray autostart).

---

## Author Statement & Disclaimer

1. **Open-Source Scope & Third-Party Rights**: **Versions 0.5.5 and earlier are licensed under the MIT License; version 0.6.0 and later versions are licensed under the AGPL-3.0 License** (matching upstream RustDesk's license). This covers only the RustDeskTailscale orchestrator GUI, automation scripts, and documentation. This project **does not bundle, modify, or redistribute** RustDesk or Tailscale binaries. Both remain independent projects governed by their respective licenses, digital signatures, and trademarks.
2. **Product Positioning**: RustDeskTailscale is designed as a **personal remote-control workbench**. Because actual remote screen streaming relies on RustDesk's native engine, its out-of-the-box experience (frame rate, image quality, and weak-network optimization) does **not** necessarily outperform mature commercial remote-desktop products. Its primary value lies in providing a free, transparent, and self-controlled setup for personal devices without relying on public relay servers.
3. **Authorized Use & Responsibility**: This project is provided strictly for **personal learning, technical exchange, and legally authorized management of your own devices** (provided as-is, without warranty). **Never share or distribute** your personal Tailscale account, auth keys, or RustDesk device passwords. Unauthorized access to others' devices or any unlawful use is strictly prohibited; users assume full legal responsibility for their own usage.

---

## Versioning & License

- Versioning follows **SemVer 2.0.0** and release notes follow **Keep a Changelog 1.1.0** in [CHANGELOG.md](CHANGELOG.md).
- **Versions 0.5.5 and earlier** are under the **MIT License**; **version 0.6.0 and later** new versions are under the **AGPL-3.0 License** — see [LICENSE](LICENSE).
