use crate::models::{
    SftpEntry, SftpEntryDetails, SftpExternalModifiedEvent, SftpExternalWatchInfo, SftpListResult,
    SshClosedEvent, SshConfigCandidate, SshConfigHint, SshConnectRequest, SshConnectResponse,
    SshDiskMetric, SshDisplayProbeRequest, SshDisplayProbeResult, SshDisplayStateEvent,
    SshMetricsEvent, SshOutputEvent, SshTunnelInfo, TransferProgressEvent, TransferRequest,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use russh::client::{self, Handle};
use russh::keys::{load_secret_key, PrivateKeyWithHashAlg};
use russh::ChannelMsg;
use russh_sftp::client::SftpSession;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, Mutex};

const MONITOR_SCRIPT: &str = r#"sh -c 'echo "HOST:$(hostname 2>/dev/null)"; head -n 1 /proc/stat 2>/dev/null | sed "s/^/CPU:/"; grep -E "^(MemTotal|MemAvailable):" /proc/meminfo 2>/dev/null | sed "s/^/MEM:/"; cat /proc/net/dev 2>/dev/null | awk -F: "NR>2 && \$1 !~ /lo/{split(\$2,a,\" \"); rx+=a[1]; tx+=a[9]} END{printf \"NET:%0.0f %0.0f\n\", rx, tx}"; cut -d" " -f1 /proc/uptime 2>/dev/null | sed "s/^/UP:/"; who 2>/dev/null | awk "{c[\$1]++} END{for(u in c){printf \"%s%s \", u, (c[u]>1?\" (x\"c[u]\")\":\"\")}}" | sed "s/^/USR:/"; echo ""; df -P -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null | awk "NR>1 && \$1 ~ /^\//{print \"DSK:\" \$6 \" \" \$5}"'"#;

const POSIX_DISPLAY_CHECK_SCRIPT: &str = r#"sh -c 'OS=$(uname -s 2>/dev/null); if [ "$OS" = "Darwin" ]; then if system_profiler SPDisplaysDataType 2>/dev/null | grep -qiE "Resolution:|Online: Yes"; then echo "DRM:CONNECTED:macos"; else echo "DRM:HEADLESS:macos"; fi; exit 0; fi; HAS_DRM=0; if ls /sys/class/drm/*/status >/dev/null 2>&1; then HAS_DRM=1; if grep -q "^connected$" /sys/class/drm/*/status 2>/dev/null; then echo "DRM:CONNECTED:drm"; exit 0; fi; fi; UID_NUM=$(id -u 2>/dev/null); if command -v xrandr >/dev/null 2>&1 && ls /tmp/.X11-unix/X* >/dev/null 2>&1; then TO=""; if command -v timeout >/dev/null 2>&1; then TO="timeout 2"; fi; XORG_AUTH=$(ps -u "$UID_NUM" -o args= 2>/dev/null | sed -n "s/.*-auth \([^ ]*\).*/\1/p" | head -n 1); for sock in /tmp/.X11-unix/X*; do [ -S "$sock" ] || continue; D=":$(basename "$sock" | sed "s/^X//")"; XOUT=""; for af in "$XORG_AUTH" "/run/user/$UID_NUM/gdm/Xauthority" "$HOME/.Xauthority" ""; do if [ -n "$af" ]; then [ -r "$af" ] || continue; XOUT=$(DISPLAY="$D" XAUTHORITY="$af" $TO xrandr --query 2>/dev/null); else XOUT=$(DISPLAY="$D" $TO xrandr --query 2>/dev/null); fi; [ -n "$XOUT" ] && break; done; MODE=$(printf "%s\n" "$XOUT" | awk "/ connected / { for(i=1;i<=NF;i++) if (\$i ~ /^[0-9]+x[0-9]+[+][0-9]+[+][0-9]+/) { print \$i; exit } }"); if [ -n "$MODE" ]; then RES=$(printf "%s" "$MODE" | cut -d+ -f1); echo "DRM:CONNECTED:xrandr $D $RES"; exit 0; fi; done; fi; if [ -n "$UID_NUM" ] && [ -d "/run/user/$UID_NUM" ]; then for ws in /run/user/"$UID_NUM"/wayland-*; do [ -S "$ws" ] || continue; case "$ws" in *.lock) continue;; esac; WNAME=$(basename "$ws"); if command -v wlr-randr >/dev/null 2>&1; then if WAYLAND_DISPLAY="$WNAME" XDG_RUNTIME_DIR="/run/user/$UID_NUM" wlr-randr 2>/dev/null | grep -qi "Enabled: yes"; then echo "DRM:CONNECTED:wayland $WNAME"; exit 0; fi; elif command -v kscreen-doctor >/dev/null 2>&1; then if WAYLAND_DISPLAY="$WNAME" XDG_RUNTIME_DIR="/run/user/$UID_NUM" kscreen-doctor -o 2>/dev/null | grep -qi "enabled"; then echo "DRM:CONNECTED:wayland $WNAME"; exit 0; fi; else echo "DRM:CONNECTED:wayland $WNAME"; exit 0; fi; done; fi; if [ "$HAS_DRM" = "1" ]; then echo "DRM:HEADLESS:none"; else echo "DRM:UNKNOWN:none"; fi'"#;

const WINDOWS_DISPLAY_PS_SCRIPT: &str = r#"$m = Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue; if ($m) { 'DRM:CONNECTED:wmi-monitor' } else { $v = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Where-Object { $_.CurrentHorizontalResolution -gt 0 }; if ($v) { 'DRM:CONNECTED:wmi-video' } else { 'DRM:HEADLESS:wmi-none' } }"#;

fn build_windows_display_cmd() -> String {
    let utf16_bytes: Vec<u8> = WINDOWS_DISPLAY_PS_SCRIPT
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    format!("powershell -NoProfile -NonInteractive -EncodedCommand {}", BASE64.encode(utf16_bytes))
}

async fn exec_short(handle: &Arc<Handle<WorkbenchHandler>>, cmd: &str, timeout_secs: u64) -> Option<String> {
    let mut ch = handle.channel_open_session().await.ok()?;
    ch.exec(true, cmd).await.ok()?;
    let mut buf = Vec::new();
    let read_res = tokio::time::timeout(Duration::from_secs(timeout_secs), async {
        while let Some(msg) = ch.wait().await {
            match msg {
                ChannelMsg::Data { data } => buf.extend_from_slice(&data),
                ChannelMsg::Eof | ChannelMsg::Close => break,
                _ => {}
            }
        }
    })
    .await;
    if read_res.is_ok() && !buf.is_empty() {
        Some(String::from_utf8_lossy(&buf).to_string())
    } else {
        None
    }
}

pub(crate) fn parse_display_probe_result(output: &str) -> Option<(bool, Option<String>)> {
    for raw_line in output.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line.strip_prefix("DRM:HEADLESS:") {
            let d = rest.trim();
            return Some((true, if d.is_empty() { None } else { Some(d.to_string()) }));
        }
        if line == "DRM:HEADLESS" {
            return Some((true, None));
        }
        if let Some(rest) = line.strip_prefix("DRM:CONNECTED:") {
            let d = rest.trim();
            return Some((false, if d.is_empty() { None } else { Some(d.to_string()) }));
        }
        if line == "DRM:CONNECTED" {
            return Some((false, None));
        }
    }
    if output.contains("DRM:HEADLESS") {
        Some((true, None))
    } else if output.contains("DRM:CONNECTED") {
        Some((false, None))
    } else {
        None
    }
}

async fn probe_remote_display_over_handle(
    handle: &Arc<Handle<WorkbenchHandler>>,
    os_hint: Option<&str>,
) -> Option<(bool, Option<String>)> {
    let is_win = os_hint
        .map(|s| s.to_ascii_lowercase().contains("win"))
        .unwrap_or(false);
    if is_win {
        let win_cmd = build_windows_display_cmd();
        if let Some(out) = exec_short(handle, &win_cmd, 7).await {
            if let Some(state) = parse_display_probe_result(&out) {
                return Some(state);
            }
        }
        return None;
    }

    if let Some(out) = exec_short(handle, POSIX_DISPLAY_CHECK_SCRIPT, 7).await {
        if let Some(state) = parse_display_probe_result(&out) {
            return Some(state);
        }
        if out.contains("DRM:UNKNOWN") {
            return None;
        }
    }

    // Fallback: target might be Windows without an OS hint
    let win_cmd = build_windows_display_cmd();
    if let Some(out) = exec_short(handle, &win_cmd, 7).await {
        return parse_display_probe_result(&out);
    }
    None
}

struct WorkbenchHandler {
    disconnect_reason: Arc<std::sync::Mutex<Option<String>>>,
    server_banner: Arc<std::sync::Mutex<Option<String>>>,
}

impl WorkbenchHandler {
    fn new() -> (
        Self,
        Arc<std::sync::Mutex<Option<String>>>,
        Arc<std::sync::Mutex<Option<String>>>,
    ) {
        let reason = Arc::new(std::sync::Mutex::new(None));
        let banner = Arc::new(std::sync::Mutex::new(None));
        (
            Self {
                disconnect_reason: reason.clone(),
                server_banner: banner.clone(),
            },
            reason,
            banner,
        )
    }
}

impl client::Handler for WorkbenchHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // Sessions run over the user's Tailscale WireGuard tailnet.
        Ok(true)
    }

    async fn kex_done(
        &mut self,
        _shared_secret: Option<&[u8]>,
        _names: &russh::Names,
        session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let raw = String::from_utf8_lossy(session.remote_sshid())
            .trim()
            .to_string();
        if !raw.is_empty() {
            if let Ok(mut guard) = self.server_banner.lock() {
                *guard = Some(raw);
            }
        }
        Ok(())
    }

    async fn disconnected(
        &mut self,
        reason: client::DisconnectReason<Self::Error>,
    ) -> Result<(), Self::Error> {
        let formatted = match reason {
            client::DisconnectReason::ReceivedDisconnect(info) => {
                let msg = info.message.trim();
                if msg.is_empty() {
                    format!("Server disconnected ({:?})", info.reason_code)
                } else {
                    format!("Server disconnected ({:?}): {}", info.reason_code, msg)
                }
            }
            client::DisconnectReason::Error(e) => format!("SSH transport error: {}", e),
        };
        if let Ok(mut guard) = self.disconnect_reason.lock() {
            if guard.is_none() {
                *guard = Some(formatted);
            }
        }
        Ok(())
    }
}

async fn connect_tcp_with_keepalive(
    host: &str,
    port: u16,
    keepalive_secs: Option<u64>,
) -> Result<tokio::net::TcpStream, String> {
    let stream = tokio::time::timeout(
        Duration::from_secs(12),
        tokio::net::TcpStream::connect((host, port)),
    )
    .await
    .map_err(|_| format!("Connection to {}:{} timed out.", host, port))?
    .map_err(|e| format!("TCP connect failed ({}:{}): {}", host, port, e))?;

    let _ = stream.set_nodelay(true);
    if let Some(secs) = keepalive_secs {
        let ka = socket2::TcpKeepalive::new()
            .with_time(Duration::from_secs(secs))
            .with_interval(Duration::from_secs(10));
        let sock_ref = socket2::SockRef::from(&stream);
        let _ = sock_ref.set_tcp_keepalive(&ka);
    }
    Ok(stream)
}

enum PtyCmd {
    Write(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    Close,
}

struct TunnelEntry {
    info: SshTunnelInfo,
    stop: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
}

struct ExternalWatchEntry {
    temp_path: PathBuf,
    last_hash: Arc<Mutex<[u8; 32]>>,
    stop: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
}

struct SshSessionEntry {
    host: String,
    handle: Arc<Handle<WorkbenchHandler>>,
    jump_handles: Vec<Arc<Handle<WorkbenchHandler>>>,
    pty_tx: mpsc::UnboundedSender<PtyCmd>,
    sftp: Arc<Mutex<Option<SftpSession>>>,
    closed: Arc<AtomicBool>,
    tunnels: Arc<Mutex<HashMap<String, TunnelEntry>>>,
    ext_watches: Arc<Mutex<HashMap<String, ExternalWatchEntry>>>,
}

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn sanitize_temp_filename(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "remote_file.txt".to_string()
    } else {
        trimmed.to_string()
    }
}

fn find_in_path(bin: &str) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("where.exe");
        cmd.arg(bin);
        crate::tailscale::configure_hidden_command(&mut cmd);
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && Path::new(trimmed).exists() {
                return Some(trimmed.to_string());
            }
        }
        None
    }
    #[cfg(not(target_os = "windows"))]
    {
        let out = std::process::Command::new("which")
            .arg(bin)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let first = text.lines().next()?.trim();
        if !first.is_empty() && Path::new(first).exists() {
            Some(first.to_string())
        } else {
            None
        }
    }
}

pub fn detect_external_editors() -> Vec<crate::models::DetectedEditor> {
    let mut found = Vec::<crate::models::DetectedEditor>::new();
    let mut add = |id: &str, label: &str, path: String| {
        if !found.iter().any(|e| e.id == id) {
            found.push(crate::models::DetectedEditor {
                id: id.to_string(),
                label: label.to_string(),
                path,
            });
        }
    };

    #[cfg(target_os = "windows")]
    {
        let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();
        let specs: Vec<(&str, &str, Vec<String>, &[&str])> = vec![
            (
                "vscode",
                "VS Code",
                vec![
                    format!(r"{}\Programs\Microsoft VS Code\Code.exe", local_app),
                    r"C:\Program Files\Microsoft VS Code\Code.exe".to_string(),
                ],
                &["code.cmd", "code"],
            ),
            (
                "vscode_insiders",
                "VS Code Insiders",
                vec![
                    format!(
                        r"{}\Programs\Microsoft VS Code Insiders\Code - Insiders.exe",
                        local_app
                    ),
                    r"C:\Program Files\Microsoft VS Code Insiders\Code - Insiders.exe".to_string(),
                ],
                &[],
            ),
            (
                "cursor",
                "Cursor",
                vec![
                    format!(r"{}\Programs\cursor\Cursor.exe", local_app),
                    format!(r"{}\cursor\Cursor.exe", local_app),
                ],
                &[],
            ),
            (
                "windsurf",
                "Windsurf",
                vec![format!(r"{}\Programs\Windsurf\Windsurf.exe", local_app)],
                &[],
            ),
            (
                "notepadpp",
                "Notepad++",
                vec![
                    r"C:\Program Files\Notepad++\notepad++.exe".to_string(),
                    r"C:\Program Files (x86)\Notepad++\notepad++.exe".to_string(),
                ],
                &["notepad++.exe"],
            ),
            (
                "sublime",
                "Sublime Text",
                vec![
                    r"C:\Program Files\Sublime Text\sublime_text.exe".to_string(),
                    r"C:\Program Files\Sublime Text 3\sublime_text.exe".to_string(),
                ],
                &["subl.exe"],
            ),
            (
                "zed",
                "Zed",
                vec![format!(r"{}\Programs\Zed\Zed.exe", local_app)],
                &["zed.exe", "zed"],
            ),
            (
                "notepad",
                "Notepad",
                vec![r"C:\Windows\System32\notepad.exe".to_string()],
                &["notepad.exe"],
            ),
        ];
        for (id, label, paths, bins) in specs {
            if let Some(p) = paths.into_iter().find(|p| !p.is_empty() && Path::new(p).is_file()) {
                add(id, label, p);
                continue;
            }
            for bin in bins {
                if let Some(p) = find_in_path(bin) {
                    add(id, label, p);
                    break;
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let specs: &[(&str, &str, &[&str])] = &[
            ("vscode", "VS Code", &["code"]),
            ("codium", "VSCodium", &["codium"]),
            ("cursor", "Cursor", &["cursor"]),
            ("sublime", "Sublime Text", &["subl"]),
            ("zed", "Zed", &["zed", "zeditor"]),
            ("gnome_text_editor", "GNOME Text Editor", &["gnome-text-editor"]),
            ("gedit", "gedit", &["gedit"]),
            ("kate", "Kate", &["kate"]),
            ("mousepad", "Mousepad", &["mousepad"]),
            ("geany", "Geany", &["geany"]),
            ("xed", "Xed", &["xed"]),
        ];
        for (id, label, bins) in specs {
            for bin in *bins {
                if let Some(p) = find_in_path(bin) {
                    add(id, label, p);
                    break;
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        let specs: &[(&str, &str, &[&str], &[&str])] = &[
            ("vscode", "VS Code", &["/Applications/Visual Studio Code.app"], &["code"]),
            ("cursor", "Cursor", &["/Applications/Cursor.app"], &["cursor"]),
            ("sublime", "Sublime Text", &["/Applications/Sublime Text.app"], &["subl"]),
            ("zed", "Zed", &["/Applications/Zed.app"], &["zed"]),
            ("bbedit", "BBEdit", &["/Applications/BBEdit.app"], &["bbedit"]),
            ("textedit", "TextEdit", &["/System/Applications/TextEdit.app"], &[]),
        ];
        for (id, label, apps, bins) in specs {
            if let Some(app_path) = apps.iter().find(|p| Path::new(p).exists()) {
                add(id, label, (*app_path).to_string());
                continue;
            }
            for bin in *bins {
                if let Some(p) = find_in_path(bin) {
                    add(id, label, p);
                    break;
                }
            }
        }
    }

    found
}

fn spawn_external_editor(temp_path: &Path, preset: &str, custom_path: &str) -> Result<(), String> {
    let preset_norm = preset.trim().to_ascii_lowercase();
    let custom = custom_path.trim();

    if preset_norm == "custom" && !custom.is_empty() {
        let mut cmd = std::process::Command::new(custom);
        cmd.arg(temp_path);
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to launch custom editor '{}': {}", custom, e))?;
        return Ok(());
    }

    if preset_norm != "system" && !preset_norm.is_empty() {
        if let Some(ed) = detect_external_editors()
            .into_iter()
            .find(|e| e.id.eq_ignore_ascii_case(&preset_norm))
        {
            #[cfg(target_os = "macos")]
            if ed.path.ends_with(".app") {
                std::process::Command::new("open")
                    .args(["-a", &ed.path])
                    .arg(temp_path)
                    .spawn()
                    .map(|_| ())
                    .map_err(|e| format!("Failed to launch {}: {}", ed.label, e))?;
                return Ok(());
            }

            #[cfg(target_os = "windows")]
            {
                let low = ed.path.to_ascii_lowercase();
                if low.ends_with(".cmd") || low.ends_with(".bat") {
                    let mut cmd = std::process::Command::new("cmd.exe");
                    cmd.args(["/C", &ed.path]).arg(temp_path);
                    crate::tailscale::configure_hidden_command(&mut cmd);
                    cmd.spawn()
                        .map(|_| ())
                        .map_err(|e| format!("Failed to launch {}: {}", ed.label, e))?;
                    return Ok(());
                }
            }

            std::process::Command::new(&ed.path)
                .arg(temp_path)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("Failed to launch {}: {}", ed.label, e))?;
            return Ok(());
        }
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/C", "start", ""]).arg(temp_path);
        crate::tailscale::configure_hidden_command(&mut cmd);
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open file with system default editor: {}", e))
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(temp_path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open file with system default editor: {}", e))
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(temp_path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Failed to open file with system default editor: {}", e))
    }
}

struct TransferControl {
    paused: AtomicBool,
    cancelled: AtomicBool,
}

pub struct SshManager {
    sessions: Mutex<HashMap<String, Arc<SshSessionEntry>>>,
    transfers: Arc<Mutex<HashMap<String, Arc<TransferControl>>>>,
    next_id: AtomicU64,
}

impl Default for SshManager {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            transfers: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
        }
    }
}

fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim().trim_matches('"');
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

pub(crate) fn parse_ssh_config_text(content: &str, host_ip: &str, hostname: &str) -> SshConfigHint {
    #[derive(Default)]
    struct Block {
        patterns: Vec<String>,
        host_name: Option<String>,
        user: Option<String>,
        port: Option<u16>,
        identity_files: Vec<String>,
        proxy_jump: Option<String>,
        identities_only: bool,
    }

    let mut blocks: Vec<Block> = Vec::new();
    let mut current: Option<Block> = None;

    for line in content.lines() {
        let stripped = line.split('#').next().unwrap_or("").trim();
        if stripped.is_empty() {
            continue;
        }
        let mut parts = stripped.splitn(2, |c: char| c.is_whitespace() || c == '=');
        let Some(key_raw) = parts.next() else {
            continue;
        };
        let Some(val_raw) = parts.next() else {
            continue;
        };
        let key = key_raw.trim().to_ascii_lowercase();
        let val = val_raw.trim();

        if key == "host" {
            if let Some(b) = current.take() {
                blocks.push(b);
            }
            let patterns = val
                .split_whitespace()
                .map(|s| s.to_string())
                .collect::<Vec<_>>();
            current = Some(Block {
                patterns,
                ..Default::default()
            });
            continue;
        }

        if let Some(ref mut b) = current {
            match key.as_str() {
                "hostname" => b.host_name = Some(val.to_string()),
                "user" => b.user = Some(val.to_string()),
                "port" => b.port = val.parse::<u16>().ok(),
                "identityfile" => b.identity_files.push(val.to_string()),
                "proxyjump" => {
                    let pj = val.trim_matches('"').trim_matches('\'').trim();
                    if !pj.is_empty() && !pj.eq_ignore_ascii_case("none") {
                        b.proxy_jump = Some(pj.to_string());
                    }
                }
                "identitiesonly" => {
                    let lv = val.trim().to_ascii_lowercase();
                    b.identities_only = lv == "yes" || lv == "true";
                }
                _ => {}
            }
        }
    }
    if let Some(b) = current {
        blocks.push(b);
    }

    let ip_low = host_ip.trim().to_ascii_lowercase();
    let hn_low = hostname.trim().to_ascii_lowercase();
    let mut hint = SshConfigHint::default();
    let mut other_users: Vec<String> = Vec::new();

    for b in blocks {
        if b.patterns.iter().any(|p| p == "*") {
            continue;
        }
        let host_match = b.patterns.iter().any(|p| {
            let pl = p.to_ascii_lowercase();
            (!ip_low.is_empty() && pl == ip_low)
                || (!hn_low.is_empty() && (pl == hn_low || hn_low.contains(&pl)))
        });
        let hn_match = b
            .host_name
            .as_deref()
            .map(|h| {
                let hl = h.trim().to_ascii_lowercase();
                (!ip_low.is_empty() && hl == ip_low)
                    || (!hn_low.is_empty() && (hl == hn_low || hn_low.contains(&hl)))
            })
            .unwrap_or(false);

        if host_match || hn_match {
            if hint.matched_user.is_none() {
                hint.matched_user = b.user.clone();
            }
            if hint.matched_port.is_none() {
                hint.matched_port = b.port;
            }
            if hint.matched_proxy_jump.is_none() && b.proxy_jump.is_some() {
                hint.matched_proxy_jump = b.proxy_jump.clone();
            }
            if b.identities_only {
                hint.matched_identities_only = true;
            }
            let first_expanded = b
                .identity_files
                .first()
                .map(|f| expand_tilde(f).to_string_lossy().to_string());
            let alias = b.patterns.first().cloned().unwrap_or_default();
            hint.candidates.push(SshConfigCandidate {
                alias,
                host_name: b.host_name.clone(),
                user: b.user.clone(),
                port: b.port,
                identity_file: first_expanded,
                proxy_jump: b.proxy_jump.clone(),
                identities_only: b.identities_only,
            });
            if let Some(ref u) = b.user {
                let trimmed = u.trim();
                if !trimmed.is_empty() && !hint.known_users.iter().any(|x| x == trimmed) {
                    hint.known_users.push(trimmed.to_string());
                }
            }
            for f in b.identity_files {
                let expanded = expand_tilde(&f).to_string_lossy().to_string();
                if !hint.identity_files.contains(&expanded) {
                    hint.identity_files.push(expanded);
                }
            }
        } else if let Some(ref u) = b.user {
            let trimmed = u.trim();
            if !trimmed.is_empty()
                && !hint.known_users.iter().any(|x| x == trimmed)
                && !other_users.iter().any(|x| x == trimmed)
            {
                other_users.push(trimmed.to_string());
            }
        }
    }

    hint.known_users.extend(other_users);
    hint
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedJumpSpec {
    pub session_id: Option<String>,
    pub user: Option<String>,
    pub host: String,
    pub port: Option<u16>,
}

pub(crate) fn parse_proxy_jump_spec(spec: &str) -> Vec<ParsedJumpSpec> {
    let mut out = Vec::new();
    for raw_hop in spec.split(',') {
        let trimmed = raw_hop.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
            continue;
        }
        if let Some(rest) = trimmed
            .strip_prefix("session:")
            .or_else(|| trimmed.strip_prefix("SESSION:"))
        {
            let sid = rest.trim();
            if !sid.is_empty() {
                out.push(ParsedJumpSpec {
                    session_id: Some(sid.to_string()),
                    user: None,
                    host: String::new(),
                    port: None,
                });
            }
            continue;
        }

        let (user, host_port) = if let Some((u, hp)) = trimmed.rsplit_once('@') {
            let ut = u.trim();
            (
                if ut.is_empty() {
                    None
                } else {
                    Some(ut.to_string())
                },
                hp.trim(),
            )
        } else {
            (None, trimmed)
        };

        if host_port.is_empty() {
            continue;
        }

        let (host, port) = if let Some(rest) = host_port.strip_prefix('[') {
            if let Some((ip6, after)) = rest.split_once(']') {
                let p = after
                    .strip_prefix(':')
                    .and_then(|ps| ps.trim().parse::<u16>().ok());
                (ip6.trim().to_string(), p)
            } else {
                (host_port.to_string(), None)
            }
        } else if let Some((h, p_str)) = host_port.rsplit_once(':') {
            if !h.contains(':') {
                if let Ok(p) = p_str.trim().parse::<u16>() {
                    (h.trim().to_string(), Some(p))
                } else {
                    (host_port.to_string(), None)
                }
            } else {
                (host_port.to_string(), None)
            }
        } else {
            (host_port.to_string(), None)
        };

        if !host.is_empty() {
            out.push(ParsedJumpSpec {
                session_id: None,
                user,
                host,
                port,
            });
        }
    }
    out
}

#[derive(Default)]
struct SshConfigBlock {
    patterns: Vec<String>,
    host_name: Option<String>,
    user: Option<String>,
    port: Option<u16>,
    identity_file: Option<String>,
    proxy_jump: Option<String>,
    identities_only: bool,
}

fn parse_ssh_config_blocks(raw_config: &str) -> Vec<SshConfigBlock> {
    let mut current: Option<SshConfigBlock> = None;
    let mut blocks: Vec<SshConfigBlock> = Vec::new();
    for line in raw_config.lines() {
        let stripped = line.split('#').next().unwrap_or("").trim();
        if stripped.is_empty() {
            continue;
        }
        let mut parts = stripped.splitn(2, |c: char| c.is_whitespace() || c == '=');
        let (Some(k_raw), Some(v_raw)) = (parts.next(), parts.next()) else {
            continue;
        };
        let key = k_raw.trim().to_ascii_lowercase();
        let val = v_raw.trim();
        if key == "host" {
            if let Some(b) = current.take() {
                blocks.push(b);
            }
            current = Some(SshConfigBlock {
                patterns: val.split_whitespace().map(|s| s.to_string()).collect(),
                ..Default::default()
            });
            continue;
        }
        if let Some(ref mut b) = current {
            match key.as_str() {
                "hostname" => b.host_name = Some(val.to_string()),
                "user" => b.user = Some(val.to_string()),
                "port" => b.port = val.parse::<u16>().ok(),
                "identityfile" if b.identity_file.is_none() => {
                    b.identity_file = Some(expand_tilde(val).to_string_lossy().to_string());
                }
                "proxyjump" => {
                    let pj = val.trim_matches('"').trim_matches('\'').trim();
                    if !pj.is_empty() && !pj.eq_ignore_ascii_case("none") {
                        b.proxy_jump = Some(pj.to_string());
                    }
                }
                "identitiesonly" => {
                    let lv = val.trim().to_ascii_lowercase();
                    b.identities_only = lv == "yes" || lv == "true";
                }
                _ => {}
            }
        }
    }
    if let Some(b) = current {
        blocks.push(b);
    }
    blocks
}

fn block_to_candidate(b: &SshConfigBlock, alias_override: Option<&str>) -> SshConfigCandidate {
    SshConfigCandidate {
        alias: alias_override
            .map(|s| s.to_string())
            .unwrap_or_else(|| b.patterns.first().cloned().unwrap_or_default()),
        host_name: b.host_name.clone(),
        user: b.user.clone(),
        port: b.port,
        identity_file: b.identity_file.clone(),
        proxy_jump: b.proxy_jump.clone(),
        identities_only: b.identities_only,
    }
}

pub fn parse_all_ssh_config_aliases(raw_config: &str) -> Vec<SshConfigCandidate> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for b in parse_ssh_config_blocks(raw_config) {
        if let Some(alias) = b
            .patterns
            .iter()
            .find(|p| !p.contains('*') && !p.contains('?') && !p.trim().is_empty())
        {
            let key = alias.trim().to_ascii_lowercase();
            if seen.insert(key) {
                out.push(block_to_candidate(&b, Some(alias.trim())));
            }
        }
    }
    out
}

pub fn list_ssh_config_aliases() -> Vec<SshConfigCandidate> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(home.join(".ssh").join("config")) else {
        return Vec::new();
    };
    parse_all_ssh_config_aliases(&raw)
}

fn pick_matching_block<'a>(
    blocks: &'a [SshConfigBlock],
    preferred_user: Option<&str>,
    matcher: impl Fn(&SshConfigBlock) -> bool,
) -> Option<&'a SshConfigBlock> {
    let matches: Vec<&SshConfigBlock> = blocks.iter().filter(|b| matcher(b)).collect();
    if matches.is_empty() {
        return None;
    }
    if let Some(pu) = preferred_user.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(exact) = matches.iter().copied().find(|b| {
            b.user
                .as_deref()
                .map(|u| u.trim().eq_ignore_ascii_case(pu))
                .unwrap_or(false)
        }) {
            return Some(exact);
        }
    }
    matches.into_iter().next()
}

pub fn resolve_ssh_config_alias_for_user(
    raw_config: &str,
    alias_or_host: &str,
    preferred_user: Option<&str>,
) -> Option<SshConfigCandidate> {
    let target = alias_or_host.trim().to_ascii_lowercase();
    if target.is_empty() || target == "*" {
        return None;
    }
    let blocks: Vec<SshConfigBlock> = parse_ssh_config_blocks(raw_config)
        .into_iter()
        .filter(|b| !b.patterns.iter().any(|p| p == "*"))
        .collect();

    // Pass 1: exact Host pattern match
    if let Some(b) = pick_matching_block(&blocks, preferred_user, |b| {
        b.patterns
            .iter()
            .any(|p| p.trim().eq_ignore_ascii_case(&target))
    }) {
        return Some(block_to_candidate(b, None));
    }

    // Pass 2: exact HostName match
    if let Some(b) = pick_matching_block(&blocks, preferred_user, |b| {
        b.host_name
            .as_deref()
            .map(|h| h.trim().eq_ignore_ascii_case(&target))
            .unwrap_or(false)
    }) {
        return Some(block_to_candidate(b, None));
    }

    // Pass 3: short hostname label match for FQDNs / .local domains (e.g. bastion.local -> Host bastion)
    if target.contains('.') && target.parse::<std::net::IpAddr>().is_err() {
        if let Some(short) = target.split('.').next().filter(|s| !s.is_empty()) {
            if let Some(b) = pick_matching_block(&blocks, preferred_user, |b| {
                b.patterns
                    .iter()
                    .any(|p| p.trim().eq_ignore_ascii_case(short))
            }) {
                return Some(block_to_candidate(b, None));
            }
        }
    }

    None
}

#[cfg(test)]
pub fn resolve_ssh_config_alias(raw_config: &str, alias: &str) -> Option<SshConfigCandidate> {
    resolve_ssh_config_alias_for_user(raw_config, alias, None)
}

pub fn read_ssh_config_alias_for_user(
    alias_or_host: &str,
    preferred_user: Option<&str>,
) -> Option<SshConfigCandidate> {
    let home = dirs::home_dir()?;
    let raw = fs::read_to_string(home.join(".ssh").join("config")).ok()?;
    resolve_ssh_config_alias_for_user(&raw, alias_or_host, preferred_user)
}

pub fn get_ssh_config_hint(host_ip: &str, hostname: &str) -> SshConfigHint {
    let mut hint = if let Some(home) = dirs::home_dir() {
        let cfg_path = home.join(".ssh").join("config");
        if let Ok(raw) = fs::read_to_string(cfg_path) {
            parse_ssh_config_text(&raw, host_ip, hostname)
        } else {
            SshConfigHint::default()
        }
    } else {
        SshConfigHint::default()
    };

    // Track explicit host-matched key separately so unrelated hosts do not prefill the same global key.
    let mut matched_key = None;
    let mut existing = Vec::new();
    for p in hint.identity_files {
        if Path::new(&p).is_file() {
            if matched_key.is_none() {
                matched_key = Some(p.clone());
            }
            if !existing.contains(&p) {
                existing.push(p);
            }
        }
    }
    hint.matched_key = matched_key;
    if let Some(home) = dirs::home_dir() {
        let ssh_dir = home.join(".ssh");
        for name in ["id_ed25519", "id_rsa", "id_ecdsa"] {
            let p = ssh_dir.join(name);
            if p.is_file() {
                let s = p.to_string_lossy().to_string();
                if !existing.contains(&s) {
                    existing.push(s);
                }
            }
        }
    }
    hint.identity_files = existing;
    hint
}

/// Scans `~/.ssh/` and `~/.ssh/config` `IdentityFile` entries for candidate local private keys.
pub fn list_local_ssh_keys() -> Vec<String> {
    let mut found = Vec::new();
    let Some(home) = dirs::home_dir() else {
        return found;
    };
    let ssh_dir = home.join(".ssh");

    // 1. Prioritize standard key names if present
    for name in ["id_ed25519", "id_rsa", "id_ecdsa", "id_dsa"] {
        let p = ssh_dir.join(name);
        if p.is_file() {
            let s = p.to_string_lossy().to_string();
            if !found.contains(&s) {
                found.push(s);
            }
        }
    }

    // 2. Scan all files in ~/.ssh/ excluding known non-key files
    if let Ok(read_dir) = fs::read_dir(&ssh_dir) {
        let mut extras = Vec::new();
        for entry in read_dir.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let low = name.to_ascii_lowercase();
            if low.ends_with(".pub")
                || low.ends_with(".bak")
                || low.ends_with(".old")
                || low == "config"
                || low == "environment"
                || low.starts_with("known_hosts")
                || low.starts_with("authorized_keys")
                || low.starts_with("agent")
            {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if meta.len() == 0 || meta.len() > 64 * 1024 {
                    continue;
                }
            }
            let s = path.to_string_lossy().to_string();
            if !found.contains(&s) && !extras.contains(&s) {
                extras.push(s);
            }
        }
        extras.sort();
        found.extend(extras);
    }

    // 3. Parse any IdentityFile entries referenced in ~/.ssh/config
    let cfg_path = ssh_dir.join("config");
    if let Ok(raw) = fs::read_to_string(cfg_path) {
        for line in raw.lines() {
            let stripped = line.split('#').next().unwrap_or("").trim();
            let mut parts = stripped.splitn(2, |c: char| c.is_whitespace() || c == '=');
            let Some(key) = parts.next() else {
                continue;
            };
            let Some(val) = parts.next() else {
                continue;
            };
            if key.trim().eq_ignore_ascii_case("identityfile") {
                let p = expand_tilde(val.trim());
                if p.is_file() {
                    let s = p.to_string_lossy().to_string();
                    if !found.contains(&s) {
                        found.push(s);
                    }
                }
            }
        }
    }

    found
}

#[derive(Debug, Default)]
pub(crate) struct PrevMonitorSample {
    pub cpu_total: Option<u64>,
    pub cpu_idle: Option<u64>,
    pub net_rx: Option<u64>,
    pub net_tx: Option<u64>,
    pub at: Option<Instant>,
}

fn format_uptime(secs: f64) -> String {
    let total = secs.max(0.0) as u64;
    let days = total / 86_400;
    let hours = (total % 86_400) / 3_600;
    let mins = (total % 3_600) / 60;
    if days > 0 {
        format!("{}d {}h", days, hours)
    } else if hours > 0 {
        format!("{}h {}m", hours, mins)
    } else {
        format!("{}m", mins)
    }
}

pub(crate) fn parse_monitor_output(
    session_id: &str,
    raw: &str,
    prev: &mut PrevMonitorSample,
    now: Instant,
) -> SshMetricsEvent {
    let mut hostname = String::new();
    let mut cpu_pct = None;
    let mut mem_total_kb: Option<u64> = None;
    let mut mem_avail_kb: Option<u64> = None;
    let mut net_rx_mbps = None;
    let mut net_tx_mbps = None;
    let mut uptime = String::new();
    let mut users = String::new();
    let mut disks: Vec<SshDiskMetric> = Vec::new();

    let elapsed = prev
        .at
        .map(|t| now.saturating_duration_since(t).as_secs_f64())
        .filter(|&e| e >= 0.2);

    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(v) = trimmed.strip_prefix("HOST:") {
            hostname = v.trim().to_string();
        } else if let Some(v) = trimmed.strip_prefix("CPU:") {
            let nums: Vec<u64> = v
                .split_whitespace()
                .skip(1)
                .filter_map(|s| s.parse::<u64>().ok())
                .collect();
            if nums.len() >= 4 {
                let total: u64 = nums.iter().sum();
                let idle = nums[3] + nums.get(4).copied().unwrap_or(0);
                if let (Some(pt), Some(pi)) = (prev.cpu_total, prev.cpu_idle) {
                    let dt = total.saturating_sub(pt);
                    let di = idle.saturating_sub(pi);
                    if dt > 0 {
                        let used = dt.saturating_sub(di) as f64;
                        cpu_pct = Some(((used / dt as f64) * 100.0).clamp(0.0, 100.0) as f32);
                    }
                }
                prev.cpu_total = Some(total);
                prev.cpu_idle = Some(idle);
            }
        } else if let Some(v) = trimmed.strip_prefix("MEM:") {
            let mut parts = v.split_whitespace();
            let key = parts.next().unwrap_or("");
            let val = parts.next().and_then(|s| s.parse::<u64>().ok());
            if key == "MemTotal:" {
                mem_total_kb = val;
            } else if key == "MemAvailable:" {
                mem_avail_kb = val;
            }
        } else if let Some(v) = trimmed.strip_prefix("NET:") {
            let nums: Vec<u64> = v
                .split_whitespace()
                .filter_map(|s| s.parse::<u64>().ok())
                .collect();
            if nums.len() >= 2 {
                let (rx, tx) = (nums[0], nums[1]);
                if let (Some(prx), Some(ptx), Some(dt)) = (prev.net_rx, prev.net_tx, elapsed) {
                    let drx = rx.saturating_sub(prx) as f64;
                    let dtx = tx.saturating_sub(ptx) as f64;
                    net_rx_mbps = Some(((drx / dt) / (1024.0 * 1024.0)) as f32);
                    net_tx_mbps = Some(((dtx / dt) / (1024.0 * 1024.0)) as f32);
                }
                prev.net_rx = Some(rx);
                prev.net_tx = Some(tx);
            }
        } else if let Some(v) = trimmed.strip_prefix("UP:") {
            if let Ok(secs) = v.trim().parse::<f64>() {
                uptime = format_uptime(secs);
            }
        } else if let Some(v) = trimmed.strip_prefix("USR:") {
            users = v.trim().to_string();
        } else if let Some(v) = trimmed.strip_prefix("DSK:") {
            let mut parts = v.split_whitespace();
            let mount = parts.next().unwrap_or("").to_string();
            let pct_raw = parts.next().unwrap_or("").trim_end_matches('%');
            if !mount.is_empty() {
                if let Ok(pct) = pct_raw.parse::<u8>() {
                    if disks.len() < 6 {
                        disks.push(SshDiskMetric { mount, used_pct: pct });
                    }
                }
            }
        }
    }

    prev.at = Some(now);

    let (mem_used_gb, mem_total_gb) = match (mem_total_kb, mem_avail_kb) {
        (Some(tot), Some(avail)) => {
            let used = tot.saturating_sub(avail);
            (
                Some((used as f64 / (1024.0 * 1024.0)) as f32),
                Some((tot as f64 / (1024.0 * 1024.0)) as f32),
            )
        }
        (Some(tot), None) => (None, Some((tot as f64 / (1024.0 * 1024.0)) as f32)),
        _ => (None, None),
    };

    SshMetricsEvent {
        session_id: session_id.to_string(),
        hostname,
        cpu_pct,
        mem_used_gb,
        mem_total_gb,
        net_rx_mbps,
        net_tx_mbps,
        uptime,
        users,
        disks,
    }
}

fn join_remote_path(dir: &str, name: &str) -> String {
    let clean_dir = dir.trim_end_matches('/');
    if clean_dir.is_empty() {
        format!("/{}", name.trim_start_matches('/'))
    } else {
        format!("{}/{}", clean_dir, name.trim_start_matches('/'))
    }
}

fn unique_download_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{}", s))
        .unwrap_or_default();
    for i in 1..1000 {
        let p = dir.join(format!("{} ({}){}", stem, i, ext));
        if !p.exists() {
            return p;
        }
    }
    candidate
}

fn format_auth_failure_diagnostic(
    hop_prefix: Option<&str>,
    base_err: &str,
    server_banner: &Arc<std::sync::Mutex<Option<String>>>,
    allowed_methods: Option<&str>,
) -> String {
    let mut parts = vec![base_err.to_string()];
    if let Some(banner) = server_banner.lock().ok().and_then(|g| g.clone()) {
        if !banner.trim().is_empty() {
            parts.push(format!("[Server Banner: {}]", banner.trim()));
        }
    }
    if let Some(methods) = allowed_methods.filter(|s| !s.trim().is_empty()) {
        parts.push(format!("[Allowed auth methods: {}]", methods.trim()));
    }
    let body = parts.join(" ");
    match hop_prefix {
        Some(prefix) => format!("{}: {}", prefix, body),
        None => body,
    }
}

fn format_remaining_methods(res: &russh::client::AuthResult) -> Option<String> {
    match res {
        russh::client::AuthResult::Failure {
            remaining_methods, ..
        } => {
            let list: Vec<&str> = remaining_methods.iter().map(|m| m.into()).collect();
            if list.is_empty() {
                None
            } else {
                Some(list.join(", "))
            }
        }
        russh::client::AuthResult::Success => None,
    }
}

#[allow(clippy::too_many_arguments)]
async fn authenticate_ssh_handle(
    handle: &mut Handle<WorkbenchHandler>,
    host: &str,
    port: u16,
    label_hint: &str,
    username: &str,
    auth_mode: &str,
    key_path: Option<&str>,
    key_passphrase: Option<&str>,
    password: Option<&str>,
    identities_only: bool,
    server_banner: &Arc<std::sync::Mutex<Option<String>>>,
    hop_prefix: Option<&str>,
) -> Result<(), String> {
    let mut authenticated = false;
    let mut last_auth_err = String::new();
    let mut allowed_methods: Option<String> = None;
    let mode = auth_mode.trim().to_ascii_lowercase();
    let eff_mode = if mode.is_empty() { "auto" } else { mode.as_str() };

    if eff_mode == "key" || eff_mode == "auto" {
        let mut key_paths = Vec::new();
        let mut explicit_key_given = false;
        if let Some(kp) = key_path.map(str::trim).filter(|s| !s.is_empty()) {
            explicit_key_given = true;
            let p = expand_tilde(kp);
            if p.is_file() {
                key_paths.push(p);
            } else if eff_mode == "key" {
                let err = format_auth_failure_diagnostic(
                    hop_prefix,
                    &format!("Private key file not found: {}", kp),
                    server_banner,
                    None,
                );
                crate::diag_log::warn("ssh", format!("Key missing ({}:{}): {}", host, port, kp));
                return Err(err);
            }
        }
        if key_paths.is_empty() && !(identities_only && explicit_key_given) {
            let hint = get_ssh_config_hint(host, label_hint);
            for p in hint.identity_files {
                key_paths.push(PathBuf::from(p));
            }
        }

        let passphrase = key_passphrase.filter(|s| !s.is_empty());

        for kp in key_paths {
            match load_secret_key(&kp, passphrase) {
                Ok(key) => {
                    let alg = if key.algorithm().is_rsa() {
                        handle.best_supported_rsa_hash().await.ok().flatten().flatten()
                    } else {
                        None
                    };
                    let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), alg);
                    match handle.authenticate_publickey(username, key_with_alg).await {
                        Ok(res) if res.success() => {
                            authenticated = true;
                            break;
                        }
                        Ok(res) => {
                            if let Some(ms) = format_remaining_methods(&res) {
                                allowed_methods = Some(ms);
                            }
                            last_auth_err = format!("Key rejected by server: {}", kp.display());
                        }
                        Err(e) => {
                            last_auth_err = format!("Public key auth error: {}", e);
                        }
                    }
                }
                Err(e) => {
                    last_auth_err = format!("Failed to load key {}: {}", kp.display(), e);
                }
            }
        }
    }

    if !authenticated && (eff_mode == "password" || eff_mode == "auto") {
        if let Some(pwd) = password.filter(|s| !s.is_empty()) {
            match handle.authenticate_password(username, pwd).await {
                Ok(res) if res.success() => {
                    authenticated = true;
                }
                Ok(res) => {
                    if let Some(ms) = format_remaining_methods(&res) {
                        allowed_methods = Some(ms);
                    }
                    last_auth_err = "Password authentication rejected.".to_string();
                }
                Err(e) => {
                    last_auth_err = format!("Password auth error: {}", e);
                }
            }
        }
    }

    // For jump hops saved as password-only without an explicit password (or whose password was rejected),
    // try host-matched / local SSH keys before failing unless IdentitiesOnly is enabled.
    if !authenticated && hop_prefix.is_some() && eff_mode == "password" && !identities_only {
        let hint = get_ssh_config_hint(host, label_hint);
        let fallback_keys: Vec<PathBuf> = hint.identity_files.into_iter().map(PathBuf::from).collect();
        let passphrase = key_passphrase.filter(|s| !s.is_empty());
        let mut key_err = String::new();
        for kp in fallback_keys {
            match load_secret_key(&kp, passphrase) {
                Ok(key) => {
                    let alg = if key.algorithm().is_rsa() {
                        handle.best_supported_rsa_hash().await.ok().flatten().flatten()
                    } else {
                        None
                    };
                    let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), alg);
                    match handle.authenticate_publickey(username, key_with_alg).await {
                        Ok(res) if res.success() => {
                            authenticated = true;
                            break;
                        }
                        Ok(res) => {
                            if let Some(ms) = format_remaining_methods(&res) {
                                allowed_methods = Some(ms);
                            }
                            key_err = format!("Key rejected: {}", kp.display());
                        }
                        Err(e) => {
                            key_err = format!("Public key auth error: {}", e);
                        }
                    }
                }
                Err(e) => {
                    key_err = format!("Failed to load key {}: {}", kp.display(), e);
                }
            }
        }
        if !authenticated && !key_err.is_empty() {
            last_auth_err = if last_auth_err.is_empty() {
                format!("No password resolved; local key fallback failed ({})", key_err)
            } else {
                format!("{} Local key fallback failed ({})", last_auth_err, key_err)
            };
        }
    }

    if !authenticated {
        let base = if last_auth_err.is_empty() {
            "Authentication failed: provide a valid password or SSH private key.".to_string()
        } else {
            format!("Authentication failed: {}", last_auth_err)
        };
        let full = format_auth_failure_diagnostic(
            hop_prefix,
            &base,
            server_banner,
            allowed_methods.as_deref(),
        );
        crate::diag_log::warn(
            "ssh",
            format!("Auth failed ({}:{}): {}", host, port, full),
        );
        return Err(full);
    }
    Ok(())
}

impl SshManager {
    pub async fn connect(
        &self,
        app: AppHandle,
        req: SshConnectRequest,
    ) -> Result<SshConnectResponse, String> {
        let host = req.host.trim().to_string();
        let username = req.username.trim().to_string();
        if host.is_empty() || username.is_empty() || req.port == 0 {
            return Err("Host, port, and username are required.".to_string());
        }
        if req.jump_hops.len() > 5 {
            return Err("ProxyJump chain exceeds maximum supported depth (5 hops).".to_string());
        }

        let app_cfg = crate::config::load_config();
        let mut cfg = client::Config::default();
        cfg.nodelay = true;
        let keepalive_secs_opt = if app_cfg.ssh_keepalive_enabled {
            let secs = u64::from(app_cfg.ssh_keepalive_interval_sec.clamp(5, 300));
            cfg.keepalive_interval = Some(Duration::from_secs(secs));
            cfg.keepalive_max = 5;
            Some(secs)
        } else {
            cfg.keepalive_interval = None;
            None
        };
        let cfg_arc = Arc::new(cfg);

        // Establish optional native ProxyJump chain via `channel_open_direct_tcpip` -> `connect_stream`.
        let mut jump_handles: Vec<Arc<Handle<WorkbenchHandler>>> = Vec::new();
        for (idx, hop) in req.jump_hops.iter().enumerate() {
            let hop_host = hop.host.trim();
            let hop_port = if hop.port == 0 { 22 } else { hop.port };
            let hop_user = if hop.username.trim().is_empty() {
                username.as_str()
            } else {
                hop.username.trim()
            };
            if hop_host.is_empty() {
                return Err(format!("Jump hop #{} has an empty host.", idx + 1));
            }
            let eff_auth_label = if hop.auth_type.trim().is_empty() {
                "auto"
            } else {
                hop.auth_type.trim()
            };
            let hop_prefix = match hop
                .source_hint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(src) => format!(
                    "Jump hop #{} ({}@{}:{}, source={}, auth={})",
                    idx + 1,
                    hop_user,
                    hop_host,
                    hop_port,
                    src,
                    eff_auth_label
                ),
                None => format!(
                    "Jump hop #{} ({}@{}:{}, auth={})",
                    idx + 1,
                    hop_user,
                    hop_host,
                    hop_port,
                    eff_auth_label
                ),
            };
            let (hop_handler, _, hop_banner) = WorkbenchHandler::new();
            let mut hop_handle = if let Some(prev) = jump_handles.last() {
                let ch = tokio::time::timeout(
                    Duration::from_secs(12),
                    prev.channel_open_direct_tcpip(hop_host, u32::from(hop_port), "127.0.0.1", 0),
                )
                .await
                .map_err(|_| format!("{}: direct-tcpip channel timed out.", hop_prefix))?
                .map_err(|e| format!("{}: direct-tcpip failed: {}", hop_prefix, e))?;
                tokio::time::timeout(
                    Duration::from_secs(12),
                    client::connect_stream(cfg_arc.clone(), ch.into_stream(), hop_handler),
                )
                .await
                .map_err(|_| format!("{}: SSH handshake timed out.", hop_prefix))?
                .map_err(|e| format!("{}: SSH connect failed: {}", hop_prefix, e))?
            } else {
                let stream =
                    connect_tcp_with_keepalive(hop_host, hop_port, keepalive_secs_opt).await?;
                tokio::time::timeout(
                    Duration::from_secs(12),
                    client::connect_stream(cfg_arc.clone(), stream, hop_handler),
                )
                .await
                .map_err(|_| format!("{}: SSH handshake timed out.", hop_prefix))?
                .map_err(|e| format!("{}: SSH connect failed: {}", hop_prefix, e))?
            };

            authenticate_ssh_handle(
                &mut hop_handle,
                hop_host,
                hop_port,
                hop_host,
                hop_user,
                &hop.auth_type,
                hop.key_path.as_deref(),
                hop.key_passphrase.as_deref(),
                hop.password.as_deref(),
                hop.identities_only,
                &hop_banner,
                Some(&hop_prefix),
            )
            .await?;
            jump_handles.push(Arc::new(hop_handle));
        }

        let (handler, disconnect_reason, server_banner) = WorkbenchHandler::new();
        let mut handle = if let Some(last_jump) = jump_handles.last() {
            let ch = tokio::time::timeout(
                Duration::from_secs(12),
                last_jump.channel_open_direct_tcpip(&host, u32::from(req.port), "127.0.0.1", 0),
            )
            .await
            .map_err(|_| format!("ProxyJump to {}:{} timed out.", host, req.port))?
            .map_err(|e| format!("ProxyJump direct-tcpip to {}:{} failed: {}", host, req.port, e))?;
            tokio::time::timeout(
                Duration::from_secs(12),
                client::connect_stream(cfg_arc.clone(), ch.into_stream(), handler),
            )
            .await
            .map_err(|_| format!("SSH handshake to {}:{} via ProxyJump timed out.", host, req.port))?
            .map_err(|e| format!("SSH connect via ProxyJump failed: {}", e))?
        } else {
            let stream = connect_tcp_with_keepalive(&host, req.port, keepalive_secs_opt).await?;
            tokio::time::timeout(
                Duration::from_secs(12),
                client::connect_stream(cfg_arc.clone(), stream, handler),
            )
            .await
            .map_err(|_| format!("SSH handshake to {}:{} timed out.", host, req.port))?
            .map_err(|e| format!("SSH connect failed: {}", e))?
        };

        authenticate_ssh_handle(
            &mut handle,
            &host,
            req.port,
            req.label.as_deref().unwrap_or(""),
            &username,
            &req.auth_type,
            req.key_path.as_deref(),
            req.key_passphrase.as_deref(),
            req.password.as_deref(),
            req.identities_only,
            &server_banner,
            None,
        )
        .await?;

        let cols = req.cols.clamp(20, 400);
        let rows = req.rows.clamp(5, 200);
        let mut pty_channel = handle
            .channel_open_session()
            .await
            .map_err(|e| format!("Failed to open SSH shell channel: {}", e))?;
        pty_channel
            .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
            .await
            .map_err(|e| format!("PTY request failed: {}", e))?;
        match req
            .startup_shell
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "powershell" => {
                pty_channel
                    .exec(true, "powershell.exe -NoLogo")
                    .await
                    .map_err(|e| format!("Failed to start PowerShell: {}", e))?;
            }
            "pwsh" => {
                pty_channel
                    .exec(true, "pwsh.exe -NoLogo")
                    .await
                    .map_err(|e| format!("Failed to start PowerShell 7: {}", e))?;
            }
            "cmd" => {
                pty_channel
                    .exec(true, "cmd.exe")
                    .await
                    .map_err(|e| format!("Failed to start CMD: {}", e))?;
            }
            "bash" => {
                pty_channel
                    .exec(true, "bash -l")
                    .await
                    .map_err(|e| format!("Failed to start bash: {}", e))?;
            }
            "zsh" => {
                pty_channel
                    .exec(true, "zsh -l")
                    .await
                    .map_err(|e| format!("Failed to start zsh: {}", e))?;
            }
            "fish" => {
                pty_channel
                    .exec(true, "fish -l")
                    .await
                    .map_err(|e| format!("Failed to start fish: {}", e))?;
            }
            "sh" => {
                pty_channel
                    .exec(true, "sh")
                    .await
                    .map_err(|e| format!("Failed to start sh: {}", e))?;
            }
            _ => {
                pty_channel
                    .request_shell(true)
                    .await
                    .map_err(|e| format!("Shell request failed: {}", e))?;
            }
        }

        let handle = Arc::new(handle);

        // Attempt SFTP subsystem on the same authenticated SSH connection.
        let mut sftp_opt: Option<SftpSession> = None;
        let mut initial_cwd = "/".to_string();
        if let Ok(sftp_ch) = handle.channel_open_session().await {
            if sftp_ch.request_subsystem(true, "sftp").await.is_ok() {
                if let Ok(sftp) = SftpSession::new(sftp_ch.into_stream()).await {
                    if let Ok(cwd) = sftp.canonicalize(".").await {
                        initial_cwd = cwd.to_string();
                    }
                    sftp_opt = Some(sftp);
                }
            }
        }
        let sftp_ready = sftp_opt.is_some();

        let seq = self.next_id.fetch_add(1, Ordering::SeqCst);
        let session_id = format!("ssh-{}-{}", std::process::id(), seq);
        let (pty_tx, mut pty_rx) = mpsc::unbounded_channel::<PtyCmd>();
        let closed = Arc::new(AtomicBool::new(false));
        let sftp_arc = Arc::new(Mutex::new(sftp_opt));
        let tunnels_arc = Arc::new(Mutex::new(HashMap::new()));
        let ext_watches_arc = Arc::new(Mutex::new(HashMap::new()));

        let entry = Arc::new(SshSessionEntry {
            host: host.clone(),
            handle: handle.clone(),
            jump_handles: jump_handles.clone(),
            pty_tx,
            sftp: sftp_arc,
            closed: closed.clone(),
            tunnels: tunnels_arc,
            ext_watches: ext_watches_arc,
        });

        {
            let mut guard = self.sessions.lock().await;
            guard.insert(session_id.clone(), entry);
        }

        // Independent uplink keepalive task: sends SSH keepalive pings even when a TUI (e.g. htop)
        // streams continuous downlink output, preventing unilateral idle-timeout drops.
        if let Some(secs) = keepalive_secs_opt {
            let handle_ka = handle.clone();
            let jump_ka = jump_handles.clone();
            let closed_ka = closed.clone();
            let reason_ka = disconnect_reason.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(secs));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                ticker.tick().await; // skip immediate first tick
                let mut consecutive_failures = 0u32;
                let ping_timeout = Duration::from_secs(secs.clamp(10, 30));
                loop {
                    ticker.tick().await;
                    if closed_ka.load(Ordering::SeqCst) {
                        break;
                    }
                    for jh in &jump_ka {
                        let _ = tokio::time::timeout(Duration::from_secs(5), jh.send_ping()).await;
                    }
                    match tokio::time::timeout(ping_timeout, handle_ka.send_ping()).await {
                        Ok(Ok(())) => {
                            consecutive_failures = 0;
                        }
                        Ok(Err(_)) => {
                            break;
                        }
                        Err(_) => {
                            consecutive_failures += 1;
                            if consecutive_failures >= 3 {
                                if let Ok(mut guard) = reason_ka.lock() {
                                    if guard.is_none() {
                                        *guard = Some(
                                            "Keepalive ping timeout (no server reply).".to_string(),
                                        );
                                    }
                                }
                                let _ = handle_ka
                                    .disconnect(
                                        russh::Disconnect::ByApplication,
                                        "keepalive timeout",
                                        "en",
                                    )
                                    .await;
                                break;
                            }
                        }
                    }
                }
            });
        }

        // Spawn PTY I/O bridge task.
        let app_pty = app.clone();
        let sid_pty = session_id.clone();
        let host_pty = host.clone();
        let port_pty = req.port;
        let closed_pty = closed.clone();
        let reason_pty = disconnect_reason.clone();
        tokio::spawn(async move {
            let mut write_err: Option<String> = None;
            let mut user_closed = false;
            let mut eof_seen = false;
            loop {
                tokio::select! {
                    msg = pty_channel.wait() => {
                        match msg {
                            Some(ChannelMsg::Data { data }) => {
                                let _ = app_pty.emit("ssh-output", SshOutputEvent {
                                    session_id: sid_pty.clone(),
                                    data_b64: BASE64.encode(&data),
                                });
                            }
                            Some(ChannelMsg::ExtendedData { data, .. }) => {
                                let _ = app_pty.emit("ssh-output", SshOutputEvent {
                                    session_id: sid_pty.clone(),
                                    data_b64: BASE64.encode(&data),
                                });
                            }
                            Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) => {
                                eof_seen = true;
                                break;
                            }
                            None => {
                                break;
                            }
                            _ => {}
                        }
                    }
                    cmd = pty_rx.recv() => {
                        match cmd {
                            Some(PtyCmd::Write(bytes)) => {
                                if let Err(e) = pty_channel.data_bytes(bytes).await {
                                    write_err = Some(format!("Write error: {}", e));
                                    break;
                                }
                            }
                            Some(PtyCmd::Resize { cols, rows }) => {
                                let _ = pty_channel.window_change(cols, rows, 0, 0).await;
                            }
                            Some(PtyCmd::Close) | None => {
                                let _ = pty_channel.close().await;
                                user_closed = true;
                                break;
                            }
                        }
                    }
                }
            }
            let reason = if user_closed {
                "Disconnected by user.".to_string()
            } else if let Some(we) = write_err {
                we
            } else {
                let mut captured = reason_pty.lock().ok().and_then(|g| g.clone());
                if captured.is_none() && !eof_seen {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    captured = reason_pty.lock().ok().and_then(|g| g.clone());
                }
                if let Some(r) = captured {
                    r
                } else if eof_seen {
                    "Remote shell exited (EOF).".to_string()
                } else {
                    "Connection lost unexpectedly.".to_string()
                }
            };
            closed_pty.store(true, Ordering::SeqCst);
            if !user_closed {
                crate::diag_log::warn(
                    "ssh",
                    format!("Session closed ({}:{}): {}", host_pty, port_pty, reason),
                );
            }
            let _ = app_pty.emit(
                "ssh-closed",
                SshClosedEvent {
                    session_id: sid_pty,
                    reason,
                },
            );
        });

        // Spawn one-shot cross-platform display presence check (Linux DRM / macOS system_profiler / Windows WMI).
        let app_drm = app.clone();
        let sid_drm = session_id.clone();
        let host_drm = host.clone();
        let label_drm = req.label.clone();
        let handle_drm = handle.clone();
        tokio::spawn(async move {
            if let Some((headless, detail)) =
                probe_remote_display_over_handle(&handle_drm, None).await
            {
                crate::diag_log::info(
                    "ssh",
                    format!(
                        "Display probe ({}): headless={} detail={}",
                        host_drm,
                        headless,
                        detail.as_deref().unwrap_or("-")
                    ),
                );
                let _ = app_drm.emit(
                    "ssh-display-state",
                    SshDisplayStateEvent {
                        session_id: sid_drm,
                        host: host_drm,
                        label: label_drm,
                        headless,
                        detail,
                    },
                );
            }
        });

        // Spawn lightweight background Linux resource monitor task.
        let app_mon = app.clone();
        let sid_mon = session_id.clone();
        let handle_mon = handle.clone();
        let closed_mon = closed.clone();
        tokio::spawn(async move {
            let mut prev = PrevMonitorSample::default();
            loop {
                if closed_mon.load(Ordering::SeqCst) {
                    break;
                }
                if let Ok(mut ch) = handle_mon.channel_open_session().await {
                    if ch.exec(true, MONITOR_SCRIPT).await.is_ok() {
                        let mut buf = Vec::new();
                        let read_res = tokio::time::timeout(Duration::from_secs(4), async {
                            while let Some(msg) = ch.wait().await {
                                match msg {
                                    ChannelMsg::Data { data } => buf.extend_from_slice(&data),
                                    ChannelMsg::Eof | ChannelMsg::Close => break,
                                    _ => {}
                                }
                            }
                        })
                        .await;
                        if read_res.is_ok() && !buf.is_empty() {
                            let raw = String::from_utf8_lossy(&buf);
                            let metrics =
                                parse_monitor_output(&sid_mon, &raw, &mut prev, Instant::now());
                            if !metrics.hostname.is_empty()
                                || metrics.mem_total_gb.is_some()
                                || !metrics.disks.is_empty()
                            {
                                let _ = app_mon.emit("ssh-metrics", metrics);
                            }
                        }
                    }
                }
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        });

        Ok(SshConnectResponse {
            session_id,
            host,
            port: req.port,
            username,
            sftp_ready,
            initial_cwd,
        })
    }

    /// Short-lived silent SSH probe that inspects display presence on Linux, macOS, or Windows.
    pub async fn probe_display_once(
        &self,
        req: SshDisplayProbeRequest,
        resolved_pass: Option<String>,
        resolved_key: Option<(String, Option<String>)>,
    ) -> SshDisplayProbeResult {
        let host = req.host.trim().to_string();
        let username = req.username.trim().to_string();
        if host.is_empty() || username.is_empty() || req.port == 0 {
            return SshDisplayProbeResult {
                state: "unknown".to_string(),
                detail: Some("Missing SSH host or username.".to_string()),
            };
        }

        let cfg = client::Config::default();
        let addr = (host.as_str(), req.port);
        let (probe_handler, _, _) = WorkbenchHandler::new();
        let Ok(Ok(mut handle)) = tokio::time::timeout(
            Duration::from_secs(5),
            client::connect(Arc::new(cfg), addr, probe_handler),
        )
        .await
        else {
            return SshDisplayProbeResult {
                state: "unknown".to_string(),
                detail: Some("SSH connect failed or timed out.".to_string()),
            };
        };

        let mut authenticated = false;
        let mut key_candidates: Vec<(PathBuf, Option<String>)> = Vec::new();
        if let Some((kp, pp)) = resolved_key {
            let p = expand_tilde(&kp);
            if p.is_file() {
                key_candidates.push((p, pp));
            }
        }
        if let Some(ref kp) = req.key_path {
            let p = expand_tilde(kp);
            if p.is_file() && !key_candidates.iter().any(|(x, _)| x == &p) {
                key_candidates.push((p, None));
            }
        }
        for kp in list_local_ssh_keys() {
            let p = PathBuf::from(kp);
            if p.is_file() && !key_candidates.iter().any(|(x, _)| x == &p) {
                key_candidates.push((p, None));
            }
        }

        for (key_path, pp) in key_candidates {
            let pass_opt = pp.as_deref().filter(|s| !s.is_empty());
            if let Ok(key) = load_secret_key(&key_path, pass_opt) {
                let alg = if key.algorithm().is_rsa() {
                    handle.best_supported_rsa_hash().await.ok().flatten().flatten()
                } else {
                    None
                };
                let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), alg);
                if let Ok(res) = handle.authenticate_publickey(&username, key_with_alg).await {
                    if res.success() {
                        authenticated = true;
                        break;
                    }
                }
            }
        }

        if !authenticated {
            if let Some(ref pwd) = resolved_pass {
                if !pwd.is_empty() {
                    if let Ok(res) = handle.authenticate_password(&username, pwd).await {
                        if res.success() {
                            authenticated = true;
                        }
                    }
                }
            }
        }

        if !authenticated {
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "probe-auth-failed", "en")
                .await;
            return SshDisplayProbeResult {
                state: "unknown".to_string(),
                detail: Some("Silent SSH auth unavailable.".to_string()),
            };
        }

        let handle = Arc::new(handle);
        let probed = probe_remote_display_over_handle(&handle, req.os_hint.as_deref()).await;
        let _ = handle
            .disconnect(russh::Disconnect::ByApplication, "probe-done", "en")
            .await;

        match probed {
            Some((true, detail)) => {
                crate::diag_log::info(
                    "ssh",
                    format!(
                        "Silent display probe ({}): headless detail={}",
                        host,
                        detail.as_deref().unwrap_or("-")
                    ),
                );
                SshDisplayProbeResult {
                    state: "headless".to_string(),
                    detail,
                }
            }
            Some((false, detail)) => {
                crate::diag_log::info(
                    "ssh",
                    format!(
                        "Silent display probe ({}): connected detail={}",
                        host,
                        detail.as_deref().unwrap_or("-")
                    ),
                );
                SshDisplayProbeResult {
                    state: "connected".to_string(),
                    detail,
                }
            }
            None => SshDisplayProbeResult {
                state: "unknown".to_string(),
                detail: Some("none".to_string()),
            },
        }
    }

    async fn get_entry(&self, session_id: &str) -> Result<Arc<SshSessionEntry>, String> {
        let guard = self.sessions.lock().await;
        guard
            .get(session_id)
            .cloned()
            .ok_or_else(|| format!("SSH session not found: {}", session_id))
    }

    pub async fn write(&self, session_id: &str, data: String) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        entry
            .pty_tx
            .send(PtyCmd::Write(data.into_bytes()))
            .map_err(|_| "SSH session is already closed.".to_string())
    }

    pub async fn write_bytes(&self, session_id: &str, data: Vec<u8>) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        entry
            .pty_tx
            .send(PtyCmd::Write(data))
            .map_err(|_| "SSH session is already closed.".to_string())
    }

    pub async fn resize(&self, session_id: &str, cols: u32, rows: u32) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        entry
            .pty_tx
            .send(PtyCmd::Resize {
                cols: cols.clamp(20, 400),
                rows: rows.clamp(5, 200),
            })
            .map_err(|_| "SSH session is already closed.".to_string())
    }

    pub async fn disconnect(&self, session_id: &str) -> Result<(), String> {
        let entry = {
            let mut guard = self.sessions.lock().await;
            guard.remove(session_id)
        };
        if let Some(e) = entry {
            e.closed.store(true, Ordering::SeqCst);
            let tunnels: Vec<TunnelEntry> = {
                let mut tg = e.tunnels.lock().await;
                tg.drain().map(|(_, t)| t).collect()
            };
            for t in tunnels {
                t.stop.store(true, Ordering::SeqCst);
                t.task.abort();
            }
            let watches: Vec<ExternalWatchEntry> = {
                let mut wg = e.ext_watches.lock().await;
                wg.drain().map(|(_, w)| w).collect()
            };
            for w in watches {
                w.stop.store(true, Ordering::SeqCst);
                w.task.abort();
                let _ = fs::remove_file(&w.temp_path);
            }
            let _ = fs::remove_dir_all(std::env::temp_dir().join("rdts_edit").join(session_id));
            let _ = e.pty_tx.send(PtyCmd::Close);
            let _ = e
                .handle
                .disconnect(russh::Disconnect::ByApplication, "Closed", "en")
                .await;
            for jh in e.jump_handles.iter().rev() {
                let _ = jh
                    .disconnect(russh::Disconnect::ByApplication, "Closed", "en")
                    .await;
            }
        }
        Ok(())
    }

    pub async fn disconnect_all(&self) {
        let entries: Vec<(String, Arc<SshSessionEntry>)> = {
            let mut guard = self.sessions.lock().await;
            guard.drain().collect()
        };
        for (sid, e) in entries {
            e.closed.store(true, Ordering::SeqCst);
            let tunnels: Vec<TunnelEntry> = {
                let mut tg = e.tunnels.lock().await;
                tg.drain().map(|(_, t)| t).collect()
            };
            for t in tunnels {
                t.stop.store(true, Ordering::SeqCst);
                t.task.abort();
            }
            let watches: Vec<ExternalWatchEntry> = {
                let mut wg = e.ext_watches.lock().await;
                wg.drain().map(|(_, w)| w).collect()
            };
            for w in watches {
                w.stop.store(true, Ordering::SeqCst);
                w.task.abort();
                let _ = fs::remove_file(&w.temp_path);
            }
            let _ = fs::remove_dir_all(std::env::temp_dir().join("rdts_edit").join(&sid));
            let _ = e.pty_tx.send(PtyCmd::Close);
            let _ = e
                .handle
                .disconnect(russh::Disconnect::ByApplication, "App exit", "en")
                .await;
            for jh in e.jump_handles.iter().rev() {
                let _ = jh
                    .disconnect(russh::Disconnect::ByApplication, "App exit", "en")
                    .await;
            }
        }
    }

    pub async fn add_tunnel(
        &self,
        session_id: &str,
        local_port: u16,
        remote_host: String,
        remote_port: u16,
        label: Option<String>,
    ) -> Result<SshTunnelInfo, String> {
        if local_port == 0 || remote_port == 0 {
            return Err("Local and remote ports must be between 1 and 65535.".to_string());
        }
        let remote_host = if remote_host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            remote_host.trim().to_string()
        };
        let entry = self.get_entry(session_id).await?;
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", local_port))
            .await
            .map_err(|e| format!("Failed to bind 127.0.0.1:{}: {}", local_port, e))?;
        let actual_local = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(local_port);

        let seq = self.next_id.fetch_add(1, Ordering::SeqCst);
        let tunnel_id = format!("tun-{}-{}", std::process::id(), seq);
        let info = SshTunnelInfo {
            tunnel_id: tunnel_id.clone(),
            session_id: session_id.to_string(),
            local_port: actual_local,
            remote_host: remote_host.clone(),
            remote_port,
            label: label
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("{}:{}", remote_host, remote_port)),
        };

        let stop = Arc::new(AtomicBool::new(false));
        let stop_loop = stop.clone();
        let closed_loop = entry.closed.clone();
        let handle_loop = entry.handle.clone();
        let rhost_loop = remote_host.clone();
        let task = tokio::spawn(async move {
            loop {
                if stop_loop.load(Ordering::SeqCst) || closed_loop.load(Ordering::SeqCst) {
                    break;
                }
                let accept_res = listener.accept().await;
                let Ok((mut tcp, peer)) = accept_res else {
                    break;
                };
                if stop_loop.load(Ordering::SeqCst) || closed_loop.load(Ordering::SeqCst) {
                    break;
                }
                let h = handle_loop.clone();
                let rh = rhost_loop.clone();
                let originator_port = peer.port() as u32;
                tokio::spawn(async move {
                    if let Ok(ch) = h
                        .channel_open_direct_tcpip(&rh, remote_port as u32, "127.0.0.1", originator_port)
                        .await
                    {
                        let mut stream = ch.into_stream();
                        let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
                    }
                });
            }
        });

        let mut tg = entry.tunnels.lock().await;
        tg.insert(
            tunnel_id,
            TunnelEntry {
                info: info.clone(),
                stop,
                task,
            },
        );
        Ok(info)
    }

    pub async fn list_tunnels(&self, session_id: Option<&str>) -> Vec<SshTunnelInfo> {
        let entries: Vec<Arc<SshSessionEntry>> = {
            let guard = self.sessions.lock().await;
            if let Some(sid) = session_id.filter(|s| !s.trim().is_empty()) {
                guard.get(sid).cloned().into_iter().collect()
            } else {
                guard.values().cloned().collect()
            }
        };
        let mut out = Vec::new();
        for e in entries {
            let tg = e.tunnels.lock().await;
            for t in tg.values() {
                out.push(t.info.clone());
            }
        }
        out.sort_by_key(|t| t.local_port);
        out
    }

    pub async fn remove_tunnel(&self, tunnel_id: &str) -> Result<(), String> {
        let entries: Vec<Arc<SshSessionEntry>> = {
            let guard = self.sessions.lock().await;
            guard.values().cloned().collect()
        };
        for e in entries {
            let removed = {
                let mut tg = e.tunnels.lock().await;
                tg.remove(tunnel_id)
            };
            if let Some(t) = removed {
                t.stop.store(true, Ordering::SeqCst);
                t.task.abort();
                return Ok(());
            }
        }
        Err("Tunnel not found.".to_string())
    }

    pub async fn sftp_list_dir(
        &self,
        session_id: &str,
        path: &str,
    ) -> Result<SftpListResult, String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable on this session.".to_string())?;

        let target = if path.trim().is_empty() { "." } else { path.trim() };
        let cwd = sftp
            .canonicalize(target)
            .await
            .map(|s| s.to_string())
            .unwrap_or_else(|_| target.to_string());
        let read_dir = sftp
            .read_dir(&cwd)
            .await
            .map_err(|e| format!("Failed to list {}: {}", cwd, e))?;

        let mut entries = Vec::new();
        for item in read_dir {
            let meta = item.metadata();
            let name = item.file_name().to_string();
            let full_path = join_remote_path(&cwd, &name);
            entries.push(SftpEntry {
                name,
                path: full_path,
                is_dir: meta.is_dir(),
                is_symlink: meta.is_symlink(),
                size: meta.size.unwrap_or(0),
                mtime: meta.mtime,
                permissions: meta.permissions,
            });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
        Ok(SftpListResult { cwd, entries })
    }

    pub async fn sftp_mkdir(&self, session_id: &str, path: &str) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        sftp.create_dir(path)
            .await
            .map_err(|e| format!("Failed to create directory: {}", e))
    }

    pub async fn sftp_delete(
        &self,
        session_id: &str,
        path: &str,
        is_dir: bool,
    ) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        if is_dir {
            sftp.remove_dir(path)
                .await
                .map_err(|e| format!("Failed to remove directory: {}", e))
        } else {
            sftp.remove_file(path)
                .await
                .map_err(|e| format!("Failed to remove file: {}", e))
        }
    }

    pub async fn sftp_rename(
        &self,
        session_id: &str,
        old_path: &str,
        new_path: &str,
    ) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        sftp.rename(old_path, new_path)
            .await
            .map_err(|e| format!("Failed to rename: {}", e))
    }

    fn emit_simple_transfer(
        app: &AppHandle,
        id: &str,
        session_id: &str,
        direction: &str,
        filename: &str,
        local_path: &str,
        remote_path: &str,
        is_dir: bool,
        transferred_bytes: u64,
        total_bytes: u64,
        speed_bps: f64,
        status: &str,
        error: Option<String>,
    ) {
        let _ = app.emit(
            "transfer-progress",
            TransferProgressEvent {
                id: id.to_string(),
                session_id: session_id.to_string(),
                direction: direction.to_string(),
                filename: filename.to_string(),
                local_path: local_path.to_string(),
                remote_path: remote_path.to_string(),
                is_dir,
                transferred_bytes,
                total_bytes,
                speed_bps,
                status: status.to_string(),
                error,
            },
        );
    }

    pub async fn sftp_upload_file(
        &self,
        app: &AppHandle,
        session_id: &str,
        remote_dir: &str,
        filename: &str,
        data_b64: &str,
    ) -> Result<String, String> {
        let bytes = BASE64
            .decode(data_b64)
            .map_err(|e| format!("Invalid upload payload: {}", e))?;
        let safe_name = Path::new(filename)
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Invalid filename.".to_string())?;
        let remote_path = join_remote_path(remote_dir, safe_name);
        let total = bytes.len() as u64;
        let xfer_id = format!(
            "sftp-up-{}-{}",
            std::process::id(),
            self.next_id.fetch_add(1, Ordering::SeqCst)
        );
        let started = Instant::now();
        Self::emit_simple_transfer(
            app,
            &xfer_id,
            session_id,
            "upload",
            safe_name,
            safe_name,
            &remote_path,
            false,
            0,
            total,
            0.0,
            "running",
            None,
        );

        let entry = match self.get_entry(session_id).await {
            Ok(e) => e,
            Err(err) => {
                Self::emit_simple_transfer(
                    app,
                    &xfer_id,
                    session_id,
                    "upload",
                    safe_name,
                    safe_name,
                    &remote_path,
                    false,
                    0,
                    total,
                    0.0,
                    "error",
                    Some(err.clone()),
                );
                return Err(err);
            }
        };
        let guard = entry.sftp.lock().await;
        let Some(sftp) = guard.as_ref() else {
            let err = "SFTP subsystem is unavailable.".to_string();
            Self::emit_simple_transfer(
                app,
                &xfer_id,
                session_id,
                "upload",
                safe_name,
                safe_name,
                &remote_path,
                false,
                0,
                total,
                0.0,
                "error",
                Some(err.clone()),
            );
            return Err(err);
        };
        if let Err(e) = sftp.write(&remote_path, &bytes).await {
            let err = format!("Upload failed: {}", e);
            Self::emit_simple_transfer(
                app,
                &xfer_id,
                session_id,
                "upload",
                safe_name,
                safe_name,
                &remote_path,
                false,
                0,
                total,
                0.0,
                "error",
                Some(err.clone()),
            );
            return Err(err);
        }
        let elapsed = started.elapsed().as_secs_f64().max(0.001);
        Self::emit_simple_transfer(
            app,
            &xfer_id,
            session_id,
            "upload",
            safe_name,
            safe_name,
            &remote_path,
            false,
            total,
            total,
            (total as f64) / elapsed,
            "done",
            None,
        );
        Ok(remote_path)
    }

    pub async fn sftp_download_file(
        &self,
        app: &AppHandle,
        session_id: &str,
        remote_path: &str,
    ) -> Result<String, String> {
        self.sftp_download_file_to(app, session_id, remote_path, None)
            .await
    }

    pub async fn sftp_download_file_to(
        &self,
        app: &AppHandle,
        session_id: &str,
        remote_path: &str,
        target_dir: Option<&str>,
    ) -> Result<String, String> {
        let filename = remote_path
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("download.bin");
        let download_dir = match target_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Some(d) => PathBuf::from(d),
            None => dirs::download_dir()
                .or_else(dirs::home_dir)
                .unwrap_or_else(std::env::temp_dir),
        };
        let xfer_id = format!(
            "sftp-dl-{}-{}",
            std::process::id(),
            self.next_id.fetch_add(1, Ordering::SeqCst)
        );
        let started = Instant::now();
        Self::emit_simple_transfer(
            app,
            &xfer_id,
            session_id,
            "download",
            filename,
            &download_dir.to_string_lossy(),
            remote_path,
            false,
            0,
            0,
            0.0,
            "running",
            None,
        );

        let entry = match self.get_entry(session_id).await {
            Ok(e) => e,
            Err(err) => {
                Self::emit_simple_transfer(
                    app,
                    &xfer_id,
                    session_id,
                    "download",
                    filename,
                    &download_dir.to_string_lossy(),
                    remote_path,
                    false,
                    0,
                    0,
                    0.0,
                    "error",
                    Some(err.clone()),
                );
                return Err(err);
            }
        };
        let bytes = {
            let guard = entry.sftp.lock().await;
            let Some(sftp) = guard.as_ref() else {
                let err = "SFTP subsystem is unavailable.".to_string();
                Self::emit_simple_transfer(
                    app,
                    &xfer_id,
                    session_id,
                    "download",
                    filename,
                    &download_dir.to_string_lossy(),
                    remote_path,
                    false,
                    0,
                    0,
                    0.0,
                    "error",
                    Some(err.clone()),
                );
                return Err(err);
            };
            match sftp.read(remote_path).await {
                Ok(b) => b,
                Err(e) => {
                    let err = format!("Download failed: {}", e);
                    Self::emit_simple_transfer(
                        app,
                        &xfer_id,
                        session_id,
                        "download",
                        filename,
                        &download_dir.to_string_lossy(),
                        remote_path,
                        false,
                        0,
                        0,
                        0.0,
                        "error",
                        Some(err.clone()),
                    );
                    return Err(err);
                }
            }
        };

        if let Err(e) = fs::create_dir_all(&download_dir) {
            let err = format!("Failed to create download folder: {}", e);
            Self::emit_simple_transfer(
                app,
                &xfer_id,
                session_id,
                "download",
                filename,
                &download_dir.to_string_lossy(),
                remote_path,
                false,
                0,
                bytes.len() as u64,
                0.0,
                "error",
                Some(err.clone()),
            );
            return Err(err);
        }
        let dest = unique_download_path(&download_dir, filename);
        let dest_str = dest.to_string_lossy().to_string();
        let total = bytes.len() as u64;
        if let Err(e) = fs::write(&dest, bytes) {
            let err = format!("Failed to save downloaded file: {}", e);
            Self::emit_simple_transfer(
                app,
                &xfer_id,
                session_id,
                "download",
                filename,
                &dest_str,
                remote_path,
                false,
                0,
                total,
                0.0,
                "error",
                Some(err.clone()),
            );
            return Err(err);
        }
        let elapsed = started.elapsed().as_secs_f64().max(0.001);
        Self::emit_simple_transfer(
            app,
            &xfer_id,
            session_id,
            "download",
            filename,
            &dest_str,
            remote_path,
            false,
            total,
            total,
            (total as f64) / elapsed,
            "done",
            None,
        );
        Ok(dest_str)
    }

    pub async fn sftp_exists(&self, session_id: &str, path: &str) -> Result<bool, String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        sftp.try_exists(path)
            .await
            .map_err(|e| format!("Failed to check remote path: {}", e))
    }

    pub async fn sftp_stat(
        &self,
        session_id: &str,
        path: &str,
    ) -> Result<SftpEntryDetails, String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        let meta = sftp
            .symlink_metadata(path)
            .await
            .map_err(|e| format!("Failed to read metadata: {}", e))?;
        let link_target = if meta.is_symlink() {
            sftp.read_link(path).await.ok().map(|s| s.to_string())
        } else {
            None
        };
        let name = path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("/")
            .to_string();
        Ok(SftpEntryDetails {
            name,
            path: path.to_string(),
            is_dir: meta.is_dir(),
            is_symlink: meta.is_symlink(),
            size: meta.size.unwrap_or(0),
            uid: meta.uid,
            gid: meta.gid,
            mtime: meta.mtime,
            permissions: meta.permissions,
            link_target,
        })
    }

    pub async fn sftp_chmod(
        &self,
        session_id: &str,
        path: &str,
        mode: u32,
    ) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        let mut attrs = russh_sftp::protocol::FileAttributes::empty();
        attrs.permissions = Some(mode & 0o7777);
        sftp.set_metadata(path, attrs)
            .await
            .map_err(|e| format!("Failed to update permissions: {}", e))
    }

    pub async fn sftp_read_text(&self, session_id: &str, path: &str) -> Result<String, String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        let meta = sftp
            .metadata(path)
            .await
            .map_err(|e| format!("Failed to inspect file: {}", e))?;
        const MAX_PREVIEW_BYTES: u64 = 2 * 1024 * 1024;
        if meta.size.unwrap_or(0) > MAX_PREVIEW_BYTES {
            return Err("File is larger than 2 MB. Please download it or use an external editor.".to_string());
        }
        let bytes = sftp
            .read(path)
            .await
            .map_err(|e| format!("Failed to read file: {}", e))?;
        decode_preview_text(&bytes)
    }

    pub async fn sftp_write_text(
        &self,
        session_id: &str,
        path: &str,
        content: &str,
    ) -> Result<(), String> {
        let entry = self.get_entry(session_id).await?;
        let guard = entry.sftp.lock().await;
        let sftp = guard
            .as_ref()
            .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
        sftp.write(path, content.as_bytes())
            .await
            .map_err(|e| format!("Failed to save file: {}", e))
    }

    pub async fn sftp_open_external_edit(
        &self,
        app: AppHandle,
        session_id: &str,
        remote_path: &str,
        editor_preset: &str,
        editor_path: &str,
    ) -> Result<SftpExternalWatchInfo, String> {
        let entry = self.get_entry(session_id).await?;
        let bytes = {
            let guard = entry.sftp.lock().await;
            let sftp = guard
                .as_ref()
                .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
            sftp.read(remote_path)
                .await
                .map_err(|e| format!("Failed to download remote file for editing: {}", e))?
        };

        let raw_name = remote_path
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("remote_file.txt");
        let safe_name = sanitize_temp_filename(raw_name);
        let seq = self.next_id.fetch_add(1, Ordering::SeqCst);
        let session_dir = std::env::temp_dir().join("rdts_edit").join(session_id);
        fs::create_dir_all(&session_dir)
            .map_err(|e| format!("Failed to create temp directory: {}", e))?;
        let temp_path = session_dir.join(format!("{}_{}", seq, safe_name));
        fs::write(&temp_path, &bytes)
            .map_err(|e| format!("Failed to write temp file: {}", e))?;

        let init_hash = sha256_bytes(&bytes);
        let init_meta = fs::metadata(&temp_path).ok();
        let init_mtime = init_meta.as_ref().and_then(|m| m.modified().ok());
        let init_len = init_meta.as_ref().map(|m| m.len()).unwrap_or(bytes.len() as u64);

        if let Err(err) = spawn_external_editor(&temp_path, editor_preset, editor_path) {
            let _ = fs::remove_file(&temp_path);
            return Err(err);
        }

        let watch_id = format!("ext-{}-{}", std::process::id(), seq);
        let last_hash = Arc::new(Mutex::new(init_hash));
        let stop = Arc::new(AtomicBool::new(false));

        let watch_id_loop = watch_id.clone();
        let sid_loop = session_id.to_string();
        let host_loop = entry.host.clone();
        let rpath_loop = remote_path.to_string();
        let tpath_loop = temp_path.clone();
        let fname_loop = raw_name.to_string();
        let last_hash_loop = last_hash.clone();
        let stop_loop = stop.clone();
        let closed_loop = entry.closed.clone();

        let task = tokio::spawn(async move {
            let mut last_mtime = init_mtime;
            let mut last_len = init_len;
            let mut last_emitted_hash = init_hash;
            loop {
                tokio::time::sleep(Duration::from_millis(800)).await;
                if stop_loop.load(Ordering::SeqCst) || closed_loop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(meta) = fs::metadata(&tpath_loop) else {
                    break;
                };
                let cur_mtime = meta.modified().ok();
                let cur_len = meta.len();
                if cur_mtime == last_mtime && cur_len == last_len {
                    continue;
                }
                // Wait briefly for editors that truncate-then-write.
                tokio::time::sleep(Duration::from_millis(120)).await;
                if stop_loop.load(Ordering::SeqCst) || closed_loop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(cur_bytes) = fs::read(&tpath_loop) else {
                    continue;
                };
                if let Ok(meta2) = fs::metadata(&tpath_loop) {
                    last_mtime = meta2.modified().ok();
                    last_len = meta2.len();
                } else {
                    last_mtime = cur_mtime;
                    last_len = cur_len;
                }
                let cur_hash = sha256_bytes(&cur_bytes);
                let saved_hash = *last_hash_loop.lock().await;
                if cur_hash == saved_hash {
                    last_emitted_hash = cur_hash;
                    continue;
                }
                if cur_hash != last_emitted_hash {
                    last_emitted_hash = cur_hash;
                    let _ = app.emit(
                        "sftp-external-modified",
                        SftpExternalModifiedEvent {
                            watch_id: watch_id_loop.clone(),
                            session_id: sid_loop.clone(),
                            host: host_loop.clone(),
                            remote_path: rpath_loop.clone(),
                            temp_path: tpath_loop.to_string_lossy().to_string(),
                            filename: fname_loop.clone(),
                        },
                    );
                }
            }
        });

        let info = SftpExternalWatchInfo {
            watch_id: watch_id.clone(),
            session_id: session_id.to_string(),
            remote_path: remote_path.to_string(),
            temp_path: temp_path.to_string_lossy().to_string(),
            filename: raw_name.to_string(),
        };
        let mut wg = entry.ext_watches.lock().await;
        wg.insert(
            watch_id,
            ExternalWatchEntry {
                temp_path,
                last_hash,
                stop,
                task,
            },
        );
        Ok(info)
    }

    pub async fn sftp_upload_external_edit(
        &self,
        session_id: &str,
        watch_id: &str,
        remote_path: &str,
        temp_path: &str,
    ) -> Result<(), String> {
        let bytes = fs::read(temp_path)
            .map_err(|e| format!("Failed to read modified temp file: {}", e))?;
        let new_hash = sha256_bytes(&bytes);
        let entry = self.get_entry(session_id).await?;
        {
            let guard = entry.sftp.lock().await;
            let sftp = guard
                .as_ref()
                .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
            sftp.write(remote_path, &bytes)
                .await
                .map_err(|e| format!("Failed to upload modified file: {}", e))?;
        }
        let wg = entry.ext_watches.lock().await;
        if let Some(w) = wg.get(watch_id) {
            let mut lh = w.last_hash.lock().await;
            *lh = new_hash;
        }
        Ok(())
    }

    pub async fn sftp_stop_external_watch(&self, watch_id: &str) -> Result<(), String> {
        let entries: Vec<Arc<SshSessionEntry>> = {
            let guard = self.sessions.lock().await;
            guard.values().cloned().collect()
        };
        for e in entries {
            let removed = {
                let mut wg = e.ext_watches.lock().await;
                wg.remove(watch_id)
            };
            if let Some(w) = removed {
                w.stop.store(true, Ordering::SeqCst);
                w.task.abort();
                let _ = fs::remove_file(&w.temp_path);
                return Ok(());
            }
        }
        Ok(())
    }

    pub async fn sftp_download_entry(
        &self,
        app: &AppHandle,
        session_id: &str,
        remote_path: &str,
        is_dir: bool,
        target_dir: Option<&str>,
    ) -> Result<String, String> {
        if !is_dir {
            return self
                .sftp_download_file_to(app, session_id, remote_path, target_dir)
                .await;
        }
        let folder_name = remote_path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("remote-folder");
        let download_dir = match target_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Some(d) => PathBuf::from(d),
            None => dirs::download_dir()
                .or_else(dirs::home_dir)
                .unwrap_or_else(std::env::temp_dir),
        };
        fs::create_dir_all(&download_dir)
            .map_err(|e| format!("Failed to create download folder: {}", e))?;
        let dest_root = unique_download_path(&download_dir, folder_name);
        let dest_root_str = dest_root.to_string_lossy().to_string();
        fs::create_dir_all(&dest_root)
            .map_err(|e| format!("Failed to create local folder: {}", e))?;

        let xfer_id = format!(
            "sftp-dir-{}-{}",
            std::process::id(),
            self.next_id.fetch_add(1, Ordering::SeqCst)
        );
        let started = Instant::now();
        let mut last_emit = Instant::now();
        let mut transferred: u64 = 0;
        Self::emit_simple_transfer(
            app,
            &xfer_id,
            session_id,
            "download",
            folder_name,
            &dest_root_str,
            remote_path,
            true,
            0,
            0,
            0.0,
            "running",
            None,
        );

        let entry = match self.get_entry(session_id).await {
            Ok(e) => e,
            Err(err) => {
                Self::emit_simple_transfer(
                    app,
                    &xfer_id,
                    session_id,
                    "download",
                    folder_name,
                    &dest_root_str,
                    remote_path,
                    true,
                    0,
                    0,
                    0.0,
                    "error",
                    Some(err.clone()),
                );
                return Err(err);
            }
        };
        let guard = entry.sftp.lock().await;
        let Some(sftp) = guard.as_ref() else {
            let err = "SFTP subsystem is unavailable.".to_string();
            Self::emit_simple_transfer(
                app,
                &xfer_id,
                session_id,
                "download",
                folder_name,
                &dest_root_str,
                remote_path,
                true,
                0,
                0,
                0.0,
                "error",
                Some(err.clone()),
            );
            return Err(err);
        };

        // Iterative BFS with depth cap 8 (skips symlinks to avoid cycles).
        let mut queue: Vec<(String, PathBuf, usize)> = vec![(remote_path.to_string(), dest_root.clone(), 0)];
        while let Some((cur_remote, cur_local, depth)) = queue.pop() {
            if depth > 8 {
                continue;
            }
            let items = match sftp.read_dir(&cur_remote).await {
                Ok(list) => list,
                Err(e) => {
                    let err = format!("Failed to list {}: {}", cur_remote, e);
                    Self::emit_simple_transfer(
                        app,
                        &xfer_id,
                        session_id,
                        "download",
                        folder_name,
                        &dest_root_str,
                        remote_path,
                        true,
                        transferred,
                        transferred,
                        0.0,
                        "error",
                        Some(err.clone()),
                    );
                    return Err(err);
                }
            };
            for item in items {
                let meta = item.metadata();
                if meta.is_symlink() {
                    continue;
                }
                let name = item.file_name().to_string();
                let child_remote = join_remote_path(&cur_remote, &name);
                let child_local = cur_local.join(&name);
                if meta.is_dir() {
                    fs::create_dir_all(&child_local)
                        .map_err(|e| format!("Failed to create folder {}: {}", child_local.display(), e))?;
                    queue.push((child_remote, child_local, depth + 1));
                } else {
                    let bytes = match sftp.read(&child_remote).await {
                        Ok(b) => b,
                        Err(e) => {
                            let err = format!("Failed to download {}: {}", child_remote, e);
                            Self::emit_simple_transfer(
                                app,
                                &xfer_id,
                                session_id,
                                "download",
                                folder_name,
                                &dest_root_str,
                                remote_path,
                                true,
                                transferred,
                                transferred,
                                0.0,
                                "error",
                                Some(err.clone()),
                            );
                            return Err(err);
                        }
                    };
                    let sz = bytes.len() as u64;
                    fs::write(&child_local, bytes)
                        .map_err(|e| format!("Failed to save {}: {}", child_local.display(), e))?;
                    transferred += sz;
                    if last_emit.elapsed() >= Duration::from_millis(120) {
                        let elapsed = started.elapsed().as_secs_f64().max(0.001);
                        Self::emit_simple_transfer(
                            app,
                            &xfer_id,
                            session_id,
                            "download",
                            folder_name,
                            &dest_root_str,
                            remote_path,
                            true,
                            transferred,
                            0,
                            (transferred as f64) / elapsed,
                            "running",
                            None,
                        );
                        last_emit = Instant::now();
                    }
                }
            }
        }
        let elapsed = started.elapsed().as_secs_f64().max(0.001);
        Self::emit_simple_transfer(
            app,
            &xfer_id,
            session_id,
            "download",
            folder_name,
            &dest_root_str,
            remote_path,
            true,
            transferred,
            transferred,
            (transferred as f64) / elapsed,
            "done",
            None,
        );
        Ok(dest_root_str)
    }

    pub async fn sftp_pause_transfer(&self, id: &str, paused: bool) -> Result<(), String> {
        let guard = self.transfers.lock().await;
        let ctrl = guard
            .get(id)
            .ok_or_else(|| "Transfer not found or already finished.".to_string())?;
        ctrl.paused.store(paused, Ordering::SeqCst);
        Ok(())
    }

    pub async fn sftp_cancel_transfer(&self, id: &str) -> Result<(), String> {
        let guard = self.transfers.lock().await;
        let ctrl = guard
            .get(id)
            .ok_or_else(|| "Transfer not found or already finished.".to_string())?;
        ctrl.cancelled.store(true, Ordering::SeqCst);
        ctrl.paused.store(false, Ordering::SeqCst);
        Ok(())
    }

    pub async fn sftp_start_transfer(
        &self,
        app: AppHandle,
        req: TransferRequest,
    ) -> Result<String, String> {
        let entry = self.get_entry(&req.session_id).await?;
        {
            let guard = entry.sftp.lock().await;
            if guard.is_none() {
                return Err("SFTP subsystem is unavailable on this session.".to_string());
            }
        }
        let direction = req.direction.trim().to_ascii_lowercase();
        if direction != "upload" && direction != "download" {
            return Err(format!("Unsupported transfer direction: {}", req.direction));
        }
        let seq = self.next_id.fetch_add(1, Ordering::SeqCst);
        let id = format!("xfer-{}-{}", std::process::id(), seq);
        let ctrl = Arc::new(TransferControl {
            paused: AtomicBool::new(false),
            cancelled: AtomicBool::new(false),
        });
        {
            let mut tg = self.transfers.lock().await;
            tg.insert(id.clone(), ctrl.clone());
        }

        let filename = if direction == "upload" {
            Path::new(&req.local_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("file")
                .to_string()
        } else {
            req.remote_path
                .trim_end_matches(&['/', '\\'][..])
                .rsplit(&['/', '\\'][..])
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or("file")
                .to_string()
        };

        let id_emit = id.clone();
        let sess_emit = req.session_id.clone();
        let dir_emit = direction.clone();
        let file_emit = filename.clone();
        let local_emit = req.local_path.clone();
        let remote_emit = req.remote_path.clone();
        let is_dir_emit = req.is_dir;
        let emit_state = move |status: &str, transferred: u64, total: u64, speed: f64, error: Option<String>| {
            let _ = app.emit(
                "transfer-progress",
                TransferProgressEvent {
                    id: id_emit.clone(),
                    session_id: sess_emit.clone(),
                    direction: dir_emit.clone(),
                    filename: file_emit.clone(),
                    local_path: local_emit.clone(),
                    remote_path: remote_emit.clone(),
                    is_dir: is_dir_emit,
                    transferred_bytes: transferred,
                    total_bytes: total,
                    speed_bps: speed,
                    status: status.to_string(),
                    error,
                },
            );
        };

        let transfers_map = self.transfers.clone();
        let id_cleanup = id.clone();
        let dir_clone = direction.clone();
        let local_root = req.local_path.clone();
        let remote_root = req.remote_path.clone();
        let is_dir = req.is_dir;

        tauri::async_runtime::spawn(async move {
            let emit_fn = |status: &str, transferred: u64, total: u64, speed: f64, error: Option<String>| {
                emit_state(status, transferred, total, speed, error);
            };
            emit_fn("running", 0, 0, 0.0, None);

            let result: Result<(u64, bool), String> = if dir_clone == "upload" {
                run_sftp_upload_job(&entry, &local_root, &remote_root, is_dir, &ctrl, &emit_fn).await
            } else {
                run_sftp_download_job(&entry, &remote_root, &local_root, is_dir, &ctrl, &emit_fn).await
            };

            match result {
                Ok((total, true)) => emit_fn("cancelled", 0, total, 0.0, None),
                Ok((total, false)) => emit_fn("done", total, total, 0.0, None),
                Err(e) => emit_fn("error", 0, 0, 0.0, Some(e)),
            }

            let mut tg = transfers_map.lock().await;
            tg.remove(&id_cleanup);
        });

        Ok(id)
    }
}

async fn run_sftp_upload_job(
    entry: &Arc<SshSessionEntry>,
    local_root: &str,
    remote_root: &str,
    is_dir: bool,
    ctrl: &Arc<TransferControl>,
    emit: &(impl Fn(&str, u64, u64, f64, Option<String>) + Send + Sync),
) -> Result<(u64, bool), String> {
    let mut files: Vec<(PathBuf, String, u64)> = Vec::new();
    let mut dirs_to_create: Vec<String> = Vec::new();
    let mut total_bytes: u64 = 0;

    if !is_dir {
        let lp = PathBuf::from(local_root);
        let meta = tokio::fs::metadata(&lp)
            .await
            .map_err(|e| format!("Failed to stat {}: {}", local_root, e))?;
        total_bytes = meta.len();
        files.push((lp, remote_root.to_string(), meta.len()));
    } else {
        dirs_to_create.push(remote_root.to_string());
        let mut stack: Vec<(PathBuf, String, usize)> =
            vec![(PathBuf::from(local_root), remote_root.to_string(), 0)];
        while let Some((cur_local, cur_remote, depth)) = stack.pop() {
            if depth > 8 {
                continue;
            }
            let rd = fs::read_dir(&cur_local)
                .map_err(|e| format!("Failed to read {}: {}", cur_local.display(), e))?;
            for item in rd.flatten() {
                let Ok(meta) = item.metadata() else {
                    continue;
                };
                if meta.file_type().is_symlink() {
                    continue;
                }
                let name = item.file_name().to_string_lossy().to_string();
                let child_local = item.path();
                let child_remote = join_remote_path(&cur_remote, &name);
                if meta.is_dir() {
                    dirs_to_create.push(child_remote.clone());
                    stack.push((child_local, child_remote, depth + 1));
                } else {
                    let sz = meta.len();
                    total_bytes = total_bytes.saturating_add(sz);
                    files.push((child_local, child_remote, sz));
                }
            }
        }
    }

    for rdir in dirs_to_create {
        if ctrl.cancelled.load(Ordering::SeqCst) {
            return Ok((total_bytes, true));
        }
        let guard = entry.sftp.lock().await;
        if let Some(sftp) = guard.as_ref() {
            let _ = sftp.create_dir(&rdir).await;
        }
    }

    emit("running", 0, total_bytes, 0.0, None);
    let mut transferred: u64 = 0;
    let mut last_emit = Instant::now();
    let mut last_bytes: u64 = 0;
    let mut buf = vec![0u8; 64 * 1024];

    for (lp, rp, _sz) in files {
        let mut lf = tokio::fs::File::open(&lp)
            .await
            .map_err(|e| format!("Failed to open {}: {}", lp.display(), e))?;
        let mut rf = {
            let guard = entry.sftp.lock().await;
            let sftp = guard
                .as_ref()
                .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
            sftp.create(&rp)
                .await
                .map_err(|e| format!("Failed to create remote {}: {}", rp, e))?
        };
        loop {
            if ctrl.cancelled.load(Ordering::SeqCst) {
                let _ = rf.shutdown().await;
                return Ok((total_bytes, true));
            }
            if ctrl.paused.load(Ordering::SeqCst) {
                emit("paused", transferred, total_bytes, 0.0, None);
                while ctrl.paused.load(Ordering::SeqCst) && !ctrl.cancelled.load(Ordering::SeqCst) {
                    tokio::time::sleep(Duration::from_millis(120)).await;
                }
                if ctrl.cancelled.load(Ordering::SeqCst) {
                    let _ = rf.shutdown().await;
                    return Ok((total_bytes, true));
                }
                last_emit = Instant::now();
                last_bytes = transferred;
                emit("running", transferred, total_bytes, 0.0, None);
            }
            let n = lf
                .read(&mut buf)
                .await
                .map_err(|e| format!("Read error on {}: {}", lp.display(), e))?;
            if n == 0 {
                break;
            }
            rf.write_all(&buf[..n])
                .await
                .map_err(|e| format!("Write error on {}: {}", rp, e))?;
            transferred = transferred.saturating_add(n as u64);
            let elapsed = last_emit.elapsed().as_secs_f64();
            if elapsed >= 0.12 {
                let speed = (transferred.saturating_sub(last_bytes) as f64) / elapsed;
                emit("running", transferred, total_bytes, speed, None);
                last_emit = Instant::now();
                last_bytes = transferred;
            }
        }
        rf.flush()
            .await
            .map_err(|e| format!("Flush error on {}: {}", rp, e))?;
        let _ = rf.shutdown().await;
    }

    Ok((total_bytes.max(transferred), false))
}

async fn run_sftp_download_job(
    entry: &Arc<SshSessionEntry>,
    remote_root: &str,
    local_root: &str,
    is_dir: bool,
    ctrl: &Arc<TransferControl>,
    emit: &(impl Fn(&str, u64, u64, f64, Option<String>) + Send + Sync),
) -> Result<(u64, bool), String> {
    let mut files: Vec<(String, PathBuf, u64)> = Vec::new();
    let mut total_bytes: u64 = 0;

    if !is_dir {
        let sz = {
            let guard = entry.sftp.lock().await;
            let sftp = guard
                .as_ref()
                .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
            sftp.metadata(remote_root)
                .await
                .map_err(|e| format!("Failed to stat {}: {}", remote_root, e))?
                .size
                .unwrap_or(0)
        };
        if let Some(parent) = Path::new(local_root).parent() {
            let _ = fs::create_dir_all(parent);
        }
        total_bytes = sz;
        files.push((remote_root.to_string(), PathBuf::from(local_root), sz));
    } else {
        fs::create_dir_all(local_root)
            .map_err(|e| format!("Failed to create {}: {}", local_root, e))?;
        let mut stack: Vec<(String, PathBuf, usize)> =
            vec![(remote_root.to_string(), PathBuf::from(local_root), 0)];
        while let Some((cur_remote, cur_local, depth)) = stack.pop() {
            if depth > 8 {
                continue;
            }
            if ctrl.cancelled.load(Ordering::SeqCst) {
                return Ok((total_bytes, true));
            }
            let items = {
                let guard = entry.sftp.lock().await;
                let sftp = guard
                    .as_ref()
                    .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
                sftp.read_dir(&cur_remote)
                    .await
                    .map_err(|e| format!("Failed to list {}: {}", cur_remote, e))?
            };
            for item in items {
                let meta = item.metadata();
                if meta.is_symlink() {
                    continue;
                }
                let name = item.file_name().to_string();
                let child_remote = join_remote_path(&cur_remote, &name);
                let child_local = cur_local.join(&name);
                if meta.is_dir() {
                    fs::create_dir_all(&child_local)
                        .map_err(|e| format!("Failed to create {}: {}", child_local.display(), e))?;
                    stack.push((child_remote, child_local, depth + 1));
                } else {
                    let sz = meta.size.unwrap_or(0);
                    total_bytes = total_bytes.saturating_add(sz);
                    files.push((child_remote, child_local, sz));
                }
            }
        }
    }

    emit("running", 0, total_bytes, 0.0, None);
    let mut transferred: u64 = 0;
    let mut last_emit = Instant::now();
    let mut last_bytes: u64 = 0;
    let mut buf = vec![0u8; 64 * 1024];

    for (rp, lp, _sz) in files {
        let mut rf = {
            let guard = entry.sftp.lock().await;
            let sftp = guard
                .as_ref()
                .ok_or_else(|| "SFTP subsystem is unavailable.".to_string())?;
            sftp.open(&rp)
                .await
                .map_err(|e| format!("Failed to open remote {}: {}", rp, e))?
        };
        if let Some(parent) = lp.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let mut lf = tokio::fs::File::create(&lp)
            .await
            .map_err(|e| format!("Failed to create {}: {}", lp.display(), e))?;
        loop {
            if ctrl.cancelled.load(Ordering::SeqCst) {
                drop(lf);
                let _ = fs::remove_file(&lp);
                return Ok((total_bytes, true));
            }
            if ctrl.paused.load(Ordering::SeqCst) {
                emit("paused", transferred, total_bytes, 0.0, None);
                while ctrl.paused.load(Ordering::SeqCst) && !ctrl.cancelled.load(Ordering::SeqCst) {
                    tokio::time::sleep(Duration::from_millis(120)).await;
                }
                if ctrl.cancelled.load(Ordering::SeqCst) {
                    drop(lf);
                    let _ = fs::remove_file(&lp);
                    return Ok((total_bytes, true));
                }
                last_emit = Instant::now();
                last_bytes = transferred;
                emit("running", transferred, total_bytes, 0.0, None);
            }
            let n = rf
                .read(&mut buf)
                .await
                .map_err(|e| format!("Read error on {}: {}", rp, e))?;
            if n == 0 {
                break;
            }
            lf.write_all(&buf[..n])
                .await
                .map_err(|e| format!("Write error on {}: {}", lp.display(), e))?;
            transferred = transferred.saturating_add(n as u64);
            let elapsed = last_emit.elapsed().as_secs_f64();
            if elapsed >= 0.12 {
                let speed = (transferred.saturating_sub(last_bytes) as f64) / elapsed;
                emit("running", transferred, total_bytes, speed, None);
                last_emit = Instant::now();
                last_bytes = transferred;
            }
        }
        lf.flush()
            .await
            .map_err(|e| format!("Flush error on {}: {}", lp.display(), e))?;
    }

    Ok((total_bytes.max(transferred), false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ssh_config_blocks() {
        let cfg = r#"
Host *
    ServerAliveInterval 60

Host demo-srv
    HostName 100.64.0.10
    User alice
    Port 6288
    IdentityFile ~/.ssh/id_ed25519
"#;
        let by_ip = parse_ssh_config_text(cfg, "100.64.0.10", "demo-server");
        assert_eq!(by_ip.matched_user.as_deref(), Some("alice"));
        assert_eq!(by_ip.matched_port, Some(6288));
        assert_eq!(by_ip.identity_files.len(), 1);
        assert!(by_ip.identity_files[0].contains("id_ed25519"));
    }

    #[test]
    fn parses_linux_monitor_metrics_with_delta() {
        let mut prev = PrevMonitorSample::default();
        let t0 = Instant::now();
        let sample1 = r#"HOST:demo-server
CPU:cpu  1000 0 200 8800 0 0 0 0 0 0
MEM:MemTotal:       98587200 kB
MEM:MemAvailable:   80000000 kB
NET:10485760 5242880
UP:144000.5
USR:root (x2) bob
DSK:/ 95%
DSK:/mnt/hdd2t 87%
"#;
        let m1 = parse_monitor_output("s1", sample1, &mut prev, t0);
        assert_eq!(m1.hostname, "demo-server");
        assert!(m1.cpu_pct.is_none());
        assert_eq!(m1.uptime, "1d 16h");
        assert_eq!(m1.users, "root (x2) bob");
        assert_eq!(m1.disks.len(), 2);
        assert_eq!(m1.disks[0].mount, "/");
        assert_eq!(m1.disks[0].used_pct, 95);

        let sample2 = r#"HOST:demo-server
CPU:cpu  1200 0 300 9500 0 0 0 0 0 0
MEM:MemTotal:       98587200 kB
MEM:MemAvailable:   80000000 kB
NET:12582912 6291456
UP:144002.5
USR:root (x2)
DSK:/ 95%
"#;
        let m2 = parse_monitor_output("s1", sample2, &mut prev, t0 + Duration::from_secs(2));
        let cpu = m2.cpu_pct.unwrap();
        assert!((cpu - 30.0).abs() < 0.1);
        let rx = m2.net_rx_mbps.unwrap();
        let tx = m2.net_tx_mbps.unwrap();
        assert!((rx - 1.0).abs() < 0.05);
        assert!((tx - 0.5).abs() < 0.05);
    }

    #[test]
    fn sha256_bytes_detects_changes() {
        let a = sha256_bytes(b"hello world");
        let b = sha256_bytes(b"hello world");
        let c = sha256_bytes(b"hello world!");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_eq!(sanitize_temp_filename("a/b:c*d.txt"), "a_b_c_d.txt");
    }

    #[test]
    fn parses_multi_user_ssh_config_blocks() {
        let cfg = r#"
Host demo-admin
    HostName 100.64.0.10
    User alice
    IdentityFile ~/.ssh/id_ed25519_demo

Host demo-user
    HostName 100.64.0.10
    User bob
    Port 2222
    IdentityFile ~/.ssh/id_ed25519_demo

Host other-box
    HostName 100.64.0.20
    User carol
"#;
        let hint = parse_ssh_config_text(cfg, "100.64.0.10", "demo-server");
        assert_eq!(hint.matched_user.as_deref(), Some("alice"));
        assert_eq!(hint.candidates.len(), 2);
        assert_eq!(hint.candidates[0].alias, "demo-admin");
        assert_eq!(hint.candidates[0].user.as_deref(), Some("alice"));
        assert_eq!(hint.candidates[1].alias, "demo-user");
        assert_eq!(hint.candidates[1].user.as_deref(), Some("bob"));
        assert_eq!(hint.candidates[1].port, Some(2222));
        assert_eq!(hint.known_users, vec!["alice", "bob", "carol"]);
    }

    #[test]
    fn decodes_utf16_and_utf8_bom_and_rejects_binary() {
        let sample = "[.ShellClassInfo]\r\nLocalizedResourceName=Demo\r\n";

        let mut utf16_le = vec![0xFF, 0xFE];
        for unit in sample.encode_utf16() {
            utf16_le.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode_preview_text(&utf16_le).unwrap(), sample);

        let mut utf16_be = vec![0xFE, 0xFF];
        for unit in sample.encode_utf16() {
            utf16_be.extend_from_slice(&unit.to_be_bytes());
        }
        assert_eq!(decode_preview_text(&utf16_be).unwrap(), sample);

        let mut utf8_bom = vec![0xEF, 0xBB, 0xBF];
        utf8_bom.extend_from_slice(sample.as_bytes());
        assert_eq!(decode_preview_text(&utf8_bom).unwrap(), sample);

        assert_eq!(decode_preview_text(sample.as_bytes()).unwrap(), sample);

        assert!(decode_preview_text(b"\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00").is_err());
        assert!(decode_preview_text(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").is_err());
    }

    #[test]
    fn parses_proxy_jump_and_identities_only_from_ssh_config() {
        let cfg = r#"
Host bastion
    HostName 198.51.100.10
    User alice
    Port 2222
    IdentityFile ~/.ssh/id_bastion

Host hpc-target
    HostName 127.0.0.1
    User bob
    Port 22022
    ProxyJump bastion
    IdentityFile ~/.ssh/id_hpc
    IdentitiesOnly yes

Host multi-hop
    HostName 10.0.0.5
    User carol
    ProxyJump alice@jump1:2201,jump2
"#;
        let hint = parse_ssh_config_text(cfg, "", "hpc-target");
        assert_eq!(hint.matched_proxy_jump.as_deref(), Some("bastion"));
        assert!(hint.matched_identities_only);
        assert_eq!(hint.candidates.len(), 1);
        assert_eq!(hint.candidates[0].proxy_jump.as_deref(), Some("bastion"));
        assert!(hint.candidates[0].identities_only);

        let multi = parse_ssh_config_text(cfg, "", "multi-hop");
        assert_eq!(multi.matched_proxy_jump.as_deref(), Some("alice@jump1:2201,jump2"));

        let alias = resolve_ssh_config_alias(cfg, "BASTION").unwrap();
        assert_eq!(alias.host_name.as_deref(), Some("198.51.100.10"));
        assert_eq!(alias.user.as_deref(), Some("alice"));
        assert_eq!(alias.port, Some(2222));
        assert!(alias.proxy_jump.is_none());
    }

    #[test]
    fn parses_proxy_jump_specs() {
        assert_eq!(parse_proxy_jump_spec("none"), Vec::<ParsedJumpSpec>::new());
        let h1 = parse_proxy_jump_spec("bastion");
        assert_eq!(h1.len(), 1);
        assert_eq!(h1[0].host, "bastion");
        assert_eq!(h1[0].port, None);
        assert_eq!(h1[0].user, None);

        let h2 = parse_proxy_jump_spec("alice@198.51.100.10:2222, bob@[2001:db8::1]:2200, session:sess-42");
        assert_eq!(h2.len(), 3);
        assert_eq!(h2[0].user.as_deref(), Some("alice"));
        assert_eq!(h2[0].host, "198.51.100.10");
        assert_eq!(h2[0].port, Some(2222));
        assert_eq!(h2[1].user.as_deref(), Some("bob"));
        assert_eq!(h2[1].host, "2001:db8::1");
        assert_eq!(h2[1].port, Some(2200));
        assert_eq!(h2[2].session_id.as_deref(), Some("sess-42"));
    }

    #[test]
    fn parses_display_probe_results_with_tier_details() {
        assert_eq!(
            parse_display_probe_result("DRM:CONNECTED:drm\n"),
            Some((false, Some("drm".to_string())))
        );
        assert_eq!(
            parse_display_probe_result("DRM:CONNECTED:xrandr :1 1920x1080\r\n"),
            Some((false, Some("xrandr :1 1920x1080".to_string())))
        );
        assert_eq!(
            parse_display_probe_result("DRM:CONNECTED:wayland wayland-0\n"),
            Some((false, Some("wayland wayland-0".to_string())))
        );
        assert_eq!(
            parse_display_probe_result("DRM:HEADLESS:none\n"),
            Some((true, Some("none".to_string())))
        );
        assert_eq!(parse_display_probe_result("DRM:UNKNOWN:none\n"), None);
        assert_eq!(parse_display_probe_result("DRM:CONNECTED\n"), Some((false, None)));
        assert_eq!(parse_display_probe_result("DRM:HEADLESS\n"), Some((true, None)));
    }

    #[test]
    fn lists_and_resolves_ssh_config_aliases_including_local_and_hostname() {
        let cfg = r#"
Host *
    ServerAliveInterval 30

Host bastion
    HostName 198.51.100.10
    User jump-user
    Port 2222
    IdentityFile ~/.ssh/id_bastion

Host bastion
    HostName 198.51.100.10
    User alt-user

Host wildcard-*
    User nobody
"#;
        let all = parse_all_ssh_config_aliases(cfg);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].alias, "bastion");
        assert_eq!(all[0].host_name.as_deref(), Some("198.51.100.10"));

        // Exact HostName match + preferred_user tiebreak
        let by_ip = resolve_ssh_config_alias_for_user(cfg, "198.51.100.10", Some("alt-user")).unwrap();
        assert_eq!(by_ip.user.as_deref(), Some("alt-user"));

        // Short label fallback for .local / FQDN
        let by_local = resolve_ssh_config_alias_for_user(cfg, "bastion.local", Some("jump-user")).unwrap();
        assert_eq!(by_local.alias, "bastion");
        assert_eq!(by_local.port, Some(2222));
    }
}

fn decode_preview_text(bytes: &[u8]) -> Result<String, String> {
    const BINARY_ERR: &str = "Binary file cannot be previewed. Please download it instead.";
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let body = &bytes[2..];
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let text = String::from_utf16_lossy(&units);
        if text.contains('\0') {
            return Err(BINARY_ERR.to_string());
        }
        return Ok(text);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let body = &bytes[2..];
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        let text = String::from_utf16_lossy(&units);
        if text.contains('\0') {
            return Err(BINARY_ERR.to_string());
        }
        return Ok(text);
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let body = &bytes[3..];
        if body.iter().take(4096).any(|&b| b == 0) {
            return Err(BINARY_ERR.to_string());
        }
        return Ok(String::from_utf8_lossy(body).to_string());
    }
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return Err(BINARY_ERR.to_string());
    }
    Ok(String::from_utf8_lossy(bytes).to_string())
}
