# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.6-beta.2-win-linux] - 2026-12-30

### Added
- **Shared Multi-Hop `ProxyJump` Chip Picker & `~/.ssh/config` Alias Listing** (#5): Added `list_ssh_config_aliases` backend command and extracted a shared ProxyJump picker used in both the **New Connection** modal (moved up above auth tabs) and **Edit Session** modal. Includes readable multi-hop chips (resolving `session:<id>` to friendly labels), `<optgroup>` candidates for saved SSH sessions / `~/.ssh/config` aliases / online Tailscale nodes, safe replace-by-default selection with an explicit **+ Next Hop** append button, and clear background-chaining guidance (no need to manually open a jump host tab or configure port forwards first).
- **Per-Session Tunnel History & Enhanced Template Controls** (#5): Upgraded the Tunnels modal to show **Start / Stop**, **Auto-start**, and **Delete** on every history/template row, **Save as Template** on running tunnels, local ad-hoc history fallback for unsaved sessions, and a one-click **Save Session for Persistent Templates** button when the session is not yet in the vault.

### Changed
- **Hardened `ProxyJump` Backend Resolution & Diagnostics** (#5): Tailscale peer jump hops now back-lookup matching Vault SSH sessions, `~/.ssh/config` entries, and bound Vault device keys before falling back to the target session user. Added `HostName` and short-label (`.local` / FQDN) matching in `resolve_ssh_config_alias_for_user`, downgraded password-only hop sessions without a saved credential ID to `auto`, added local key fallback when a jump hop's password fails (unless `IdentitiesOnly` is set), and included jump source and auth mode in error prefixes.
- **Multi-Tier Linux Display Probe with Source Details** (#7): Upgraded `POSIX_DISPLAY_CHECK_SCRIPT` to fall back from DRM sysfs -> active X11 (`xrandr --query` with automatic user `XAUTHORITY` discovery and `timeout 2`) -> active Wayland session (`wlr-randr` / `kscreen-doctor` / socket check), and updated Windows WMI markers with source tags (`wmi-monitor` / `wmi-video` / `wmi-none`). Surfaces probe source detail (`drm`, `xrandr :1 1920x1080`, `wayland wayland-0`, etc.) in `SshDisplayStateEvent`, diagnostic logs, and the headless badge tooltip.

### Fixed
- **Modal Backdrop Drag-Selection Accidental Close** (#6): Added shared `bindBackdropClose` helper (`src/modal_utils.ts`) verifying both `pointerdown` and `click` occur on the backdrop itself, and applied it across all 11 modal backdrops in `src/terminal.ts`, `src/main.ts`, and `src/transfer.ts` so dragging text selection outside a dialog never discards edits or skips file conflicts.
- **Tunnel Template Session Matching & `savedSessionId` Propagation** (#5): Relaxed `findSavedSessionForTerm` to assist matching by `hostname`, `linkedHost`, Tailscale peer, and short domain label, and ensured newly saved SSH sessions propagate `req.savedSessionId` into `createSessionPane`.

## [0.6.6-beta.1-win-linux] - 2026-12-29

### Added
- **Native Multi-Hop `ProxyJump` SSH Chaining** (#3): Added `SshJumpHop` and `jump_handles` chaining via `russh` `channel_open_direct_tcpip` -> `connect_stream` (up to 5 hops, cycle-guarded, with periodic keepalive pings across jump hops). Supports `session:<id>`, `~/.ssh/config` aliases, saved SSH sessions, Tailscale peer hostnames, and raw `user@host:port` / `[ipv6]:port` specs while keeping PTY, SFTP, remote editor, monitor, and tunnels fully transparent.
- **`~/.ssh/config` `ProxyJump` & `IdentitiesOnly` Parsing** (#3): Extended `parse_ssh_config_text` and added `resolve_ssh_config_alias` / `parse_proxy_jump_spec`; selecting a config candidate prefills `ProxyJump` and `IdentitiesOnly`, and `IdentitiesOnly` prevents fallback scanning of unrelated local keys when an explicit key is set.
- **Persistent Tunnel Templates & Auto-Restore** (#3): Added `TunnelTemplate` storage on `SavedSession` with UI controls in the Tunnels modal to save templates, toggle `Auto-start`, and delete templates; templates (and runtime tunnels) automatically start on connect and restore on reconnect.
- **Fallback SSH Entry One-Click Switch** (#3): Added `fallbackSessionId` selector when editing saved SSH entries, displaying a one-click **Try Fallback** button in the connect modal error banner when a primary SSH entry fails.
- **SSH Auth Failure Diagnostics (Banner & Allowed Methods)** (#3): Captured remote SSH server identification (`kex_done` -> `session.remote_sshid()`) and server-advertised `remaining_methods` from `AuthResult::Failure`, appending `[Server Banner: ...]` and `[Allowed auth methods: ...]` to auth errors and `diag_log`.

## [0.6.5] - 2026-12-29

Cross-platform stable release rolling up `v0.6.5-beta.1-win-linux`, closing Issues #1, #2, and #4 (prerelease entry preserved below).

### Added
- **SSH Uplink Keepalive, Real Disconnect Reasons & Auto-Reconnect** (closes #4): OS-level TCP `SO_KEEPALIVE` via `socket2` plus an independent `russh` `send_ping()` heartbeat task (prevents unilateral drops under continuous TUI output like `htop`), real disconnect reason capture via `Handler::disconnected` (printed to terminal & logged to `diag_log`), and an optional **Auto-Reconnect SSH** toggle (3 backoff retries: 2s / 4s / 8s).
- **Terminal Context Menu Reset & Full Viewport Clear** (closes #4): Added **Reset Terminal (Exit Stuck TUI)** to the right-click menu, upgraded **Clear** to wipe both viewport and scrollback (`\x1b[2J\x1b[3J\x1b[H` + `term.clear()`), and allowed normal right-click menus whenever a session is closed.
- **Windows Unattended Boot-Readiness Detection & Hardening** (closes #1, #2): Probed Tailscale `ForceDaemon` (`tailscale debug prefs`), `Tailscale` service start mode (`DelayedAuto` / `Auto` / `Manual` / `Disabled`), optional `RustDeskTailscale-BootWatchdog` scheduled task, and `Self.KeyExpiry`; added mandatory `ForceDaemon == true` read-back verification, `delayed-auto` anti-race option, `SYSTEM` 60s startup watchdog task (auto-cleaned on disable and uninstall via `uninstall-companions.ps1`), Dashboard badge/banner, Setup Wizard Step 1 hardening panel, Step 4 checklist rows, and `diag_log` `Event ID 7001` summaries.

### Changed
- **Autostart Copy Clarification** (closes #1, #2): Clarified `tray.autostart` and `settings.autostart` as `Start Tray at Login` / `登录后自启托盘` to distinguish post-login tray launch from pre-login Windows Tailscale Unattended Mode.
- **SSH Keepalive Scope Hint**: Noted in `Settings → Environment` that keepalive changes apply to new SSH connections.

### Fixed
- **Frozen `htop`/TUI State After SSH Disconnect & Reconnect** (closes #4): Writes a TUI safety reset sequence (exit alternate screen, disable mouse/focus/bracketed-paste tracking, restore cursor & SGR) on `ssh-closed` and resets the terminal buffer before draining output on `reconnectSession()`.

## [0.6.5-beta.1-win-linux] - 2026-12-29

### Added
- **SSH Uplink Keepalive & Real Disconnect Reasons** (fixes #4): Enabled OS-level TCP `SO_KEEPALIVE` via `socket2` alongside an independent `russh` `send_ping()` heartbeat task (so continuous TUI output like `htop` never starves uplink keepalive), implemented `Handler::disconnected` to capture and report real disconnect reasons (transport error, server disconnect, keepalive timeout, EOF) into the terminal and `diag_log`, and added an optional **Auto-Reconnect SSH** setting (3 backoff retries: 2s / 4s / 8s).
- **Terminal Context Menu Reset & Viewport Clear** (fixes #4): Added **Reset Terminal (Exit Stuck TUI)** to the right-click menu, upgraded **Clear** to clear both viewport and scrollback (`\x1b[2J\x1b[3J\x1b[H` + `term.clear()`), and allowed normal right-click context menus whenever a session is closed.
- **Windows Unattended Boot-Readiness Detection & Hardening** (fixes #1, #2):
  - Added live probing for Tailscale `ForceDaemon` (`tailscale debug prefs`), `Tailscale` Windows service start mode (`DelayedAuto` / `Auto` / `Manual` / `Disabled`), optional `RustDeskTailscale-BootWatchdog` scheduled task, and `Self.KeyExpiry`.
  - Upgraded **Enable Unattended Hardening** to perform mandatory `ForceDaemon == true` read-back verification, optionally switch `Tailscale` service to `delayed-auto` to avoid early-boot `Event ID 7001` dependency races, and optionally register a `SYSTEM` startup watchdog task (60s delay after boot) — automatically removed when disabling unattended mode or uninstalling (`uninstall-companions.ps1`).
  - Added status badges and warning banner on Dashboard, Setup Wizard Step 1 hardening controls, post-login guidance toast, and Step 4 checklist rows for Windows unattended readiness & Tailscale node key expiry.
  - Extended sanitized diagnostic reports (`diag_log`) with `unattended`, `svc_start`, `boot_watchdog`, `key_expiry`, and `Event ID 7001` dependency-failure summaries since last boot.

### Changed
- **Autostart Copy Clarification** (fixes #1, #2): Clarified `tray.autostart` and `settings.autostart` wording (`Start Tray at Login` / `登录后自启托盘`) to distinguish post-login tray launch from pre-login Windows Tailscale Unattended Mode.
- **SSH Keepalive Scope Hint**: Noted in `Settings → Environment` that keepalive changes apply to new SSH connections.

### Fixed
- **Frozen `htop`/TUI State After SSH Disconnect & Reconnect** (fixes #4): Always writes a TUI safety reset sequence (exit alternate screen, disable mouse/focus/bracketed-paste tracking, restore cursor & SGR) on `ssh-closed` and resets the terminal buffer cleanly before draining output on `reconnectSession()`.

## [0.6.4] - 2026-12-27

Cross-platform stable release rolling up `v0.6.4-beta.1-win-linux` along with enriched diagnostic details, localized Windows power-check fixes, and cleaner Issue templates / documentation.

### Added
- **Lightweight Diagnostic Ring-Buffer Logger (`diag_log`)**: Bounded in-memory ring buffer (200 entries) + rolling `diag.log` (512 KB cap) recording startup, `netcheck`, updater, install/deploy, elevation cancellations, privacy toggles, OpenSSH/RDP setup, user-access policy, and connection errors with strict inline secret scrubbing.
- **One-Click Sanitized Diagnostic Report Export**: Available in **Network** and **Settings → About** with auto-sanitization (ON by default), **Copy Issue Markdown**, native **Export Report (`.md`)**, **Preview Report** modal, and **Open GitHub Issues** link. Includes:
  - OS build / Linux distro & desktop session (`XDG_SESSION_TYPE`, `XDG_CURRENT_DESKTOP`, `DISPLAY`), app/runtime mode.
  - Tailscale `local_v6`, `exit_node`, and sanitized `Health` warnings.
  - Full `tailscale netcheck`: NAT type, `GlobalV4` / `GlobalV6` presence (sanitized), `HairPinning`, UPnP/PMP/PCP, preferred DERP, and top 6 DERP latencies.
  - Safe allow-listed VPN/TUN interface state, Tailscale interface state, and boolean system-proxy status (never exposes proxy URLs or arbitrary LAN adapters).
  - Peer table with `Home DERP` header and active `CurAddr` fallback when no manual live ping has been run yet.
- **GitHub Issue Templates & README Troubleshooting Guides**: Clean separated English/Chinese Issue forms (`.github/ISSUE_TEMPLATE/{bug_report.yml,feature_request.yml,config.yml}`) and concise diagnostic export instructions in `README.md` and `README.zh-CN.md`.

### Changed
- **Cleaner `netcheck` Diagnostic Log Formatting**: Replaced Rust `Some(...)` Debug output with clean `true` / `false` / `unknown` and `hkg(76.1ms)` values.

### Fixed
- **Localized Windows Power-Plan Detection**: Fixed `parse_powercfg_ac_minutes` on Chinese/non-English Windows where `powercfg /q` translates `"AC"`, restoring accurate sleep/hibernate warnings.
- **Dashboard Peer Table Responsive Action Column**: Tightened `.peer-table` spacing and wrapped action buttons below `980px` so buttons remain visible without horizontal clipping on laptop viewports.

## [0.6.4-beta.1-win-linux] - 2026-12-27

### Added
- **Lightweight Diagnostic Ring-Buffer Logger (`diag_log`)**: Added an in-memory ring buffer (200 entries) backed by a bounded rolling file (`diag.log`, 512 KB cap) capturing startup, `netcheck`, updater, Tailscale/RustDesk installation & deployment, elevation cancellations, OpenSSH/RDP setup, user-access policy, and connection errors. Strictly scrubs inline secret assignments (`password=`, `passphrase=`, `secret=`, `token=`, `key=`) and never records passwords, private keys, or self-hosted keys.
- **One-Click Sanitized Diagnostic Report Export (for Issues)**:
  - Added a **Diagnostic Report Export** card in both **Network Diagnostics** and **Settings → About** with an **Auto-sanitize** toggle (ON by default), **Copy Issue Markdown**, **Export Report (`.md`)** (cross-platform native Save dialog), **Preview Report** modal, and **Open GitHub Issues** shortcut.
  - Reports bundle OS/app/runtime metadata, Tailscale/RustDesk/Firewall/Power/OpenSSH/RDP status, full `tailscale netcheck` (including NAT type, UPnP/PMP/PCP, preferred DERP, and **top 6 DERP latencies**), detected proxy/TUN clients, peer link summary (merging live pings & port probes), and recent diagnostic log entries.
  - Deterministic `Sanitizer` anonymizes self/peer hostnames, OS usernames, profile path segments, `*.ts.net` domains, Tailscale `100.64.0.0/10` / `fd7a:115c:a1e0::/48` addresses, and public IPv4/IPv6 addresses without double-replacing placeholders.
- **GitHub Issue Templates**: Added `.github/ISSUE_TEMPLATE/{bug_report.yml,feature_request.yml,config.yml}` guiding reporters to attach the sanitized diagnostic report exported from the app.

### Fixed
- **Dashboard Peer Table Responsive Action Column**: Added responsive `.peer-table` sizing and button wrapping below `980px` so all 5 peer action buttons (`Connect` / `RDP` / `Terminal` / `Files` / `Ping`) stay visible without horizontal clipping at standard laptop window widths.

## [0.6.3] - 2026-12-27

Cross-platform stable release rolling up all improvements and fixes verified across `v0.6.3-beta.1-win-linux` through `v0.6.3-beta.7-win-linux` (all prerelease entries remain preserved below).

### Added
- **Multi-Tab Detached Terminal Windows & Edge-Style Cross-Window Merging**: Pop any SSH or local shell tab into a standalone native window (`term-*`) with live PTY/SFTP/monitor/tunnels, hover micro-buttons (`‹` / `›` / `↗` / `↙`), pointer-drag reordering, screen-coordinate cross-window drag merging, right-click **Merge into Window**, and instant zero-flash startup.
- **SSH Auto-Keepalive & In-Place Quick Reconnect**: Configurable `keepalive_interval` (15s/30s/60s/120s chips, `keepalive_max = 5`, `nodelay = true`) and one-key `R` / toolbar / context-menu reconnect preserving exact tab position.
- **End-to-End Self-Hosted (`hbbs`/`hbbr`) Mode & Probes**: 3-way network access mode in Setup Wizard Step 1 & mode-aware Step 3 (never exposing inbound `0.0.0.0/0`), plus live TCP probes for `hbbs`/`hbbr` (`21115`/`21116`/`21117`).
- **Encrypted Credential Vault Backup (`.rtvault`)**: Cross-platform Argon2id + AES-256-GCM export and idempotent merge import (strictly gated on full UI unlock).
- **SFTP Side-Pane Sync, Sortable Lists & Zero-Login OS Sniff**: Synced SSH SFTP uploads/downloads live into the File Transfer bottom queue, added folder-first sorting (`Name`/`Size`/`Modified Time`), SSH banner OS sniff + standalone custom host grouping, and single-host refresh.
- **Privacy Mode 1/2 Controls, Auto-Request & Recovery**: Instant-apply Privacy Mode card with dynamic parallel status badges (`Not Configured`, `Mode 1 · RD Overlay`, `Mode 2 · Pure Black` / `No Driver`, `macOS Pure Black`, `Virtual Display Ready`, `Auto-Request On`), always-visible Windows VDD install button (disabled on Linux with tooltip), controller-side auto-request preference, and one-click **Reset Stuck Privacy Screen** (Settings + Windows tray menu).

### Changed
- **Setup Wizard & Settings Reorganization**: Merged Step 2 Security + RustDesk path detection, added Step 1 Tailscale detected path row and clearer system-directory install hints, moved Privacy Mode to `Settings → Environment` (defaulting off on first deploy), and moved External Editor to `Settings → General` with responsive checkbox layout.

### Fixed
- **Full TUI Mouse & Keyboard Interaction**: Fixed `htop`, `tmux`, and `vim` interaction (`onBinary` raw-byte writes, `browserAcceleratorKeys: false`, `.xterm` keydown guard bypass, `Ctrl+Shift+V` / `Cmd+V`, `Shift+Right-Click`, `macOptionIsMeta: true`, and `FitAddon` bottom-row clipping).
- **SFTP UTF-16 / BOM Preview & Detached Window Lifecycle**: Fixed UTF-16 LE/BE and UTF-8 BOM text preview/editing (e.g. Windows `desktop.ini`), eliminated the Windows WebView2 STA deadlock on detached windows via `async` commands + `detached_window_ready` guard + `reveal_detached_terminal_window` + ACL permissions, and raised the main window when jumping to File Transfer.

## [0.6.3-beta.7-win-linux] - 2026-12-26

### Fixed
- **Detached Terminal Window Vanishing After Tear-Off**: Added missing Tauri v2 `core:window:allow-show` / `core:window:allow-set-focus` permissions, introduced backend `reveal_detached_terminal_window` command (plus a 1500 ms visibility safety net so a detached window can never stay hidden), triggered a post-reveal resize event for xterm `FitAddon`, and switched `terminal-adopt-tab` to a target-filtered global event payload.

### Changed
- **Concise Privacy Auto-Connect Hint**: Removed the extra parenthetical note from `settings.env.privacy_auto_connect_hint` in both `zh-CN` and `en-US` locales.

## [0.6.3-beta.6-win-linux] - 2026-12-26

### Added
- **Edge-Style Multi-Tab Detached Terminal Windows & Cross-Window Merging**:
  - Upgraded detached terminal windows (`term-*`) to hold multiple tabs, reorder tabs horizontally, pop a tab out into another window, or merge tabs between any two open RT windows via pointer drag-and-drop (screen-coordinate hit-testing) or the tab right-click menu (**Merge into Window**).
  - Clicking **Open in File Transfer** from a detached window now focuses and raises the main window automatically.
- **SFTP Side-Pane Upload/Download Sync to File Transfer Queue**:
  - `sftp_upload_file`, `sftp_download_file_to`, and `sftp_download_entry` now emit `transfer-progress` events so uploads and downloads started from the SSH terminal SFTP side pane (in main or detached windows) appear live in the **File Transfer** bottom queue.
- **Privacy Mode Parallel Status Badges & Always-Visible Driver Button**:
  - Replaced the single Active/Off badge in **Settings → Environment → Privacy Mode & Virtual Display** with parallel status badges (`Not Configured`, `Mode 1 · RD Overlay`, `Mode 2 · Pure Black` / `Mode 2 · No Driver`, `macOS Pure Black`, `Virtual Display Ready`, `Auto-Request On`).
  - Kept the one-click **Install Virtual Display Driver** button visible on Windows whenever the driver is not installed (and shown disabled on Linux with an explanatory tooltip).

### Changed
- **Setup Wizard Path Clarity (Steps 1 & 2)**:
  - Added a read-only **Detected path** row to Step 1 (Tailscale) matching Step 2 (RustDesk), clarified that official one-click installers use OS system directories (`C:\Program Files\...` / `/usr/bin`), and renamed the Step 2 button to **Specify Portable / Custom Path**.
- **Privacy Auto-Request Hint**: Clarified that if the target host has not allowed Privacy Mode, RustDesk only shows a permission notice and keeps the session usable.

### Fixed
- **Detached Terminal Startup Speed & White-Flash Elimination**: Detached windows now start hidden (`visible(false)`), receive theme/locale/font/download prefs in the handoff payload, skip non-essential startup IPCs, fit xterm on the next animation frame, and reveal only once ready.

## [0.6.3-beta.5-win-linux] - 2026-12-26

### Added
- **Viewer Auto-Request Privacy Mode Preference (`Settings → Environment`)**:
  - Added a cross-platform controller preference toggle to automatically request Privacy Mode on RustDesk connect, syncing `[options] privacy-mode = 'Y'/'N'` in local `RustDesk2.toml`, updating existing `peers/*.toml` profiles (`privacy_mode = true/false`), and syncing the target peer profile before launching RustDesk.
  - Clearly labeled host-side options as **Mode 1** (RD Overlay / driver-free) and **Mode 2** (Pure Black / VirtualDisplay driver) and separated host permission from controller auto-request behavior, with a warning against overlapping with other remote-desktop tools.
- **Reset Stuck Privacy Screen Recovery Action**:
  - Added a one-click **Reset Stuck Privacy Screen** button inside the Privacy Mode card (Windows) and in the Windows system tray menu to terminate lingering `RuntimeBroker_rustdesk.exe`, call best-effort `BlockInput(false)`, and restart the RustDesk service.

### Changed
- **Setup Wizard Privacy Mode Default**: Stopped automatically enabling `RD Overlay` on Windows first deploy; Privacy Mode now remains off until explicitly enabled by the user.

### Fixed
- **SFTP UTF-16 / BOM Text Preview & Edit**: Added `decode_preview_text` handling for UTF-16 LE, UTF-16 BE, and UTF-8 BOM text files (e.g., Windows `desktop.ini`) so they open in the built-in preview/editor instead of being rejected as binary, while still rejecting true binary headers.
- **Detached Terminal Window WebView2 Deadlock & Drag Tear-Off**:
  - Converted `open_detached_terminal_window`, `merge_detached_terminal_to_main`, and `close_detached_terminal_window` to `async` Tauri commands to eliminate the Windows WebView2 STA deadlock that produced blank child windows.
  - Switched detached window detection to `getCurrentWebviewWindow().label`, added a `detached_window_ready` guard so uninitialized windows can never block `CloseRequested`, delayed window destroy by 40 ms after IPC replies, added error fallback rendering, and hardened pointer-event tab drag/tear-off handling (`detachingIds` lock, `preventDefault`, separated `pointercancel`, `touch-action: none`, `40px` vertical threshold).

## [0.6.3-beta.4-win-linux] - 2026-12-25

### Added
- **Terminal Tab Hover Micro-Buttons & Pointer-Drag Reordering**:
  - Hovering over a terminal tab reveals compact `‹` (Move Left), `›` (Move Right), and `↗` (Pop Out) / `↙` (Merge Back) overlay micro-buttons right beside the close button, cleanly hiding when hovered away.
  - Added pointer-event drag reordering inside the tab bar (without re-enabling HTML5 file drag) plus vertical tear-off detection with a floating drop hint badge.
- **Detached Terminal Windows & Merge Back**:
  - Pop any SSH or local shell tab out into its own native Tauri window (`term-*`) while keeping the underlying backend PTY, SFTP side pane, tunnels, and monitor bar live (256 KB rolling output buffer handoff).
  - Main window continues tracking detached SSH sessions (sidebar dot & File Transfer view) and supports one-click **Merge to Main** button, tab hover/context menu action, or drag-out merge back.
  - Closing a detached OS window directly follows native window convention: confirms if active SSH tunnels exist, then disconnects and closes the session without hiding to tray.

### Changed
- **Instant-Apply Privacy Mode Card (`Settings → Environment`)**:
  - Removed the redundant description line and manual **Apply Privacy Mode** button; switching modes now applies immediately and adds an **Active / Off / Applying...** status badge in the card header (reverting automatically if elevation is cancelled).
- **Wizard First-Deploy Privacy Default**: On Windows machines where `enable-privacy-mode` has never been configured (`!privacy_mode_configured`), Setup Wizard automatically enables **RD Overlay** (`privacy_mode_impl_exclude_from_capture`) during first deploy while preserving any user choice afterwards.

## [0.6.3-beta.3-win-linux] - 2026-12-25

### Added
- **Self-Hosted (`hbbs`/`hbbr`) End-to-End Network Mode**:
  - Upgraded **Setup Wizard → Step 1** to a 3-way network access mode (`Tailscale Private Direct` / `Self-Hosted RustDesk Server` / `Keep Existing`), moving the `hbbs` / `hbbr` / `API` / `Public Key` form directly into Step 1 with a Public Key security reminder and an option to clear residual self-hosted fields when returning to pure Tailscale mode.
  - Updated **Setup Wizard → Step 3** to be mode-aware: in self-hosted mode, Direct IP (`21118`) defaults off, inbound `0.0.0.0/0` is never offered, broad RustDesk inbound rules can be disabled, and Tailscale private-only direct access (`100.64.0.0/10`) lives inside an optional advanced section.
  - Adapted Sidebar (`HBBS`), Dashboard top summary card, Environment readiness chips, and Wizard Step 4 checks for self-hosted mode.
- **Self-Hosted Server Connectivity Probe (`Network`)**: Added automatic TCP connectivity & latency probing for `hbbs` NAT test (`21115`), `hbbs` ID/Rendezvous (`21116`), and `hbbr` Relay (`21117`) when self-hosted mode is active.
- **Encrypted Credential Vault Backup (`.rtvault`)**: Added cross-platform native Save/Open dialogs and Argon2id + AES-256-GCM encrypted backup export and idempotent merge import (credentials, device keys, sessions, and non-conflicting host aliases). Both export and import require the vault to be fully UI-unlocked (`!ui_locked`).
- **Zero-Login SSH Banner OS Sniff & Single-Host Refresh**: `tcp_port_probe` reads up to 128 bytes (180 ms timeout, after recording TCP connect latency) to infer `linux` / `windows` / `macos` from SSH banners; added `osHint` to `SavedSession` and `TcpEndpointProbeResult`, manual OS selector in custom host modal, protocol/OS status badges, and a single-host refresh button on standalone custom host cards.
- **Terminal Tab Bar Interactions**: Added middle-click tab close, right-click tab context menu (`Reconnect`, `Copy Connection Info`, `Close Others`, `Close to the Right`, `Close Tab`), and a confirmation prompt when closing an SSH tab with active port-forwarding tunnels.
- **Sortable File Lists (File Transfer & SFTP)**: Added folder-first sorting by `Name` / `Size` / `Modified Time` (ascending/descending) in both Dual-Pane File Transfer and the Terminal SFTP side pane.

### Changed
- **Setup Wizard & Settings Reorganization**:
  - Merged **Security & Access Password** (with standalone **Apply Security Settings** action) and **Auto-Detected RustDesk Executable Path** (with optional custom override for portable installs) into **Setup Wizard → Step 2**.
  - Moved **Privacy Mode & Virtual Display** into a standalone card under **Settings → Environment** (applied independently without altering firewall rules).
  - Moved **External Text Editor** to **Settings → General**, removed the redundant `"Interface Language"` heading label, arranged the 4 general checkboxes into a responsive matrix grid, and streamlined **Settings → Environment → Connection Defaults**.
- **Standalone Custom Host Card Grouping**: Terminal Home now separates primary channel endpoints (`Direct` / `RDP` / `SSH`) from `Saved RDP Sessions` / `Saved SSH Sessions` subsections identically to Tailscale host cards, with clickable per-IP filter pills.

## [0.6.3-beta.2-win-linux] - 2026-12-25

### Added
- **In-Place SSH Quick Reconnect**: On `[Session closed.]`, sessions retain `reconnectReq` in memory (cleared immediately on tab close) and display a localized hint; users can reconnect in place (preserving scrollback and tab position) via shortcut **`R`**, the toolbar **Reconnect (R)** button, or the terminal context menu.
- **Configurable SSH Auto Keepalive (`Settings → Environment`)**: Added an enable toggle and `15s / 30s / 60s / 120s` heartbeat interval chips (default `30s`, `keepalive_max = 5`) wired to `russh` `client::Config` along with `TCP_NODELAY` (`nodelay = true`).

## [0.6.3-beta.1-win-linux] - 2026-12-25

### Fixed
- **Terminal TUI Mouse & Keyboard Interactions (`htop`, `tmux`, `vim`)**:
  - Added `term.onBinary` forwarding and raw-byte backend commands `ssh_write_bytes` / `local_shell_write_bytes` (`Vec<u8>`) so X10/VT200 and wide-terminal mouse packets are delivered intact without UTF-8 corruption.
  - Disabled Windows WebView2 native browser accelerators (`"browserAcceleratorKeys": false` in `tauri.conf.json`) and bypassed global app `keydown` guards when focus is inside `.xterm` (preventing `F1`–`F10` hijacking and stopping `Ctrl+Q` from exiting the app).
  - Changed Windows/Linux terminal paste shortcut to `Ctrl+Shift+V` (leaving plain `Ctrl+V` for `vim` Visual Block / `tmux` / `bash`), preserved `Cmd+V` on macOS, enabled `macOptionIsMeta: true`, and let TUI apps handle right-click when `mouseTrackingMode !== "none"` (`Shift + Right-Click` opens the Copy/Paste menu).
  - Fixed `.term-pane` double-padding layout (`inset: 4px 6px; padding: 0;`) and explicit `.term-pane .xterm { width: 100%; height: 100%; }` so `FitAddon` no longer clips `htop`'s bottom `F1..F10` bar or offsets mouse hit coordinates.

## [0.6.2] - 2026-12-24

### Fixed
- **Shared Public IP (NAT / Multi-Port) Host Ownership & Grouping**: Fixed a bug where connecting to or saving a standalone custom host behind a shared public IP with a different port caused the session to be swallowed into a Tailscale peer linked to the same IP:
  - Standalone custom hosts in Terminal Workbench Home are now grouped and keyed by host identity (`hostname || host`) instead of bare IP, with per-IP address/port pills.
  - `resolveHostOwnership` and `openTerminalConnectModal` now match by exact `(host, port)` and respect explicit standalone ownership (`explicitStandalone`), preventing cross-host credential/key/peer bleed.
  - The host grouping selector now includes both `Tailscale` peers and existing `Standalone Custom Hosts` so endpoints can be attached to the exact intended host.
- **Same-Username Different-Password Vault Preservation**: Fixed `vault::save_credential` overwriting an existing credential when saving a new entry with the same username and nickname but a different password (e.g. different hosts behind the same NAT IP). Exact duplicates still dedup; distinct passwords now create a separate record with an auto-disambiguated nickname (` (2)`, ` (3)`, ...), and frontend submit tracks the exact newly created ID instead of silently dropping errors.
- **Standalone Custom Host Card Collapse Bug**: Fixed custom host cards in Terminal Workbench Home staying permanently expanded when `<= 3` custom hosts existed (`expandedHosts.has(key) || sortedCustomEntries.length <= 3`). Initial expansion now runs once per host via `initializedCustomHosts`, allowing clean toggle collapse/expand on click.

## [0.6.1] - 2026-12-23

### Added
- **RustDesk Privacy Mode 3-Way Toggle (`Setup Wizard → Step 3`)**: Added `Off` / `RustDesk Overlay` (`privacy_mode_impl_exclude_from_capture`) / `Pure Black` (`privacy_mode_impl_virtual_display`) configuration on Windows, `Off` / `Native Pure Black` on macOS, and an informational note on Linux.
- **One-Click Official Virtual Display Driver Install (Windows)**: Detects whether RustDesk's bundled WHQL-signed `usbmmIdd.inf` driver is registered in DriverStore (`virtual_display_driver_installed`), displays a ready/missing badge under **Pure Black**, adds a 1-click **Install Virtual Display Driver** button (`pnputil.exe /add-driver ... /install`), and auto-installs inside the same elevated prompt when applying **Pure Black**.

### Changed
- **Frontend Chunk Splitting**: Split `@xterm/*` into its own `xterm` rollup chunk in `vite.config.ts` to eliminate Vite's >500 kB bundle warning.
- **Locale Version Sync & Parity Test**: Synced `locales/en-US.json` and `locales/zh-CN.json` `_meta.version` to `0.6.1`, updated `i18n.rs` default version fallback to `env!("CARGO_PKG_VERSION")`, added `builtin_packs_match_package_version` unit test, and updated `locales/README.md` folder button path.

### Removed
- **Obsolete `legacy/` Directory**: Removed archived .NET 4.8 WinForms / PowerShell prototype files (`legacy/`) and updated the project structure tree in `README.md`.

## [0.6.0] - 2026-12-23

First full cross-platform stable release consolidating `v0.6.0-alpha.1` through `v0.6.0-beta.12`.

### Highlights
- **Relicensed to AGPL-3.0 (`v0.6.0+`)**: Versions `0.5.5` and earlier remain under **MIT**; version `0.6.0` and later new versions are licensed under **AGPL-3.0**, matching upstream RustDesk.
- **Built-in Terminal Workbench & SFTP**: Multi-tab SSH and local shells (`PowerShell` / `CMD` / `WSL` / `bash` / `zsh`), integrated SFTP file side pane, remote text editor (`CRLF` / `LF` / `CR` + external editor watch), and quick-connect host grouping.
- **Virtual Screen (RDP), Multi-Channel Probing & Quick History Picker**: Parallel probing for `Direct` / `RDP` / `SSH` / `Files`, automatic headless display detection & warnings, Dashboard Quick History Picker modal, and one-click local OpenSSH / RDP server setup.
- **Dual-Pane File Transfer Workbench**: Local + Remote SFTP and RustDesk transfer with checkbox & `Ctrl`/`Shift` multi-select, merged host rows, live latency picker, and configurable global / per-session download directories.
- **Encrypted Credential Vault & Multi-User Access Whitelist**: Argon2id + AES-256-GCM vault with optional master password, soft-lock, and auto-lock policies; OS-level multi-user whitelist and shortcut visibility restriction (`Windows` / `Linux` / `macOS`).
- **Companion Update Chain & Unified Notification Stack**: Checks and upgrades official Tailscale & RustDesk from Setup Wizard (Windows MSI-first + Authenticode verification + clean service stop/restart; Linux `apt`/`.deb`), periodic background update checks, Atom numeric SemVer sorting with 404 skip, PCL/VS Code-style bottom-right notification stack, and 15 bilingual startup tips.

## [0.6.0-beta.12] - 2026-12-23

### Fixed
- **Windows RustDesk In-Place Upgrade Failure**: Fixed upgrades failing with the PowerShell toast `"RustDesk 安装失败!"` on MSI-managed Windows installations:
  - `download_rustdesk_win_installer` now prefers official `x86_64.msi` / `aarch64.msi` over `.exe`, and both Windows & Linux RustDesk downloaders now iterate through `build_mirror_candidates` with automatic fallback and cleanup.
  - `platform::windows::install_rustdesk` now cleanly stops the `RustDesk` Windows service and exact-named `RustDesk` processes before running the verified installer (avoiding file locks without touching `rustdesk-tailscale`), logs MSI installs to extract error lines on failure, restarts the `RustDesk` service on both success and failure so remote access is never left stopped, and uses `winget upgrade` before falling back to `winget install`.

## [0.6.0-beta.11] - 2026-12-23

### Added
- **Tailscale & RustDesk Companion Update Detection & Upgrade Chain**:
  - Detects installed versions of Tailscale (`tailscale status --json` / `tailscale version`) and RustDesk (`rustdesk --version` / PE version fallback on Windows, `dpkg-query` on Linux, `Info.plist` on macOS) and compares them numerically against official stable releases (`pkgs.tailscale.com/stable/?mode=json` and `rustdesk/rustdesk` via GitHub API + Atom/mirror fallback).
  - **Unified Notification Stack**: Emits a single combined notification (`Updates available: ...`) with session deduplication and a **Open Setup Wizard →** quick jump.
  - **Settings → Environment → Host Readiness**: Highlights `TS: Update ↑` / `RD: Update ↑` in amber when outdated (clickable to jump to Setup Wizard, with version tooltips).
  - **Settings → About → Updates**: Shows a compact **Companion Components** version strip below the app update box linking directly to Setup Wizard when updates exist (keeping install/upgrade actions centralized in Setup Wizard).
  - **Setup Wizard Step 1 & Step 2**: Shows current version badges, `Update vX` indicators, highlighted **Update Tailscale / RustDesk to vX** primary buttons, and a brief service-restart notice. On Linux, upgrading Tailscale uses `apt-get install --only-upgrade -y tailscale` when installed via apt.
- **Expanded Startup Tips (`tip.1`–`tip.15`)**: Added 10 bilingual tips covering `v0.6.0` features (Virtual Screen/RDP, Terminal Workbench & editor, File Transfer multi-select, Quick History Picker, custom aliases, vault soft lock, multi-user whitelist, SFTP download folder, periodic update checks, and local OpenSSH/RDP setup) with no back-to-back repeats.

## [0.6.0-beta.10] - 2026-12-23

### Changed
- **Relicensed to AGPL-3.0 (`v0.6.0+`)**: Switched repository license from MIT to **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** matching upstream RustDesk (`v0.5.5` and earlier releases remain MIT). Updated `LICENSE`, `Cargo.toml`, `package.json`, `README.md`, `README.zh-CN.md`, `THIRD_PARTY_NOTICES.md`, locales, and Settings → About.

### Added
- **Dashboard Quick History Picker (`RDP` / `SSH` / `Files`)**: Clicking **Virtual Screen (RDP)**, **Terminal (SSH)**, or **Files** on a peer with saved connection history (or active SSH sessions) now opens a compact quick-launch picker listing matching sessions (with `Active` / `TS` / `NET` badges, 1-click connect/open, and RustDesk File Transfer option when non-headless) plus a **+ New** button inheriting the host. Peers with no saved history still jump straight into the prefilled New Connection modal.

### Fixed
- **Atom Updater Numeric SemVer Sorting & 404 Skip**: Fixed `check_github_atom_update` where a newly tagged, still-building release returning HTTP `404` caused `has_update: false` while still reporting the newer `latest_version` (resulting in a misleading `"Up to date (vX)"` badge and hiding ready older releases). `parse_atom_releases_sorted` now sorts candidates strictly by `semver::Version` descending (so `beta.10 > beta.9 > beta.1` and `alpha.10 > alpha.9`), skips HTTP `404` candidates to fall back to the newest downloadable release, and never reports `"Up to date"` with a mismatched newer version.
- **Windows Multi-User Policy UTF-8 BOM & Duplicate User Chips**: Fixed `apply_user_access_policy` on Windows writing a UTF-8 BOM via PowerShell 5.1 `Set-Content -Encoding UTF8` (which caused `serde_json` to fail silently and revert both the UI and startup whitelist guard to disabled). Now writes BOM-less UTF-8 via `[System.IO.File]::WriteAllText`, strips any leading UTF-8 BOM in `parse_user_access_policy_str`, and deduplicates/canonicalizes Windows usernames case-insensitively so `Administrator` and `administrator` never appear twice.

## [0.6.0-beta.9] - 2026-12-23

### Added
- **Multi-User Access Whitelist & Shortcut Visibility Restriction (`Settings → Advanced`)**:
  - Added a system-wide read-only policy file (`/etc/rustdesk-tailscale/allowed-users.json` on Linux, `C:\ProgramData\RustDeskTailscale\allowed-users.json` on Windows, `/Library/Application Support/RustDeskTailscale/allowed-users.json` on macOS) verified at early startup using the real OS username (`id -un` / `whoami`).
  - Defaults to pre-selecting the current login user and enabling **Also hide desktop / application menu shortcuts from other users**.
  - On **Linux**, applies elevated group (`rustdesktailscale`) + `chmod 0750` + `setfacl` on system binaries and `0640` + `setfacl` on `/usr/share/applications/*.desktop` (plus `update-desktop-database`), and automatically re-applies restrictions after in-app `.deb` upgrades.
  - On **Windows**, applies elevated `icacls` restrictions to `Program Files` install directory and public Start Menu / Desktop shortcuts (`C:\ProgramData\Microsoft\Windows\Start Menu\Programs` & `C:\Users\Public\Desktop`).

## [0.6.0-beta.8] - 2026-12-23

### Fixed
- **Cold-Start & Ping Channel Re-Probing**: Raised TCP probe timeout from `750ms` to `1500ms` (`tcp_port_probe`) and automatically re-probed peer channels (`Direct` / `RDP` / `Terminal` / `Files`) after a successful `ping_peer` wakes a cold Tailscale tunnel (both background auto-ping and single-row **Ping / 测速**).
- **Headless Host RustDesk Transfer Warning & Uniform Green Styling**: Styled available **RustDesk** transfer and Dashboard **Files** buttons consistently green (`btn-primary`), while marking headless hosts with an amber warning outline (`btn-warn-outline`) and explanatory tooltip noting that RustDesk transfer requires a physical monitor or HDMI/DP dummy plug (recommending SFTP instead).

## [0.6.0-beta.7] - 2026-12-23

### Added
- **Unified Bottom-Right Notification Stack (PCL / VS Code style)**: Consolidated toasts, startup tips, update alerts, and download progress cards into one scrollable `#notif-stack` container with push-up insertion, smooth slide-right dismissal + drop-down compaction, hover-pause countdowns, wheel scrolling, and manual `×` close buttons.
- **Clickable Update Alert**: Update notifications now stay visible longer with a **Go to Update →** action button; clicking either the card or button jumps directly to **Settings → About**.
- **Scheduled Background Update Checks**: Added **Check periodically in background** checkbox and interval chips (**Every 1h / 6h / 12h / 24h / 7d**) under **Settings → About → Software Updates**.
- **Multi-Mirror Download Fallback & Atom 404 Guard**: `download_and_apply_update` now automatically falls back across dynamic mirrors, custom mirror, preset mirrors, and direct GitHub when a mirror fails; `check_github_atom_update` probes `HEAD` for HTTP `404` to suppress premature alerts while GitHub Actions is still building release assets.

### Changed
- **GitHub Actions Node 24 Upgrade**: Upgraded `actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7`, `actions/download-artifact@v8`, `actions/configure-pages@v6`, `actions/upload-pages-artifact@v5`, `actions/deploy-pages@v5`, and switched release publishing to native `gh release` to eliminate all Node.js 20 deprecation warnings.

## [0.6.0-beta.6] - 2026-12-23

### Added
- **Terminal SFTP → File Transfer Quick Jump**: Added an **Open in File Transfer** button right beside **Download** in the Terminal SFTP toolbar to jump straight into the dual-pane File Transfer view synced to the active SSH session and current working directory.
- **Configurable SFTP Download Directory & Per-Session Overrides**:
  - Added **Settings → Advanced → Terminal SFTP Download Directory** with a global default download path (pre-initialized to the OS Downloads folder), native folder picker (`pick_local_folder`), **Global "Don't ask again"** toggle (enforcing a non-empty path), and an expandable list of saved SSH history sessions with independent download paths and **"Don't ask again"** toggles.
  - When neither the session nor global "don't ask" toggle is enabled, downloading from the Terminal SFTP side pane prompts for the destination folder with **Browse**, **System Default**, and **Don't ask again for this session**.
- **Settings Environment Readiness & Network Health Overview**: Added two compact overview cards at the top of **Settings → Environment** summarizing Wizard Step 4 readiness (Tailscale, RustDesk, Port, Firewall, Permanent Password, Power) and Network Health (UDP, IPv6, NAT, DERP, active proxies) with quick-jump buttons to **Setup Wizard** and **Network**.

### Changed
- **Settings Layout Reorganization**: Moved **Software Updates** from **Environment** to **About**, renamed **Environment & Updates** to **Environment**, and added an **Open Config Folder** shortcut under **Settings → Advanced → Runtime & Directories**.

### Removed
- **Disabled Drag-and-Drop File Transfers**: Removed drag-and-drop handlers and banners from both the File Transfer workbench and Terminal SFTP side pane due to WebView2/WebKitGTK desktop drag limitations; file transfers continue via checkboxes, multi-selection, and **Send / Receive / Download** actions.

## [0.6.0-beta.5] - 2026-12-23

### Added
- **Dedicated `+ New Transfer` Flow**: Replaced the duplicate empty-state connect button with a lightweight **New File Transfer** modal showing active SFTP sessions and existing hosts with only their available transfer channels (`SFTP` / `RustDesk`), plus a footer shortcut to the unified **New Connection** modal for new devices or custom ports.
- **Merged Host Rows & Transfer Channel Picker**: Merged Tailscale peers and linked `NET` endpoints into single host cards in File Transfer with side-by-side available **SFTP** / **RustDesk** buttons, an **Edit** pencil button, a live endpoint latency test picker (`ping_peer` + TCP RTT), and a persistent **Set as default for this host** checkbox (`peerTransferDefaults`).
- **Multi-Selection Across All File Panes**: Added left checkboxes, **Select All** header checkboxes (with indeterminate state), `Ctrl/Cmd+click` toggle, and `Shift+click` range selection to File Transfer **Local**, File Transfer **Remote SFTP**, and Terminal Workbench **SFTP**, with batch **Send / Receive (N)**, multi-item drag-and-drop, and batch Download/Delete context menu actions.
- **Host-Grouped Network Optimization Strips**: Upgraded Network Optimization's live link diagnostics into compact per-host cards showing `TS` (IPv4/IPv6, P2P/DERP) and linked/standalone `NET` endpoint rows with real TCP connect latency pills (`probe_tcp_endpoints_detailed`), fastest-link summary badge, and per-host **Retest**.

### Fixed
- **File Transfer Dropdown Overlap & Quick Close (`×`)**: Expanded the remote session selector (`min-width: 240px; max-width: 440px; padding-right: 30px`) so the native caret never overlaps text, added a quick close **`×`** button beside the selector to detach back to the host list, and added individual **`×`** dismiss buttons on completed/cancelled/errored transfer queue rows.

## [0.6.0-beta.4] - 2026-12-23

### Added
- **Dual-Pane File Transfer Workbench (`Local ↔ Remote SFTP`)**:
  - Dedicated **File Transfer** sidebar view with live active-transfer indicator dot and seamless reuse of open Terminal SSH/SFTP sessions.
  - **Local Pane**: OS drive/shortcut pills (`Home`, `Desktop`, `Downloads`, Windows drives `A:–Z:`, `/` on Linux/macOS), editable path bar, Up/Home/Refresh/New Folder/Open in OS file manager/Hidden toggle, and context menu (`Send to Remote`, `Open in Explorer`, `New Folder`, `Rename`, `Delete`).
  - **Remote Pane**: Connected session selector, quick host cards when disconnected (TS peers + custom SSH + RustDesk transfer fallback), Windows OpenSSH path normalization, and context menu (`Receive to Local`, `New Folder`, `Rename`, `Delete`).
  - **Cross-Pane Drag-and-Drop**: Drag files or folders directly between Local and Remote panes (with same-name conflict dialogs: **Overwrite / Keep Both / Skip**).
- **Streaming Transfer Queue**: 64 KB chunked streaming engine (`local_fs.rs` + `ssh_workbench.rs`) supporting single files and recursive directories without blocking directory browsing, with live progress, transfer speed, **Pause / Resume**, **Cancel**, **Open Folder**, and **Clear Completed**.
- **Smart Dashboard & Terminal Home "Files" Routing**:
  - **Tailscale + SSH open**: opens Dual-Pane SFTP over Tailscale P2P (reusing existing open session or prompting SSH Connect).
  - **Tailscale + SSH closed + RustDesk open**: automatically falls back to `rustdesk --file-transfer <ip>:<port>`.

## [0.6.0-beta.3] - 2026-12-22

### Changed
- **Consistent Dashboard Virtual Screen (RDP) Flow**: Clicking **Virtual Screen** on the Dashboard (or **Use Virtual Screen** in the headless prompt) now always opens the **New Connection → RDP** modal prefilled with the peer's IP, port, and most recent saved RDP account/credential — matching **Terminal**'s behavior so users can choose accounts, enter credentials manually, or adjust RDP smoothness mode before launching. Saved RDP rows under **Terminal → Home** continue launching directly in one click.

## [0.6.0-beta.2] - 2026-12-22

### Added
- **RDP Visual / Smoothness Profiles (`Smooth` / `Ultra-Light` / `High Quality`)**: Generates optimized `.rdp` launch configs on Windows/macOS (without storing passwords; Windows credentials continue using `cmdkey`) and matching `xfreerdp` flags on Linux. Configurable globally in **Settings → Environment** and overridable per connection inside the RDP Connect modal.
- **Tailscale Tunnel Pre-Warming for RDP**: Automatically triggers a non-blocking `tailscale ping --c 1 --timeout 1s` when launching RDP against a Tailscale IP so idle relays wake and switch to P2P faster.

### Changed
- **Added `tailscale.exe` / `tailscale` to Proxy Bypass Rules**: Prevents `tailscale netcheck` and `tailscale ping` CLI probes from being captured by Clash/Mihomo TUN interfaces.
- **Smart UPnP Diagnostics Hint**: Suppresses false "enable router UPnP" warnings when a local proxy TUN gateway masks router UPnP discovery (showing an accurate informational note instead) or when `IPv6 + Cone NAT` is already optimal.

## [0.6.0-beta.1] - 2026-12-22

### Added
- **OS-Aware Installed External Text Editor Detection**: Automatically detects installed third-party editors on Windows (VS Code, VS Code Insiders, Cursor, Windsurf, Notepad++, Sublime Text, Zed, Notepad), Linux (VS Code, VSCodium, Cursor, Sublime Text, Zed, GNOME Text Editor, gedit, Kate, Mousepad, Geany, Xed), and macOS (VS Code, Cursor, Sublime Text, Zed, BBEdit, TextEdit) via `detect_external_editors`. Settings now displays only installed editors alongside System Default and Custom.
- **Live `tailscale netcheck` NAT & Channel Health Card**: Added an asynchronous diagnostic panel in **Network** showing UDP, IPv4, IPv6, NAT type (Cone vs Symmetric), UPnP/PMP/PCP status, nearest DERP region/latency, and actionable P2P optimization tips.
- **Complete 3-Way `+ New` Connection Modal (`Direct | RDP | SSH`)**: Added the **`Direct`** tab calling RustDesk direct IP connect alongside **`RDP`** and **`SSH`**, with a unified **"New Connection"** title, host picker, and Save-to-Home support.
- **Enhanced Network Bypass Rules**: Updated proxy/TUN bypass snippets to exclude RFC1918 LAN ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), include OS-appropriate app/RDP/SSH processes (`RustDeskTailscale.exe`, `mstsc.exe`, `ssh.exe` / `tailscaled`, `rustdesk`, `xfreerdp`, `ssh`), and optionally append saved custom `NET` host IPs as `DIRECT`.

### Fixed
- **Updater SemVer Ranking for Double-Digit Prereleases**: Fixed both `parse_github_api_releases` and `parse_atom_releases` to scan all releases (`per_page=30`) and select the highest `semver::Version` instead of the first listed entry (fixes Linux/Ubuntu missing `v0.6.0-alpha.10` when GitHub ordered `alpha.9` above it).

## [0.6.0-alpha.10] - 2026-12-22

### Added
- **Editable Host Remarks (Aliases) Everywhere**: Added inline edit buttons on every host on both **Dashboard** and **Terminal Home** (Tailscale peers and standalone custom hosts) to set/reset a custom display remark (`peerAliases`) while keeping the original hostname softly visible.
- **Custom `NET` Endpoint TCP Probing**: Added concurrent backend `probe_tcp_endpoints` probing so custom/public `NET` SSH/RDP/Direct endpoints report accurate reachability across Terminal Home.
- **Terminal Home Availability Filter**: Added **All / Available / Unavailable** filter pills to hide unreachable channels and offline hosts cleanly.
- **Unified `+ New` Connect Modal (SSH / RDP Switch + Known Host Picker)**: Merged SSH and RDP creation into one modal with an **SSH | RDP** switcher, a **Select existing host** dropdown that auto-fills host/port/OS, and automatic IP-based merging into matching host cards.
- **In-App Local Shell Quick-SSH Submenu**: Saved SSH shortcuts under **Local Shell** now open a local shell picker submenu (`PowerShell 7`, `Windows PowerShell`, `CMD`, `WSL`, `bash`, `zsh`, `sh`) and launch directly inside a **built-in Local Shell tab** (`portable-pty`), automatically executing `ssh [-p port] [-i key] user@host`.
- **Startup Shell in Edit Session Modal**: Added the OS-aware **Startup Shell** selector when editing saved SSH sessions.

### Changed
- **Uniform Green Action Buttons & Disabled Unreachable Channels**: All healthy/reachable action buttons on **Dashboard** (**Direct**, **Virtual Screen**, **Terminal**) and **Terminal Home** (**Connect**) now share the same solid green primary style, while unreachable channels render disabled/greyed out.
- **Clean Separation of `+ Add Host` vs `+ New`**: `+ Add Host` now registers pure network endpoints only (protocol, port, host/IP, optional link to Tailscale peer, and standalone host name — no account/password/key fields).
- **Deduplicated Terminal Home Header**: Removed redundant **Local Shell** and **`+ New`** buttons from inside Terminal Home, keeping them exclusively in the top tab bar alongside **`+ Add Host`** in Home.

### Fixed
- **Auto-Collapse Sidebar on Next Action**: When **Collapse sidebar by default** is enabled, temporarily expanding the sidebar now automatically re-collapses it on the next non-drag click, navigation, language switch, window blur, or resize/minimize/maximize without disrupting active inputs or modals.

## [0.6.0-alpha.9] - 2026-12-22

### Changed
- **Unified Terminal Home Quick-Entry Slots, Address Pills & Secondary Filtering**:
  - Account-less custom `NET` endpoints (e.g. public/FRP RDP, SSH, and RustDesk Direct) now appear cleanly right below their matching `TS` slot (`DIRECT`, `RDP`, `SSH`) with uniform **Connect** buttons.
  - Renamed `"Quick SSH"` to **"Terminal"**.
  - Styled all row addresses and host header endpoints as rounded pills without parentheses (e.g., `TS 100.64.0.10 RD:21118 / SSH:22 / RDP:3389`, `NET 10.0.0.1 SSH:6288 / RDP:7033`), showing only available/configured protocols. Clicking a host header pill toggles a single-select secondary filter for that host; clicking again clears it.
  - Hosts with linked `NET` endpoints now show both `TS` and `NET` badges and appear under the top **Custom** filter (showing their `NET` channels only).
- **OS-Aware Startup Shell Selector**: Automatically matches the **Startup Shell** dropdown in SSH Connect to the target OS — Windows (`PowerShell`, `PowerShell 7`, `CMD`), Linux/macOS (`Bash`, `Zsh`, `Fish`, `Sh`), or grouped options for unknown custom hosts. Added POSIX shell execution support (`bash -l`, `zsh -l`, `fish -l`, `sh`) in `ssh_workbench.rs`.

### Added
- **`Direct (RustDesk)` Protocol in Add/Edit Custom Host**: Users can now save self-hosted public RustDesk node endpoints alongside SSH and RDP and launch them directly from Terminal Home.

### Fixed
- **Sidebar "Collapse by Default" Setting**: Separated runtime `state.sidebarCollapsed` from persistent `config.sidebarCollapsed` so temporarily expanding/collapsing the sidebar no longer overwrites the user's default startup setting.

## [0.6.0-alpha.8] - 2026-12-22

### Added
- **Open Saved SSH in Native System Terminal**: The **Local Shell** dropdown now lists saved SSH sessions below local shells, launching the OS native terminal (Windows PowerShell, macOS `Terminal.app`, or Linux terminal emulator) with the corresponding `ssh [-p port] [-i key] user@host` command.
- **Selectable Startup Shell for Windows OpenSSH**: Added **Startup Shell** (`Server Default` / `PowerShell` / `PowerShell 7` / `CMD`) to the SSH Connect modal and saved sessions, executing the selected shell directly after PTY allocation.
- **Multi-Network Host Card Header & Protocol Grouping in Terminal Home**: Tailscale host headers now display linked `NET` endpoints inline (e.g., `NET 10.0.0.1 (SSH:6288 / RDP:7033)`), and expanded saved sessions are neatly grouped into **RDP** and **SSH** sections sorted by `TS` → `NET` → port → user.

### Changed
- **Streamlined 3-Block SSH Connect Modal**: Reorganized overlapping credential/key/config dropdowns into 3 clean segmented tabs (**Auto** | **Key** | **Password**), merging bound device keys, `~/.ssh/config` presets, and local `~/.ssh` files into one grouped selector under **Key** and separating password accounts cleanly under **Password**.
- **Modals Stay on Dashboard**: Mounted SSH/RDP/SFTP modals into a root portal (`#term-modal-root`) so clicking **Terminal** or **Virtual Screen** from the Dashboard opens the dialog in place; canceling or failing never kicks you out of the Dashboard. Only a successful SSH connect switches into the Terminal tab.

### Fixed
- **Windows OpenSSH SFTP Path Normalization & Follow-CWD**: Converted Windows SFTP drive paths (`/C:/Users/.../`) into native `C:\Users\...` for the address bar, clipboard copy, and middle-click terminal injection (with Windows `"..."` quoting). Added Windows `cmd` / `PowerShell` prompt parsing to **Follow terminal folder** (`macOS` uses POSIX paths and is unaffected).
- **Tailscale Peer SSH Port Self-Healing**: Prevented public/FRP (`NET`) sessions from overwriting a Tailscale peer's saved SSH port/user (`peerSshPorts` / `peerSshUsers`), and automatically falls back to re-probing port `22` when a polluted non-22 port fails, healing amber Terminal badges back to blue.

## [0.6.0-alpha.7] - 2026-12-22

### Added
- **RDP Connect Modal & Saved History**: Added an **RDP Connect Modal** (host, port, optional remark/nickname, shared Vault password account selector, username/password, save to Home, save to Vault) with hard-lock inline unlock when launching saved RDP sessions. Password accounts are seamlessly shared between SSH and RDP (SSH private keys remain SSH-only).
- **Port-Aware Auto-Naming & Optional Remark**: Non-default ports automatically generate `user@host:port` labels (default ports keep `user@host`), preventing collisions when multiple internal hosts share one public IP via port forwarding. Both SSH and RDP connect modals accept an optional custom remark/nickname used for session history and saved Vault credentials.
- **One-Click Private Key Clear Button**: Added a `×` button beside the SSH private key path input to clear selection immediately.

### Fixed
- **Per-User SSH Private Key Isolation**: `~/.ssh/config` private keys and saved device keys are now prefilled only when the matched `User` agrees with the active username (or is unpinned). Switching to a different user or selecting a saved password credential automatically clears stale key paths and hides manual key inputs so keys are never accidentally reused across accounts or bound to the wrong credential.
- **Credential Upsert Deduplication**: Auto-saving a credential with an existing `(nickname, username)` now updates its password in place rather than duplicating rows.

## [0.6.0-alpha.6] - 2026-12-22

### Fixed
- **Windows RDP Enable Restart & Real Listener Verification**: `install_rdp_server` now invokes `Win32_TerminalServiceSetting.SetAllowTSConnections(1,0)` best-effort, restarts `TermService -Force` so TCP port 3389 actually binds when the service was already running, and polls up to 3s for real listener confirmation. `get_rdp_server_status` now checks `Get-NetTCPConnection -State Listen` so it never reports a non-listening RDP port as running.
- **SFTP "Follow terminal folder" Now Works Out-of-the-Box**: Upgraded directory tracking from OSC 7-only to 3-tier parsing (**OSC 7** → **OSC 0/2 window title** → **POSIX shell prompt fallback**) with `~` expansion against the session home directory, a 1 KB rolling tail buffer, 250 ms debounce, and silent SFTP refresh so Ubuntu/Debian hosts work without modifying `.bashrc`.
- **Vault Locked vs Empty Dropdown State & Consistent Username Sync**: Disabled credential/key dropdowns in the SSH Connect modal now display **Locked** instead of misleadingly saying empty when the vault is locked. Selecting a saved credential or device key now consistently updates the username field across both Connect and Add/Edit Session modals.

### Added
- **Multi-User `~/.ssh/config` Preset & Quick User Switch Dropdown**: `parse_ssh_config_text` now returns all matching host blocks (`candidates`) and deduplicated `knownUsers` (matching MagicDNS `HostName` as well). The SSH Connect modal displays a **SSH Config / Quick User** selector + `<datalist>` autocomplete whenever multiple users or host entries exist, and automatically syncs the username when switching to a local key bound to an unambiguous config entry.
- **Quick-Jump Buttons to `Settings → Credentials & Keys`**: Added **Open Credentials & Keys** buttons directly on Terminal Home locked/soft-locked banners, inside the SSH Connect modal's locked-save hint, and inside the Add/Edit Session modal when credentials are locked.

## [0.6.0-alpha.5] - 2026-12-22

### Added
- **Built-in Lightweight Remote Text Editor + Line-Ending Switcher (`CRLF` / `LF` / `CR`)**: Retains read-only **Preview** and adds **Edit** on SFTP text files (context menu and preview footer), featuring dirty indicator, `Ctrl+S`/`Cmd+S` save shortcut, `Tab` indentation, explicit 3-way line-ending toggle (Windows `CRLF`, Linux `LF`, macOS legacy `CR` with auto-detection on load), and a shortcut to open in an external editor. Raised remote text read limit from 512 KB to 2 MB.
- **Optional External Editor + Temp-File Modification Watch**: Added **External Text Editor** setting in **Settings → Environment** (**System Default**, **VS Code**, **Notepad++**, **Custom** path). Downloads the remote file to a session-scoped temp file (`rdts_edit/<session_id>/`), launches the chosen editor, watches modifications via `(mtime, size)` + SHA-256, and displays a MobaXterm-style confirmation modal (**Yes**, **Yes to all**, **Autosave (do not ask again)**, **No**, **Cancel** — cancelling stops watching and leaves the remote file untouched). Temp files and watchers clean up automatically on disconnect.
- **SFTP New File**: Added a **New File** SVG icon button to the SFTP toolbar plus blank-area and folder right-click context menu entries. Checks for existing files before creating and opens the newly created file straight into the built-in editor.
- **Unified Local Shell / WSL Tabs (`portable-pty`)**: Added a **Local Shell** launcher in the Terminal topbar and Home header that auto-detects Windows PowerShell, PowerShell 7 (`pwsh`), Command Prompt, and WSL distributions (UTF-16LE decoded) on Windows, or `$SHELL` / `bash` / `zsh` / `sh` on Linux/macOS. Local tabs share the same `xterm.js` tab bar, smart copy/paste, and right-click menu while hiding SFTP, Tunnels, and Linux monitor panels.
- **Cross-Platform Auto SSH Display Probe**: Added **Auto SSH probe target display state (Linux / Windows / macOS)** checkbox in **Settings → Environment** (default on). Silently probes SSH-reachable peers using saved credentials or local keys (Linux `/sys/class/drm`, macOS `system_profiler`, Windows WMI/PowerShell `-EncodedCommand`); skips non-SSH or auth-failed peers cleanly without disrupting normal behavior.
- **Two-Tier Vault & Launch-Only Soft-Lock**: Separated non-secret session history (`sessions.json`) from encrypted secrets (`vault.enc`) so Home history always stays visible and editable even while locked (and new connections never lose history; new passwords/keys are explicitly not saved until unlocked). Added **Allow Terminal Home to launch saved sessions while locked** toggle under Master Password policy (`softLocked` keeps launch-only resolver active in Rust while blocking secret management/writes; **Full Lock** clears RAM completely). Hard-locked saved sessions prompt an inline **Unlock & Connect** dialog when clicked.

## [0.6.0-alpha.4] - 2026-12-22

### Added
- **Encrypted Credential Vault (`vault.enc`)**: Pure-Rust Argon2id + AES-256-GCM vault storing reusable account profiles (`nickname + username + password`), device-bound SSH private keys (`host + username + keyPath + optional passphrase`), and saved sessions. Eye toggle is strictly available **only during initial entry/reset**; saved plaintext is never returned to the frontend. Supports optional **Master Password** secondary protection with amber warning banner when off and green shield status when on (Unlock / Lock Now / Change / Disable).
- **Partitioned Settings (AGY-style)**: Left navigation + right content panels covering **General**, **Appearance** (theme, default sidebar collapse, terminal font size), **Environment** (default port, connection mode, custom RustDesk path, OpenSSH setup, updates & mirrors), **Credentials & Keys**, **Advanced**, and **About**.
- **Terminal `Home` Grouped Session Tree**: Fixed **Home** tab on the left of the Terminal tab bar with live search, **Tailscale Devices** (auto-synced with Dashboard) and **Custom Hosts** (user-added LAN/public hosts), expanding into Direct / RDP / SSH entries. Bidirectional sync with Dashboard Virtual Screen & Terminal buttons.
- **SSH Local Port Forwarding (Tunnels)**: Added **Tunnels** panel inside active SSH sessions to bind `127.0.0.1:<local>` → `<remoteHost>:<remotePort>`, automatically stopped on disconnect.
- **Optional One-Click OpenSSH & RDP Server Setup**: Added side-by-side status cards and Tailscale-only firewall setup in **Settings → Environment** for **OpenSSH Server (22)** and **Remote Desktop / RDP (3389)** (Windows `TermService` + Home-edition detection / Linux `xrdp` + `ufw`).
- **Vault Auto-Lock Policy & Local `~/.ssh` Key Picker**: Added exclusive **timeout** (1 min – 30 days with quick presets) or **trigger** (hide/tray, blur, close — at least one required) auto-lock policies under Master Password settings, plus automatic scanning of existing `~/.ssh/*` private keys when binding a device key.
- **Unified Terminal `Home` Tree with Filters, Channel Badges & Session Editing**: Replaced separate groups with unified host cards, source/protocol filter pills (`All / Tailscale / Custom`, `All / SSH / RDP / Direct`), sort selector (`Online / Recent / Name`), `TS`/`NET` channel tags, optional `linkedHost` grouping under Tailscale peers, `[Edit]` session modal, live vault refresh + auto-save on SSH connect.

### Fixed
- **Prerelease Update False Positive**: Normalized platform build suffixes (`-win-linux`, `-linux`, `-win`, `-mac`) during SemVer comparison so `v0.6.0-alpha.4-win-linux` correctly matches installed `0.6.0-alpha.4` as up to date.
- **Headless `No Displays` Direct Button Misleading State**: SSH sessions automatically inspect Linux `/sys/class/drm/*/status` and persist `headlessPeers` (also toggleable manually from Home tree). Clicking **Direct** on a headless peer now shows a confirmation modal warning about `No Displays` and offering **Use Virtual Screen (RDP)** instead of blindly launching RustDesk.
- **Scrubbed Personal Test Data**: Removed hardcoded personal usernames/hostnames/IPs from test fixtures and UI placeholders and rewrote the affected `v0.6.0-alpha.*` commits.

## [0.6.0-alpha.3] - 2026-12-22

### Added
- **Custom Localized Terminal & SFTP Blank-Area Context Menus**: Replaced native WebView2 right-click menus with app-localized menus for Terminal (**Copy**, **Paste**, **Select All**, **Clear Terminal**) and SFTP blank space (**Refresh**, **New Folder**, **Upload File**, **Copy current folder path**, **Copy folder path to terminal**).
- **Smart Cross-Platform Terminal Copy & Paste**: Supports `Ctrl+Shift+C`/`Ctrl+Shift+V`, `Ctrl+V`, `Cmd+C`/`Cmd+V` (macOS), and smart `Ctrl+C` (copies when text is selected, sends `SIGINT` otherwise).
- **Blank-Area Middle-Click**: Middle-clicking empty space in the SFTP browser sends the current directory path safely into the active terminal.

### Changed
- **Crisp SVG Icons in SFTP Workbench**: Replaced Unicode/emoji glyphs in the SFTP toolbar, file list rows, hover actions, and context menus with Lucide-style stroke SVG icons matching the sidebar.
- **3-State Solid Terminal Button**: Removed dashed borders—blue solid when SSH port is open, amber solid when a custom SSH config is saved but unreachable, and standard solid disabled grey-white when no SSH service is detected.

## [0.6.0-alpha.2] - 2026-12-21

### Added
- **Full SFTP Right-Click Context Menu**: Open (folder enter or UTF-8 text preview up to 512 KB), Download (files and recursive folders), Delete, Rename, Copy file path, Copy path to terminal, Properties modal (size, owner UID/GID, mtime, octal + symbolic mode, symlink target), and Permissions (`chmod`) 3x3 checkbox + octal editor.
- **Middle-Click Path Injection & Toolbar Download**: Middle-clicking any SFTP entry inserts the safely POSIX-quoted remote path into the active terminal; added a dedicated Download button to the SFTP toolbar for the selected entry.
- **Upload Same-Name Conflict Modal**: Checks `sftp_exists` before uploading via button or drag-and-drop, letting users choose **Overwrite**, **Keep Both**, or **Skip**.

### Fixed
- **SSH Login MOTD / Announcement Banner Lost on Connect**: Buffered early `"ssh-output"` events per `sessionId` until `xterm.js` finishes mounting so PAM `/etc/motd` banners appear completely.
- **SSH Private Key Prefill Isolation**: Only prefills `keyPath` when `~/.ssh/config` explicitly matches that host (`matchedKey`); global keys remain selectable in the dropdown and tried automatically under Auto auth.
- **Consistent Dashboard Terminal Button State**: Styled closed-SSH peers with a subtle dashed muted button and tooltip explaining that clicking lets you specify a custom SSH port.

## [0.6.0-alpha.1] - 2026-12-21

### Added
- **Multi-Channel Peer Probe & Split Actions**: Concurrently probes TCP ports for RustDesk (`21118`/custom), RDP (`3389`/custom), and SSH (`22`/custom) on online peers, splitting the peer action column into **Direct**, **Virtual Screen (RDP)**, **Terminal (SSH)**, and **Ping**.
- **Native RDP Virtual Screen Launcher**: Launches `mstsc.exe` on Windows, `xfreerdp3`/`xfreerdp`/`wlfreerdp`/`remmina` on Linux, and `rdp://` on macOS over Tailscale without touching headless server GPU drivers.
- **Built-in SSH + SFTP + Resource Monitor Workbench**: Added a persistent multi-tab **Terminal** page powered by `@xterm/xterm` + `russh` + `russh-sftp`, featuring `~/.ssh/config` & key discovery, password/key auth, collapsible SFTP browser (drag-and-drop upload, download, mkdir, delete, dotfiles toggle, OSC 7 follow-terminal-folder), and a live bottom Linux resource bar (CPU, RAM, net RX/TX, uptime, users, disk usage with ≥90% critical highlighting).
- **Selective-Platform Prerelease CI, AtomGit Source & Weekly Mirror Check**: Already landed on `main` (supports `-linux`/`-win`/`-mac`/`-win-linux` alpha/beta tags, AtomGit update/download source with prerelease fallback notice, and weekly `docs/mirrors.json` probing).

## [0.5.5] - 2026-12-19

### Fixed
- **Linux UFW Active Detection under `LANGUAGE=zh_CN`**: Passed `LANGUAGE=C LC_ALL=C LANG=C` when invoking `ufw status` / `ufw show added` (and matched localized Chinese `状态：激活` as a fallback) so systems with `LANGUAGE` set no longer report an active firewall as inactive (`未配置`).

### Changed
- **Verification Method UX**: Clarified **Keep current** (`Keep current (no change)`), defaulted the dropdown to **Permanent + Temporary (Recommended)** with an amber border and hint when no permanent password is set yet, and restored normal styling once a permanent password is configured.

## [0.5.4] - 2026-12-19

### Fixed
- **Permanent Password Rule Alignment**: Matched RustDesk's actual password dialog rules—8–128 characters with uppercase, lowercase, and digit (no whitespace; special characters are optional rather than required).

## [0.5.3] - 2026-12-19

### Added
- **Permanent Password Complexity Rules & Validation**: Added live password rule hints and client/backend complexity validation (`validate_permanent_password`) requiring at least 8 characters with uppercase, lowercase, digit, symbol, and no whitespace before requesting elevation.
- **Linux Host Verification Snapshot**: Writes a zero-secret JSON snapshot (`linux-host-state.json`, booleans and ports only) after elevated Linux deployment so unprivileged UI refreshes accurately reflect root-owned RustDesk configuration and `ufw` status.

### Fixed
- **Linux RustDesk Config Paths & Listening Port**: Fixed Linux config paths from `~/.config/rustdesk/config/` to `~/.config/rustdesk/` and patched both `/root/.config/rustdesk/RustDesk2.toml` (used by `rustdesk.service`) and user config atomically inside one `pkexec` call so direct port listening and permanent password status stay accurate.
- **Dashboard vs Wizard Firewall Status Consistency**: Replaced the misleading green `Tailscale-Only` fallback when firewall status is unverified with consistent muted badges (`Needs Admin Check` on Linux, `OS Managed` on macOS) across Dashboard, Setup Wizard Step 3, and Step 4.
- **Elevation Cancellation Rollback & Error Toast**: Stopped discarding `pkexec` / `osascript` errors on Linux and macOS, avoided writing user TOML before elevation succeeds, enforced `LC_ALL=C` when parsing `ufw`, verified `rustdesk --password` persistence strictly on Windows and Linux (no silent `|| true`), and surfaced a localized bottom-right error toast whenever admin authorization is cancelled.

## [0.5.2] - 2026-12-19

### Added
- **Universal Linux System Tray Detection**: Queries D-Bus (`org.kde.StatusNotifierWatcher` via `gdbus` with `dbus-send` fallback) across GNOME, KDE Plasma, XFCE (Xubuntu), Cinnamon, MATE, and xrdp sessions; exposed as `traySupported` in `RuntimeInfo`.
- **Explicit Quit Button & `Ctrl+Q` Shortcut**: Added a **Quit App** button in the Settings page header and global `Ctrl+Q` / `Cmd+Q` exit shortcut, plus a warning note under **Close window to system tray** when no tray host is detected.

### Fixed
- **Linux In-Place `.deb` & `.AppImage` Self-Update**: Downloaded `.deb` packages now install automatically in-place via app-branded `pkexec` (`dpkg -i || apt-get install -f -y`) and relaunch after cleanly exiting the previous instance; `.AppImage` builds detect `APPIMAGE` and atomically self-replace + relaunch after exit.
- **No More Invisible Trapped Windows on GNOME / xrdp**: When no system tray is available in the desktop session, closing the main window now exits cleanly instead of hiding to a nonexistent tray.

## [0.5.1] - 2026-12-19

### Fixed
- **Tailscale Login Browser Launch & `AuthURL` Support**: Exposed `AuthURL` from `tailscale status --json`; **Sign In** now opens the pending login URL directly in the default browser via `tauri-plugin-opener`, polls up to 10s after spawning `tailscale up` / `pkexec <bin> up` when needed, opens the Admin Console if already signed in, and displays a clickable/copyable **Device Login Link** inside the onboarding modal.
- **Onboarding Modal Premature Auto-Close**: Fixed the guide modal closing after 3 seconds on Windows when Tailscale was already signed in; it now auto-closes only on a genuine signed-out to signed-in transition.

### Changed
- **English UI Hints in Chinese Onboarding Copy**: Added Tailscale's original English button labels (`Sign in`, `Connect`, `Machines`, `Connected`, `Add device`) in parentheses across Chinese onboarding guides and clarified that Ubuntu/Linux Tailscale runs as a background CLI daemon without a desktop menu icon.

## [0.5.0] - 2026-12-19

### Added
- **RustDesk Security & Access Password Controls**: Added permanent password presence detection (reads only whether `RustDesk.toml` `password` is non-empty—never reads, stores, or logs plaintext), in-app permanent password setup via official `rustdesk --password`, `verification-method` selector (`use-both-passwords` / `use-permanent-password`), and `allow-remote-config-modification` toggle in Setup Wizard Step 3, plus a Permanent Password row in Step 4 Verification.

### Changed
- **Zero-Window App-Branded Elevation**:
  - **Windows**: Replaced `powershell.exe -Verb RunAs` with direct Win32 `ShellExecuteExW("runas", current_exe, "--run-elevated-ps ...", SW_HIDE)` so UAC prompts display `RustDeskTailscale.exe` with zero flashing console windows.
  - **Ubuntu / Linux**: Routes `.deb` privileged operations through `pkexec <current_exe> --run-elevated-sh` (with automatic safe fallback to `pkexec /bin/sh` when running from an `.AppImage` FUSE mount).
  - **macOS**: Uses `osascript` `with administrator privileges with prompt "RustDeskTailscale needs administrator privileges to apply system settings."`.

## [0.4.1] - 2026-12-19

### Fixed
- **Linux `.AppImage` Release Packaging Overwrite**: Scoped `find` in `.github/workflows/release.yml` to `-maxdepth 1 -name "RustDeskTailscale*.AppImage"` (plus `.deb` and `.dmg` guards and non-empty `test -s` assertions) so the bundled `linuxdeploy-plugin-appimage` tool can no longer overwrite the actual application AppImage.
- **Linux Build Warning**: Added `#[allow(unused_variables)]` on `tailscale::configure_hidden_command` for non-Windows builds.

## [0.4.0] - 2026-12-19

### Added
- **Offline Bilingual Tailscale Onboarding Modal**: Added an in-app 4-step Tailscale registration and login guide modal (localized in `en-US` and `zh-CN`) that automatically opens when clicking **Sign In**, auto-closes upon successful authorization, and links to the online docs and official Tailscale Quickstart / RustDesk guides.
- **GitHub Pages Bilingual Portal**: Added a zero-dependency static documentation and download portal under `docs/` (with mirror selector, release auto-detection, Windows/Linux/macOS/Android guides, and language toggle) plus `.github/workflows/pages.yml` for automated deployment.
- **Windows Optional Companion Uninstaller**: Added Tauri v2 NSIS hooks (`src-tauri/windows/hooks.nsh` and `uninstall-companions.ps1`) presenting unchecked-by-default options to also uninstall RustDesk or Tailscale during manual uninstall, while skipping the prompt completely on silent or `/UPDATE` in-place upgrades.
- **Linux Privilege Guidance Banner**: Added a clear banner in the Setup Wizard on Linux explaining system-wide `sudo`/`pkexec` installation (boot auto-connect, `tailscale0`, `ufw`) vs unprivileged `.AppImage` client usage.

### Fixed
- **Ubuntu / WebKitGTK `<select>` Text Clipping**: Styled `<select>` elements with `appearance: none`, `min-height: 34px`, `height: auto`, `line-height: 1.4`, and a custom SVG chevron so dropdown labels render cleanly across WebKitGTK, WebView2, and WKWebView.

### Changed
- **Explicit `/UPDATE` Flag for NSIS Self-Updates**: Passed `/UPDATE` when launching downloaded Windows NSIS installers from the built-in updater so companion uninstall prompts are always bypassed during upgrades.

## [0.3.1] - 2026-12-19

### Added
- **Window-Open & Focus Auto-Refresh**: Automatically refreshes device status (and pings online peers when `autoPingOnOpen` is enabled) whenever the main window is shown from the tray (`window-shown` event) or regains focus after 20+ seconds idle.
- **Boot Recovery Polling & Tray Retry Loop**: Added background recovery polling in both the UI (4s intervals, up to 12 attempts) and `--tray` autostart startup (4s intervals, up to 15 attempts) so Tailscale peers appear automatically once `tailscaled` finishes starting after reboot.

### Changed
- **Refresh Button Now Pings Online Peers**: Clicking Refresh on the Dashboard or Network Optimization page now probes all online peers in parallel with live per-peer spinners and incremental latency updates.
- **Instant Network Optimization Tab Switching**: Made switching to Network Optimization render immediately and scan proxy clients asynchronously with a `"Scanning..."` badge instead of blocking navigation for 2+ seconds.

### Fixed
- **Cold DERP(hkg) Ping Stuck on Idle Peers**: Added a lightweight `tailscale ping --tsmp --c 1 --timeout 2s` WireGuard wakeup probe before the Disco ping so idle peers upgrade straight to direct P2P endpoints without needing a manual RustDesk screen connection first. Filtered `via TSMP` and `via ICMP` lines out of `parse_ping_output`.
- **Slow Proxy Detection (PowerShell Cold Start)**: Replaced the `powershell.exe` Uninstall registry scan with parallel `reg.exe query` calls alongside `tasklist` via `std::thread::scope`, and added a fast config-only `get_configured_direct_port` helper to avoid unnecessary `sc`/`netstat` invocations.
- **Tailscale Boot Detection Resilience**: Added `%ProgramW6432%` and `sc qc Tailscale` binary discovery fallbacks on Windows, a 250ms transient retry in `tailscale::get_status`, and distinct `Starting...` / `Stopped` status badges.

## [0.3.0] - 2026-12-17

### Added
- **Collapsible Sidebar & Compact Nav Badges**: Added expandable (`212px`) / icon-only (`64px`) sidebar with persisted state, `TS`/`RD` ring status chips (green when healthy, red when offline/stopped), and localized compact language switcher code (`_meta.shortCode`: `简` / `En`, truncated to 2 display units).
- **Tray Localization & Real-Time Autostart Sync**: Localized all system tray menu items (`tray.*` keys in `en-US.json` and `zh-CN.json`) and synchronized the `"Start at Login"` state bidirectionally in real time between the tray menu and Settings via the `autostart-changed` event.
- **Stacked IPv4/IPv6 Click-to-Copy & Auto-Ping on Launch**: Displayed both IPv4 and IPv6 addresses stacked in the Dashboard `Tailscale IP` cell with direct click-to-copy (replacing the standalone Copy IP button), and added an automatic startup latency probe for online peers (`autoPingOnOpen`, default `true`).
- **Bottom-Right Soft Startup Tips**: Replaced static inline hints with rotating soft tips (`tip.1`..`tip.5`) featuring a 6-second auto-dismiss timer that pauses and resets on hover, toggleable via `showStartupTips` in Settings.
- **Smart Auto-Best Mirror & Ubuntu/Linux One-Click Deployment**: Added an `"auto"` mirror preset (default) that races direct GitHub and configured mirrors in parallel (`HEAD`, 3s timeout) for faster RustDesk/updater downloads, plus real Ubuntu/Linux Tailscale (`pkexec curl | sh`), RustDesk `.deb` (`pkexec apt-get install`), and `ufw`/`systemctl` deployment in `platform/linux.rs`.
- **Locale README Auto-Initialization**: Opening the external `locales/` directory now automatically generates a concise bilingual `README.md` explaining zero-recompile JSON language packs and `_meta.shortCode`.

### Changed
- **Instant Auto-Save Settings & Compact Locale Actions**: Removed the manual Save Settings button so all configuration changes save immediately; placed compact Folder and Reload icon buttons beside the Display Language selector.
- **Network Optimization Redesign**: Renamed **P2P & Proxy** to **Network Optimization** (`网络优化`), moved live `tailscale ping` probing above Proxy / TUN Detection, and replaced multi-client forms with interactive right-aligned client bubbles (sorted `running` > `installed`) showing rules and concise 3-step guides only for the selected client.
- **Native Desktop Feel & Narrow-Window Responsiveness**: Disabled browser text selection, image/link dragging, default browser context menu, and reload/find shortcuts; trimmed redundant subtitles across all views and improved narrow-window layout responsiveness.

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

[Unreleased]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.5.2...HEAD
[0.5.2]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/yuzhoujun/RustDeskTailscale/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.1.0
