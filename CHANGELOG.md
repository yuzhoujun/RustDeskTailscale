# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.1.0
