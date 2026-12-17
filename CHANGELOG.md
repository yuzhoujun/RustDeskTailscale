# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] - 2026-12-17

### Added
- **6-Layer Windows RustDesk Detection & Custom Path**: Extended `find_rustdesk_binary()` to probe custom user-specified paths, standard install folders, `sc qc RustDesk` service paths, Windows Uninstall registry (`InstallLocation` / `DisplayIcon`), running processes, and `PATH`; added a `Custom RustDesk.exe Path` input in Settings.
- **Live Download Progress Bar & Button Spinners**: Emits real-time `download-progress` events (downloaded MB, total MB, percentage, MB/s speed, and verification/install stages) rendered in a non-intrusive floating progress dock, plus inline loading spinners on Refresh, Recheck, Ping, Install, Deploy, and Update buttons.

### Changed
- **Direct Official Installer Downloads by Default**: `Install Official RustDesk` and `Install Official Tailscale` now download official installers directly with live progress and Authenticode signature verification across all download source presets (including `GitHub Official Direct`), falling back to `winget` only if direct download fails instead of opening a browser page.

### Fixed
- Fixed GitHub Releases API update checks to skip releases whose assets are still uploading, and added clear 404 guidance when assets or mirrors have not synced yet.
- Fixed long URLs overflowing toast notifications by enabling proper word wrapping (`overflow-wrap: anywhere`).

## [0.2.0] - 2026-12-17

### Added
- **Mirror-Accelerated Downloads & RustDesk Signature Check**: Added configurable download sources (`GitHub Official Direct`, `ghfast.top`, `gh-proxy.org`, and `Custom Mirror Prefix`) for both app updates and official RustDesk installer downloads, verifying Windows Authenticode digital signatures (`Get-AuthenticodeSignature`) before running downloaded installers.
- **Dual-Mode Runtime (Installed vs. Portable) & Offline-First Updater**:
  - Automatically detects Portable mode (when `.portable` or `data/` exists next to the executable) versus Installed mode (`%APPDATA%\RustDeskTailscale\`), isolating portable `config.json` and `locales/` cleanly.
  - Added offline-first self-update checks (manual or opt-in startup check) using GitHub Releases API with `releases.atom` fallback (direct or mirrored), `SHA256SUMS.txt` verification, NSIS in-place upgrade launch, and self-replacing Portable `.zip` update script.
- **P2P / DERP Diagnostics & Clash TUN Bypass Generator**:
  - Added live peer route badges (`P2P Direct` vs `DERP Relay`) from `tailscale status --json` and inline `tailscale ping` latency/endpoint probing.
  - Added a dedicated **P2P & Proxy** diagnostics tab that detects common proxy clients (Clash Verge, Mihomo, sing-box, v2rayN) and generates all-in-one Clash/Mihomo YAML rules, Clash Verge / Mihomo Party JS Global Scripts (New & Merge modes with 3-step guide), plus v2rayN and sing-box bypass snippets to keep `tailscaled.exe` UDP traversal and `100.64.0.0/10` direct.

### Changed
- Updated Ubuntu GitHub Actions dependencies to include `libssl-dev` and `pkg-config` for `reqwest` (`native-tls`).
- Eliminated startup white flash and slow PowerShell locale probe by loading system locale hints from the frontend, revealing the window after the first themed frame, and parallelizing `get_fast_overview` + background `get_system_health`.

### Fixed
- Fixed scroll jumping on copy/toast actions across all views by decoupling `#toast-root` from full-page re-renders and preserving `.main` scroll position.
- Improved `tailscale ping` parsing (`--c 8`) to accurately report direct P2P endpoints and latencies whenever DISCO NAT traversal upgrades past initial DERP packets.

## [0.1.0] - 2026-12-16

### Added
- **Tauri v2 + Rust Cross-Platform Architecture**: Replaced the Windows-only C# WinForms prototype with a modern Tauri v2 + Rust + TypeScript desktop application (`platform/windows.rs`, `platform/linux.rs`, `platform/macos.rs`).
- **Guided 4-Step Setup Wizard**:
  - Official Tailscale deployment via `winget` (with browser fallback) and interactive onboarding guide for creating a personal Tailscale account (`tailscale up` + live polling + unattended mode).
  - Official RustDesk deployment via `winget` (with GitHub Releases fallback) and Windows service checks.
  - Lossless `RustDesk2.toml` configuration patching (`toml_edit`) to enable Direct IP Access on a custom listening port while creating timestamped `.bak` backups.
  - Verification checklist including listening port check and Windows AC sleep/hibernate anti-disconnect health warnings.
- **Self-Hosted Public Node Compatibility**: Automatically detects existing `custom-rendezvous-server`, `relay-server`, `api-server`, and `key` entries in `RustDesk2.toml`, preserving them untouched by default or allowing updates/resets plus quick ID connection from the Dashboard.
- **Device Dashboard & System Tray**: Online/offline Tailscale peer list with per-device custom port overrides, double-click direct connection, single-instance guard, `--tray` silent autostart support, and close-to-tray low-memory residency.
- **Open JSON Language Packs**: Built-in `en-US` and `zh-CN` translations plus automatic discovery of external `<locale>.json` packs with fallback to `en-US`.
- **Original Icon Assets & Bilingual Docs**: Added original SVG/PNG/ICO/ICNS brand artwork, `README.md` (English), `README.zh-CN.md` (Chinese), `locales/README.md`, and `THIRD_PARTY_NOTICES.md`.
- **GitHub Actions CI & Cross-Platform Release Workflows**: Added `.github/workflows/ci.yml` (Windows + Ubuntu checks) and `.github/workflows/release.yml` (building Windows NSIS + Portable ZIP, Ubuntu `.deb` / `.AppImage`, macOS `.dmg`, and `SHA256SUMS.txt`).

### Changed
- Archived the original `.NET Framework 4.8` WinForms and PowerShell/WPF prototypes into `legacy/` for reference.
- Removed the previously extracted `RustDesk.exe` icon so the repository contains only original brand assets.

### Fixed
- **Windows Firewall Detection & Silent UAC Helper**: Handled Windows Defender Firewall's internal CIDR-to-netmask normalization (`100.64.0.0/10` -> `100.64.0.0/255.192.0.0`) so strict firewall rules are accurately detected as active, and added `-WindowStyle Hidden` to elevated PowerShell invocations.

### Security
- Added strict Windows Defender Firewall hardening (`RustDeskTailscale - Direct IP (Tailscale Only)`) restricting inbound Direct IP access to Tailscale CGNAT ranges (`100.64.0.0/10` and `fd7a:115c:a1e0::/48`).
- Added an option to disable overly broad inbound `RustDesk.exe` firewall rules that allow `Any` remote IP.
- Enforced least-privilege execution: the GUI and autostart tray run unprivileged, requesting UAC elevation only when installing official packages, modifying service configs, restarting the RustDesk service, or updating firewall rules.

[Unreleased]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.1.0
