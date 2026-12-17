[English](README.md) | [简体中文](README.zh-CN.md)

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
- **Dashboard & Low-Memory System Tray**
  - Lists tailnet devices with online status, Tailscale IP, MagicDNS, and per-device editable ports.
  - Double-click any online peer to launch `RustDesk --connect <ip>:<port>`.
  - Single-instance enforcement, `--tray` silent autostart, and close-to-tray mode.
- **P2P / DERP Diagnostics & Clash TUN Bypass**
  - Displays live peer route status (`P2P Direct` vs `DERP Relay`) and provides one-click `tailscale ping` latency & endpoint testing.
  - Detects active Clash/Mihomo/sing-box/v2rayN processes and generates copyable YAML rules & Clash Verge JS Global Override scripts so `tailscaled.exe` UDP hole-punching and `100.64.0.0/10` bypass TUN.
- **Mirror Acceleration & Dual-Mode Self-Updater**
  - Supports **Installed** (NSIS in-place upgrade) and **Portable** (`.portable` / `data/` self-contained + zip self-replace) runtime modes.
  - Offline-first update checks via GitHub Releases API + `releases.atom` fallback + `SHA256SUMS.txt` verification, with selectable mirrors (`GitHub Direct`, `ghfast.top`, `gh-proxy.org`, or custom prefix) also applied to official RustDesk downloads (Authenticode-verified).
- **Open JSON Language Packs**
  - Built-in `en-US` and `zh-CN` packs plus zero-recompile external `locales/*.json` loading. See [locales/README.md](locales/README.md).
- **Cross-Platform Architecture**
  - **Windows (x64)**: Full v0.1.0 feature parity (verified).
  - **Ubuntu / Linux & macOS**: Platform adapters (`src-tauri/src/platform/linux.rs`, `macos.rs`) included for peer discovery, TOML patching, and direct launch; full native packaging/testing planned in upcoming releases.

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
