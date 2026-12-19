[English](README.md) | [简体中文](README.zh-CN.md) | [Website & Docs](https://yuzhoujun.github.io/RustDeskTailscale/?lang=en)

# RustDeskTailscale

An open-source, lightweight **Tauri v2 + Rust** orchestrator and tray launcher for **Tailscale + RustDesk Direct IP Access**.

It provides a beginner-friendly Setup Wizard to deploy official Tailscale & RustDesk, guide personal Tailscale account creation, harden direct-access ports with **Tailscale-only firewall rules**, and preserve compatibility with **self-hosted RustDesk public servers** (`hbbs` / `hbbr`).

> **License & Compliance**: This repository contains only the orchestrator GUI and automation code (MIT). It **does not bundle or redistribute** RustDesk or Tailscale binaries—both are installed via official vendor channels, preserving their original signatures and licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## Key Features

- **4-Step Guided Setup Wizard**
  - **Tailscale Onboarding**: One-click official installation (`winget`), step-by-step free personal account guide, `tailscale up` browser login with live polling, and unattended mode toggle.
  - **RustDesk Deployment**: One-click official installation and Windows background service verification.
  - **Custom Direct IP Port & Lossless TOML Patching**: Configures `direct-server = 'Y'` and custom `direct-access-port` in `RustDesk2.toml` using `toml_edit` with timestamped `.bak` backups.
  - **Strict Tailscale-Only Firewall Hardening**: Creates Windows Defender Firewall rules allowing inbound traffic on the chosen port **only from `100.64.0.0/10` and `fd7a:115c:a1e0::/48`**, with an option to disable overly broad `Any`-IP RustDesk inbound rules.
  - **Self-Hosted Public Node Compatibility**: Automatically detects existing `custom-rendezvous-server`, `relay-server`, `api-server`, and `key` settings, preserving them untouched by default (or letting you update/reset them and quick-connect by ID).
  - **Anti-Sleep Health Check**: Inspects Windows AC sleep/hibernate timeouts so unattended machines don't silently drop Tailscale connections.
- **Dashboard & Native Desktop Experience**
  - Collapsible sidebar (`212px` / `64px`) with `TS`/`RD` health ring badges, compact language switcher (`简`/`En`), native interaction guards, and hover-pausing startup tips.
  - Lists tailnet devices with online status, stacked IPv4/IPv6 click-to-copy, editable per-device ports, MagicDNS, and automatic peer latency probing on launch.
  - Double-click any online peer to launch `RustDesk --connect <ip>:<port>`.
  - Single-instance enforcement, localized system tray menu with real-time `--tray` autostart sync, and close-to-tray mode.
- **Network Optimization (P2P / DERP Diagnostics & Proxy TUN Bypass)**
  - Live `tailscale ping` latency and IPv4/IPv6 route probing (`P2P Direct` vs `DERP Relay`) at the top of the panel.
  - Scans running processes and Windows installed apps for Clash Verge / Mihomo / sing-box / v2rayN, rendering clickable client status bubbles (`running` > `installed`) with tailored YAML/JSON/JS bypass rules and 3-step setup guides.
- **Auto-Best Mirror & Dual-Mode Self-Updater**
  - Supports **Installed** (NSIS in-place upgrade) and **Portable** (`.portable` / `data/` self-contained + zip self-replace) runtime modes.
  - Defaults to `"Auto (Fastest)"` parallel mirror racing across GitHub Direct, `ghfast.top`, `gh-proxy.org`, and custom prefix (also applied to official RustDesk `.exe`/`.deb` downloads with SHA256/Authenticode verification).
- **Open JSON Language Packs**
  - Built-in `en-US` and `zh-CN` packs (with `_meta.shortCode` support) plus zero-recompile external `locales/*.json` loading with auto-generated `locales/README.md`.
- **Safe Windows Uninstall**: Manual uninstall optionally lets you remove RustDesk or Tailscale (both **unchecked by default**); in-place `/UPDATE` upgrades skip this prompt automatically.
- **Cross-Platform Architecture**
  - **Windows (x64)**: Full feature parity (NSIS setup & portable ZIP).
  - **Ubuntu / Linux**: `.deb` for system-wide `sudo`/`pkexec` boot-time deployment (`platform/linux.rs`), or `.AppImage` for unprivileged single-file client use.
  - **macOS (Apple Silicon)**: `.dmg` bundle with `platform/macos.rs` adapter.

---

## Project Structure

```text
RustDeskTailscale/
├── locales/                  # Open JSON language packs (en-US, zh-CN)
├── src/                      # Vite + TypeScript modern frontend
├── src-tauri/
│   ├── icons/                # Original SVG / PNG / ICO brand icons
│   └── src/
│       ├── commands.rs       # Tauri IPC commands
│       ├── config.rs         # Persistent user config.json
│       ├── i18n.rs           # Built-in + external locale loader
│       ├── models.rs         # Shared typed models
│       ├── network.rs        # Proxy detection & Clash TUN bypass generator
│       ├── rustdesk_toml.rs  # Lossless toml_edit parser & patcher
│       ├── tailscale.rs      # tailscale status --json & ping integration
│       ├── updater.rs        # Mirror downloader & dual-mode self-updater
│       └── platform/         # OS adapters (windows.rs, linux.rs, macos.rs)
├── docs/                     # Research & supplementary notes
├── legacy/                   # Archived .NET 4.8 WinForms & PowerShell prototypes
├── CHANGELOG.md              # Keep a Changelog 1.1.0 + SemVer 2.0.0
└── THIRD_PARTY_NOTICES.md    # Third-party license & signature notice
```

---

## Development & Build

### Prerequisites (Windows)
- Node.js 20+ & npm
- Rust toolchain (`x86_64-pc-windows-msvc`) + Visual Studio Build Tools
- Microsoft Edge WebView2 Runtime (pre-installed on Windows 10/11)

### Commands

```powershell
# Install frontend dependencies
npm install

# Run Rust unit tests
cargo test --manifest-path src-tauri/Cargo.toml

# Run in development mode
npm run tauri dev

# Build production release
npm run tauri build
```

### Runtime Flags

```powershell
# Normal launch (opens main window)
RustDeskTailscale.exe

# Silent tray launch (used by Windows autostart)
RustDeskTailscale.exe --tray
```

---

## Versioning & License

- Versioning follows **SemVer 2.0.0** and release notes follow **Keep a Changelog 1.1.0** in [CHANGELOG.md](CHANGELOG.md).
- Licensed under the **MIT License** — see [LICENSE](LICENSE).
