use crate::models::{
    ActionResult, AppConfig, FirewallStatus, OpenSshStatus, PowerHealthStatus, RdpServerStatus,
    RustDeskDeployOptions, RustDeskStatus, UserAccessPolicy,
};
use crate::rustdesk_toml;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;

#[allow(dead_code)]
pub fn is_admin() -> bool {
    false
}

pub fn find_tailscale_binary() -> Option<String> {
    for p in [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/usr/local/bin/tailscale",
        "/opt/homebrew/bin/tailscale",
    ] {
        if Path::new(p).exists() {
            return Some(p.to_string());
        }
    }
    None
}

pub fn find_rustdesk_binary() -> Option<String> {
    let p = "/Applications/RustDesk.app/Contents/MacOS/RustDesk";
    if Path::new(p).exists() {
        Some(p.to_string())
    } else {
        None
    }
}

pub fn rustdesk_user_config_dir() -> Option<PathBuf> {
    user_rustdesk_toml_path().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn user_rustdesk_toml_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| {
        h.join("Library")
            .join("Preferences")
            .join("com.carriez.RustDesk")
            .join("RustDesk2.toml")
    })
}

fn user_rustdesk_identity_toml_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| {
        h.join("Library")
            .join("Preferences")
            .join("com.carriez.RustDesk")
            .join("RustDesk.toml")
    })
}

fn run_elevated_shell(script_body: &str) -> ActionResult {
    let escaped = script_body.replace('\\', "\\\\").replace('"', "\\\"");
    let apple_script = format!(
        "do shell script \"{}\" with administrator privileges with prompt \"RustDeskTailscale needs administrator privileges to apply system settings.\"",
        escaped
    );
    match Command::new("osascript").args(["-e", &apple_script]).output() {
        Ok(o) if o.status.success() => ActionResult::ok("Elevated task completed.", None),
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
            if err.contains("-128") || err.to_lowercase().contains("cancel") {
                return ActionResult {
                    success: false,
                    message: "Administrator authorization was cancelled.".to_string(),
                    details: None,
                    needs_elevation_cancelled: true,
                };
            }
            ActionResult::err("Elevated task failed.", Some(err))
        }
        Err(e) => ActionResult::err("Failed to launch osascript.", Some(e.to_string())),
    }
}

pub fn get_configured_direct_port(fallback_port: u16) -> u16 {
    user_rustdesk_toml_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| rustdesk_toml::inspect_toml(&raw).direct_access_port)
        .unwrap_or(fallback_port)
}

pub fn detect_rustdesk_version(_binary_path: Option<&str>) -> Option<String> {
    let out = Command::new("defaults")
        .args([
            "read",
            "/Applications/RustDesk.app/Contents/Info.plist",
            "CFBundleShortVersionString",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let clean = raw
        .trim()
        .trim_start_matches('v')
        .split(|c: char| c == '-' || c == '+' || c.is_whitespace())
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    if !clean.is_empty()
        && clean
            .chars()
            .next()
            .map(|c| c.is_ascii_digit())
            .unwrap_or(false)
    {
        Some(clean)
    } else {
        None
    }
}

pub fn get_rustdesk_status(fallback_port: u16) -> RustDeskStatus {
    let binary_path = find_rustdesk_binary();
    let installed = binary_path.is_some();
    let user_path = user_rustdesk_toml_path();
    let parsed = user_path
        .as_ref()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|raw| rustdesk_toml::inspect_toml(&raw))
        .unwrap_or_default();

    let check_port = parsed.direct_access_port.unwrap_or(fallback_port);
    let port_listening = Command::new("lsof")
        .args(["-iTCP", &format!(":{}", check_port), "-sTCP:LISTEN", "-n", "-P"])
        .output()
        .map(|o| o.status.success() && !o.stdout.is_empty())
        .unwrap_or(false);

    let has_permanent_password = user_rustdesk_identity_toml_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|raw| rustdesk_toml::has_permanent_password(&raw))
        .unwrap_or(false);

    let version = detect_rustdesk_version(binary_path.as_deref());
    RustDeskStatus {
        installed,
        binary_path,
        version,
        service_running: installed,
        direct_ip_enabled: parsed.direct_ip_enabled,
        direct_access_port: parsed.direct_access_port,
        port_listening,
        user_config_path: user_path.map(|p| p.to_string_lossy().to_string()),
        service_config_path: None,
        server_config: parsed.server_config,
        allow_remote_config_modification: parsed.allow_remote_config_modification,
        verification_method: parsed.verification_method,
        has_permanent_password,
        enable_privacy_mode: parsed.enable_privacy_mode,
        privacy_mode_impl: parsed.privacy_mode_impl,
        privacy_mode_configured: parsed.privacy_mode_configured,
        virtual_display_driver_installed: false,
        virtual_display_inf_available: false,
    }
}

pub fn install_virtual_display_driver() -> ActionResult {
    ActionResult::err(
        "macOS uses native gamma privacy mode and does not require a virtual display driver.",
        None,
    )
}

pub fn get_firewall_status(_port: u16) -> FirewallStatus {
    FirewallStatus {
        supported: false,
        details: "macOS Application Firewall / pf is managed via macOS System Settings.".to_string(),
        ..Default::default()
    }
}

pub fn get_power_health() -> PowerHealthStatus {
    PowerHealthStatus {
        checked: false,
        ac_sleep_minutes: None,
        ac_hibernate_minutes: None,
        warning: None,
    }
}

pub fn install_tailscale(_app: Option<&AppHandle>) -> ActionResult {
    ActionResult::err(
        "Install Tailscale via Homebrew (`brew install --cask tailscale`) or App Store.",
        Some("https://tailscale.com/download/mac".to_string()),
    )
}

pub fn start_tailscale_login() -> ActionResult {
    let Some(bin) = find_tailscale_binary() else {
        return ActionResult::err("Tailscale is not installed.", None);
    };
    match Command::new(&bin).arg("up").spawn() {
        Ok(_) => ActionResult::ok("Started Tailscale login.", None),
        Err(e) => ActionResult::err("Failed to start Tailscale login.", Some(e.to_string())),
    }
}

pub fn set_tailscale_unattended(
    _enabled: bool,
    _delayed_auto: bool,
    _install_watchdog: bool,
) -> ActionResult {
    ActionResult::ok("Use macOS Tailscale menu bar app for background login item.", None)
}

pub fn get_tailscale_boot_status() -> (Option<String>, Option<bool>) {
    (None, None)
}

pub fn get_tailscale_boot_event_7001_summary() -> Option<String> {
    None
}

pub fn install_rustdesk(_app: Option<&AppHandle>, _cfg: &AppConfig) -> ActionResult {
    ActionResult::err(
        "Install RustDesk via Homebrew (`brew install --cask rustdesk`) or GitHub Releases.",
        Some("https://github.com/rustdesk/rustdesk/releases/latest".to_string()),
    )
}

pub fn deploy_rustdesk_config(opts: &RustDeskDeployOptions) -> ActionResult {
    if let Some(ref pwd) = opts.permanent_password {
        if !pwd.is_empty() {
            if let Err(e) = rustdesk_toml::validate_permanent_password(pwd) {
                return ActionResult::err(e, None);
            }
        }
    }

    let Some(path) = user_rustdesk_toml_path() else {
        return ActionResult::err("Could not determine RustDesk config directory.", None);
    };
    let existing = fs::read_to_string(&path).unwrap_or_default();
    let patched = match rustdesk_toml::patch_toml(&existing, opts) {
        Ok(p) => p,
        Err(e) => return ActionResult::err("Failed to patch RustDesk2.toml.", Some(e)),
    };

    // If a permanent password change requires elevation, perform it BEFORE writing user TOML
    // so cancelling macOS admin authorization leaves zero partial changes.
    if let Some(ref pwd) = opts.permanent_password {
        if !pwd.is_empty() {
            let Some(rd_bin) = find_rustdesk_binary() else {
                return ActionResult::err(
                    "RustDesk binary not found; cannot set permanent password.",
                    None,
                );
            };
            let tmp = std::env::temp_dir().join(format!("rdts_pw_{}", std::process::id()));
            if let Err(e) = fs::write(&tmp, pwd.as_bytes()) {
                return ActionResult::err(
                    "Failed to write temporary password file.",
                    Some(e.to_string()),
                );
            }
            let tmp_esc = tmp.to_string_lossy().replace('\'', "'\\''");
            let rd_esc = rd_bin.replace('\'', "'\\''");
            let pw_res = run_elevated_shell(&format!(
                "RDTS_PW=$(cat '{tmp}') && rm -f '{tmp}' && '{rd}' --password \"$RDTS_PW\"",
                tmp = tmp_esc,
                rd = rd_esc
            ));
            let _ = fs::remove_file(tmp);
            if !pw_res.success {
                return pw_res;
            }
        }
    }

    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    match fs::write(&path, patched) {
        Ok(_) => ActionResult::ok(format!("Updated {}", path.display()), None),
        Err(e) => ActionResult::err("Failed to write RustDesk2.toml.", Some(e.to_string())),
    }
}

pub fn restart_rustdesk_service() -> ActionResult {
    ActionResult::ok("Restart RustDesk manually from the macOS menu bar if needed.", None)
}

pub fn reset_stuck_privacy_screen() -> ActionResult {
    restart_rustdesk_service()
}

pub fn connect_rustdesk_target(target: &str) -> ActionResult {
    let Some(bin) = find_rustdesk_binary() else {
        return ActionResult::err("RustDesk is not installed.", None);
    };
    match Command::new(&bin).args(["--connect", target]).spawn() {
        Ok(_) => ActionResult::ok(format!("Launched RustDesk to {}", target), None),
        Err(e) => ActionResult::err("Failed to launch RustDesk.", Some(e.to_string())),
    }
}

pub fn connect_rustdesk_file_transfer(target: &str) -> ActionResult {
    let Some(bin) = find_rustdesk_binary() else {
        return ActionResult::err("RustDesk is not installed.", None);
    };
    match Command::new(&bin).args(["--file-transfer", target]).spawn() {
        Ok(_) => ActionResult::ok(format!("Launched RustDesk file transfer to {}", target), None),
        Err(e) => ActionResult::err(
            "Failed to launch RustDesk file transfer.",
            Some(e.to_string()),
        ),
    }
}

pub fn connect_rdp_target(
    ip: &str,
    port: u16,
    cred: Option<(&str, &str)>,
    quality: &str,
) -> ActionResult {
    let host = ip.trim();
    let target = format!("{}:{}", host, port);
    let user_opt = cred.map(|(u, _)| u).filter(|u| !u.trim().is_empty());
    let spawn_res = match super::write_temp_rdp_file(host, port, user_opt, quality) {
        Ok(rdp_path) => Command::new("open").arg(rdp_path).spawn(),
        Err(_) => {
            let url = match user_opt {
                Some(user) => format!("rdp://full%20address=s:{}&username=s:{}", target, user.trim()),
                None => format!("rdp://full%20address=s:{}", target),
            };
            Command::new("open").arg(url).spawn()
        }
    };
    match spawn_res {
        Ok(_) => ActionResult::ok(format!("Launched RDP to {}", target), None),
        Err(e) => ActionResult::err(
            "Failed to open RDP client.",
            Some(format!("Install Windows App from the App Store ({}).", e)),
        ),
    }
}

pub fn get_openssh_status() -> OpenSshStatus {
    let running = Command::new("launchctl")
        .args(["list", "com.openssh.sshd"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    OpenSshStatus {
        supported: true,
        installed: true,
        running,
        port: 22,
        details: if running {
            "macOS Remote Login (SSH) is active.".to_string()
        } else {
            "Enable Remote Login in System Settings -> General -> Sharing.".to_string()
        },
    }
}

pub fn install_openssh_server(_tailscale_only_fw: bool) -> ActionResult {
    ActionResult::err(
        "Enable Remote Login manually in macOS System Settings -> General -> Sharing.",
        None,
    )
}

pub fn get_rdp_server_status() -> RdpServerStatus {
    RdpServerStatus {
        supported: false,
        installed: false,
        running: false,
        port: 3389,
        details: "macOS uses Screen Sharing / VNC instead of hosting native RDP.".to_string(),
    }
}

pub fn install_rdp_server(_tailscale_only_fw: bool) -> ActionResult {
    ActionResult::err(
        "Native RDP server is not supported on macOS; use Screen Sharing / VNC.",
        None,
    )
}

pub fn open_rustdesk_app() -> ActionResult {
    match Command::new("open").args(["-a", "RustDesk"]).spawn() {
        Ok(_) => ActionResult::ok("Opened RustDesk.", None),
        Err(e) => ActionResult::err("Failed to open RustDesk.", Some(e.to_string())),
    }
}

pub fn open_power_settings() -> ActionResult {
    let _ = Command::new("open")
        .arg("x-apple.systempreferences:com.apple.EnergySaver")
        .spawn();
    ActionResult::ok("Opened System Settings.", None)
}

pub fn is_system_tray_available() -> bool {
    true
}

pub fn open_folder(path: &Path) -> ActionResult {
    let _ = fs::create_dir_all(path);
    match Command::new("open").arg(path).spawn() {
        Ok(_) => ActionResult::ok("Opened folder.", None),
        Err(e) => ActionResult::err("Failed to open folder.", Some(e.to_string())),
    }
}

pub fn current_os_username() -> String {
    if let Ok(out) = Command::new("id").arg("-un").output() {
        if out.status.success() {
            let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
    }
    std::env::var("USER").unwrap_or_default().trim().to_string()
}

pub fn list_system_users() -> Vec<String> {
    let mut users = Vec::new();
    if let Ok(out) = Command::new("dscl").args([".", "-list", "/Users", "UniqueID"]).output() {
        if out.status.success() {
            for line in String::from_utf8_lossy(&out.stdout).lines() {
                let mut it = line.split_whitespace();
                let (Some(name), Some(uid_s)) = (it.next(), it.next()) else {
                    continue;
                };
                if let Ok(uid) = uid_s.parse::<u32>() {
                    if uid >= 500 && !name.starts_with('_') {
                        users.push(name.to_string());
                    }
                }
            }
        }
    }
    users.sort();
    users
}

pub fn show_access_denied_dialog(user: &str) {
    let escaped = user.replace('"', "'");
    let script = format!(
        "display alert \"RustDeskTailscale\" message \"OS user {} is not authorized to launch this application.\" as critical",
        escaped
    );
    let _ = Command::new("osascript").args(["-e", &script]).status();
}

pub fn apply_user_access_policy(policy: &UserAccessPolicy) -> ActionResult {
    let json = serde_json::to_string_pretty(policy).unwrap_or_else(|_| "{}".to_string());
    let b64 = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        json.as_bytes(),
    );
    let script = format!(
        "mkdir -p '/Library/Application Support/RustDeskTailscale' && printf '%s' '{}' | base64 -d > '/Library/Application Support/RustDeskTailscale/allowed-users.json' && chmod 0644 '/Library/Application Support/RustDeskTailscale/allowed-users.json'",
        b64
    );
    run_elevated_shell(&script)
}
