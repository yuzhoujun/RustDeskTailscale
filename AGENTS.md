# AGENTS.md — RustDeskTailscale Project Rules

This file is automatically loaded by coding agents across sessions and context compactions. Keep it concise, accurate, and **100% free of personal data**.

## 1. Architecture Map
- **Frontend (Vite + TypeScript, Tauri v2)**
  - `src/main.ts` — App shell, Dashboard, Setup Wizard, Network Diagnostics, Settings, Notification stack, Vault modals.
  - `src/terminal.ts` — Terminal Workbench Home, SSH/Local shell tabs (`@xterm/xterm` + `@xterm/addon-fit`), SFTP side pane, remote text editor, tab context menu.
  - `src/transfer.ts` — Dual-pane File Transfer workbench (local FS + remote SFTP + RustDesk transfer picker).
  - `src/styles.css` — Light/dark theme styles and responsive layouts.
  - `src/types.ts` — Shared TypeScript interfaces mirroring Rust IPC DTOs.
  - `src/i18n.ts` — Locale loader & `t()` helper.
- **Backend (Rust / Tauri v2)**
  - `src-tauri/src/lib.rs` — App builder, tray menu, startup user-access guard, IPC handler registration.
  - `src-tauri/src/commands.rs` — `#[tauri::command]` surface.
  - `src-tauri/src/models.rs` — `AppConfig`, `SavedSession`, Vault/Network/Diagnostics DTOs.
  - `src-tauri/src/config.rs` — Config load/save.
  - `src-tauri/src/platform/{windows,linux,macos}.rs` — OS integration, RustDesk detection/deploy, firewall rules, elevation, multi-user whitelist.
  - `src-tauri/src/rustdesk_toml.rs` — `RustDesk2.toml` / `RustDesk.toml` patching, password validation, privacy mode.
  - `src-tauri/src/tailscale.rs` — Tailscale CLI status/ping/netcheck helpers.
  - `src-tauri/src/network.rs` — Local virtual-TUN / routing-client conflict detection, direct-routing snippets, TCP probes, SSH banner OS sniff.
  - `src-tauri/src/ssh_workbench.rs` — `russh` SSH PTY, SFTP, monitor, tunnels, external editor watch.
  - `src-tauri/src/local_shell.rs` — `portable-pty` local shells (PowerShell/CMD/WSL/bash/zsh).
  - `src-tauri/src/local_fs.rs` — Local file ops & native folder/file dialogs.
  - `src-tauri/src/vault.rs` — Argon2id + AES-256-GCM credential vault, soft lock, `.rtvault` backup export/import.
  - `src-tauri/src/updater.rs` — GitHub API/Atom/mirror SemVer updater & companion version checks.
  - `src-tauri/src/i18n.rs` — Built-in & external locale pack loader with parity tests.
- **Locales & Portal & CI**
  - `locales/en-US.json`, `locales/zh-CN.json`, `locales/README.md`
  - `docs/` — Public GitHub Pages portal (points to latest **stable** release only).
  - `.github/workflows/{ci,release,pages,sync-gitcode,mirror-check}.yml`

## 2. License Boundary
- **Versions `<= v0.5.5`**: `MIT`.
- **Versions `>= v0.6.0`**: `AGPL-3.0-only` (matching upstream RustDesk).

## 3. Strict Privacy & Zero-PII Rule
- **NEVER** commit real usernames, personal/lab hostnames, Tailscale `100.x.y.z` IPs, or real public IPs in code, tests, placeholders, comments, docs, or commit messages.
- Use RFC 5737 / RFC 6598 / generic placeholders only (e.g. `198.51.100.10`, `100.64.0.10`, `alice`, `demo-node`, `id.example.com`).

## 4. Release, Prerelease & `CHANGELOG.md` Rules
- **Always record every prerelease (`alpha` / `beta`, including `-win-linux` tags) and stable release in `CHANGELOG.md` before or with the tag.**
  - Temporary GitHub prerelease assets/tags may be deleted after a stable release ships, **but `CHANGELOG.md` prerelease entries are permanent and must NEVER be omitted or deleted.**
- **Version sync checklist** (all must match the SemVer version without the `-win-linux` CI suffix):
  - `package.json`
  - `src-tauri/Cargo.toml`
  - `src-tauri/tauri.conf.json`
  - `locales/en-US.json` (`_meta.version`)
  - `locales/zh-CN.json` (`_meta.version`)
  - Fallback version strings in `src/main.ts`
  - *(Stable releases only)*: `docs/index.html`, `docs/app.js`, and README release links.
- Tagging `vX.Y.Z-beta.N-win-linux` triggers installer-only Windows + Linux CI builds and skips AtomGit release sync.

## 5. Security & Technical Invariants
- **Self-Hosted (`hbbs`/`hbbr`) Safety**: Outbound ID + Key negotiation does NOT require exposing inbound port `21118` to the public internet. Never offer a one-click `0.0.0.0/0` inbound rule; Tailscale Direct IP rules restrict to `100.64.0.0/10`, `fd7a:115c:a1e0::/48`, or `tailscale0`.
- **Credential Vault**: Argon2id + AES-256-GCM. Launch-Only Soft Lock permits backend session launching only; modifying secrets and exporting/importing `.rtvault` backups require full UI unlock (`!ui_locked`).
- **Terminal TUI Invariants**: Keep `"browserAcceleratorKeys": false` in `src-tauri/tauri.conf.json`, wire `term.onBinary` to raw-byte `*_write_bytes` commands, skip global app `keydown` guards inside `.xterm`, keep `.term-pane { inset: 4px 6px; padding: 0; }` (avoid double padding that breaks `FitAddon`), use `Ctrl+Shift+V` on Win/Linux and `Cmd+V` on macOS, and respect `mouseTrackingMode !== "none"` on right-click.
- **Windows Execution**: Run helper PowerShell hidden (`CREATE_NO_WINDOW`), elevate via `ShellExecuteExW` (`runas`), and write JSON/policy files as BOM-less UTF-8 (`[System.IO.File]::WriteAllText`).
- **Locale Parity**: Rust tests `builtin_packs_have_consistent_keys` and `builtin_packs_match_package_version` strictly enforce exact key parity and `_meta.version == CARGO_PKG_VERSION`.
- **Public Docs Compliance (GitCode / Domestic Search)**: Keep `README*.md`, `docs/index.html`, `docs/app.js`, and `AGENTS.md` free of third-party network-routing client brand names, evasion/tunnel-traversal buzzwords, and hardcoded third-party mirror domains so unauthenticated GitCode views and search crawlers are never blocked.

## 6. Pre-Commit Verification Checklist
1. `npm run build` — 0 TypeScript errors, 0 Vite chunk warnings (>500 kB).
2. `cargo test --manifest-path src-tauri/Cargo.toml` — all unit tests green.
3. `cargo check --manifest-path src-tauri/Cargo.toml --release` — 0 errors, 0 warnings.
4. Inspect `git diff` to confirm zero personal usernames, hostnames, or IPs.
