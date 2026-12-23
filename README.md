[English](README.md) | [简体中文](README.zh-CN.md) | [Website](https://yuzhoujun.github.io/RustDeskTailscale/?lang=en) | [AtomGit Mirror](https://gitcode.com/yuzhoujun111/RustDeskTailscale)

# RustDeskTailscale

An open-source, lightweight **Tauri v2 + Rust** orchestrator and tray launcher for **Tailscale + RustDesk Direct IP Access**.

It provides a beginner-friendly Setup Wizard to deploy official Tailscale & RustDesk, guide personal Tailscale account creation, harden direct-access ports with **Tailscale-only firewall rules**, diagnose and bypass proxy/TUN interference, and preserve compatibility with **self-hosted RustDesk public servers** (`hbbs` / `hbbr`).

> **License & Compliance**: This repository contains only the orchestrator GUI and automation code (**AGPL-3.0** starting from `v0.6.0`; `v0.5.5` and earlier releases remain MIT). It **does not bundle or redistribute** RustDesk or Tailscale binaries—both are installed via official vendor channels, preserving their original signatures and licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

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
  - **Self-Hosted Public Node Compatibility**: Preserves existing `custom-rendezvous-server`, `relay-server`, `api-server`, and `key` settings by default, with optional update/reset and quick-connect by ID.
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
  - Defaults to parallel `"Auto (Fastest)"` mirror racing across GitHub Direct, `ghfast.top`, `gh-proxy.org`, and custom prefix, with `SHA256SUMS.txt` and signature verification.
- **Open JSON Language Packs**
  - Built-in `en-US` and `zh-CN` (with `_meta.shortCode`) plus zero-recompile external `locales/*.json` hot reload. See [locales/README.md](locales/README.md).
- **Safe Windows Uninstall**
  - Manual uninstall offers optional removal of RustDesk / Tailscale (**both unchecked by default**); `/UPDATE` and silent upgrades bypass the prompt completely.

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

1. **Open-Source Scope & Third-Party Rights**: The **AGPL-3.0 License** in this repository (`v0.6.0+`; `v0.5.5` and earlier remain MIT) covers only the RustDeskTailscale orchestrator GUI, automation scripts, and documentation, matching upstream RustDesk's license. This project **does not bundle, modify, or redistribute** RustDesk or Tailscale binaries. Both remain independent projects governed by their respective licenses, digital signatures, and trademarks.
2. **Product Positioning**: RustDeskTailscale is designed as a **personal remote-control workbench**. Because actual remote screen streaming relies on RustDesk's native engine, its out-of-the-box experience (frame rate, image quality, and weak-network optimization) does **not** necessarily outperform mature commercial remote-desktop products. Its primary value lies in providing a free, transparent, and self-controlled setup for personal devices without relying on public relay servers.
3. **Authorized Use & Responsibility**: This project is provided strictly for **personal learning, technical exchange, and legally authorized management of your own devices** (provided as-is, without warranty). **Never share or distribute** your personal Tailscale account, auth keys, or RustDesk device passwords. Unauthorized access to others' devices or any unlawful use is strictly prohibited; users assume full legal responsibility for their own usage.

---

## Versioning & License

- Versioning follows **SemVer 2.0.0** and release notes follow **Keep a Changelog 1.1.0** in [CHANGELOG.md](CHANGELOG.md).
- Licensed under the **AGPL-3.0 License** starting from `v0.6.0` (`v0.5.5` and earlier remain MIT) — see [LICENSE](LICENSE).
