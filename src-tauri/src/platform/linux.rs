use crate::config;
use crate::models::{
    ActionResult, AppConfig, DownloadProgressEvent, FirewallStatus, OpenSshStatus,
    PowerHealthStatus, RdpServerStatus, RustDeskDeployOptions, RustDeskStatus, UserAccessPolicy,
};
use crate::rustdesk_toml;
use crate::updater;
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;

const ROOT_RUSTDESK_TOML: &str = "/root/.config/rustdesk/RustDesk2.toml";
const ROOT_RUSTDESK_IDENTITY_TOML: &str = "/root/.config/rustdesk/RustDesk.toml";

/// Non-secret verification snapshot written by root after an elevated deploy
/// so unprivileged refreshes reflect `/root/.config/rustdesk` and `ufw` accurately.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinuxHostState {
    #[serde(default)]
    ufw_installed: bool,
    #[serde(default)]
    ufw_active: bool,
    #[serde(default)]
    ufw_strict_port: Option<u16>,
    #[serde(default)]
    has_root_password: bool,
    #[serde(default)]
    root_direct_enabled: bool,
    #[serde(default)]
    root_direct_port: Option<u16>,
}

fn linux_host_state_path() -> PathBuf {
    config::app_config_dir().join("linux-host-state.json")
}

fn load_linux_host_state() -> Option<LinuxHostState> {
    let raw = fs::read_to_string(linux_host_state_path()).ok()?;
    serde_json::from_str(&raw).ok()
}

fn current_uid_gid() -> (String, String) {
    let uid = Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "1000".to_string());
    let gid = Command::new("id")
        .arg("-g")
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| uid.clone());
    (uid, gid)
}

fn shell_escape_single(s: &str) -> String {
    s.replace('\'', "'\\''")
}

#[allow(dead_code)]
pub fn is_admin() -> bool {
    Command::new("id")
        .arg("-u")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim() == "0")
        .unwrap_or(false)
}

fn find_in_path(bin: &str) -> Option<String> {
    let out = Command::new("which").arg(bin).output().ok()?;
    if out.status.success() {
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !p.is_empty() {
            return Some(p);
        }
    }
    None
}

pub fn find_tailscale_binary() -> Option<String> {
    for p in ["/usr/bin/tailscale", "/usr/local/bin/tailscale"] {
        if Path::new(p).exists() {
            return Some(p.to_string());
        }
    }
    find_in_path("tailscale")
}

pub fn find_rustdesk_binary() -> Option<String> {
    let cfg = config::load_config();
    let custom = cfg.custom_rustdesk_path.trim();
    if !custom.is_empty() && Path::new(custom).exists() {
        return Some(custom.to_string());
    }
    for p in ["/usr/bin/rustdesk", "/usr/local/bin/rustdesk"] {
        if Path::new(p).exists() {
            return Some(p.to_string());
        }
    }
    find_in_path("rustdesk")
}

pub fn rustdesk_user_config_dir() -> Option<PathBuf> {
    user_rustdesk_toml_path().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn user_rustdesk_toml_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("rustdesk").join("RustDesk2.toml"))
}

fn user_rustdesk_identity_toml_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("rustdesk").join("RustDesk.toml"))
}

fn run_elevated_shell(script_body: &str) -> ActionResult {
    let stamp = format!(
        "{}_{}",
        std::process::id(),
        Local::now().format("%Y%m%d%H%M%S%3f")
    );
    let script_path = std::env::temp_dir().join(format!("rdts_elev_{}.sh", stamp));
    if let Err(e) = fs::write(&script_path, format!("#!/bin/sh\nset -e\n{}\n", script_body)) {
        return ActionResult::err("Failed to write temporary elevation script.", Some(e.to_string()));
    }

    let exe_opt = std::env::current_exe().ok();
    let in_appimage = std::env::var_os("APPIMAGE").is_some()
        || exe_opt
            .as_ref()
            .map(|p| p.to_string_lossy().contains("/.mount_"))
            .unwrap_or(false);

    let mut cmd = Command::new("pkexec");
    if let Some(ref exe) = exe_opt {
        if !in_appimage && exe.exists() {
            cmd.arg(exe).arg("--run-elevated-sh").arg(&script_path);
        } else {
            cmd.arg("/bin/sh").arg(&script_path);
        }
    } else {
        cmd.arg("/bin/sh").arg(&script_path);
    }

    let out = cmd.output();
    let _ = fs::remove_file(&script_path);

    match out {
        Ok(o) if o.status.success() => ActionResult::ok("Elevated task completed.", None),
        Ok(o) if matches!(o.status.code(), Some(126) | Some(127)) => ActionResult {
            success: false,
            message: "Administrator authorization (polkit) was cancelled.".to_string(),
            details: None,
            needs_elevation_cancelled: true,
        },
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
            ActionResult::err(
                "Elevated task failed.",
                if err.is_empty() {
                    Some(format!("Exit code: {:?}", o.status.code()))
                } else {
                    Some(err)
                },
            )
        }
        Err(e) => ActionResult::err("Failed to run pkexec.", Some(e.to_string())),
    }
}

pub fn get_configured_direct_port(fallback_port: u16) -> u16 {
    if let Some(p) = load_linux_host_state().and_then(|s| s.root_direct_port) {
        if p > 0 {
            return p;
        }
    }
    user_rustdesk_toml_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| rustdesk_toml::inspect_toml(&raw).direct_access_port)
        .unwrap_or(fallback_port)
}

pub fn get_rustdesk_status(fallback_port: u16) -> RustDeskStatus {
    let binary_path = find_rustdesk_binary();
    let installed = binary_path.is_some();
    let service_running = Command::new("systemctl")
        .args(["is-active", "--quiet", "rustdesk"])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);

    let user_path = user_rustdesk_toml_path();
    let parsed = user_path
        .as_ref()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|raw| rustdesk_toml::inspect_toml(&raw))
        .unwrap_or_default();

    let host_state = load_linux_host_state().unwrap_or_default();
    let direct_ip_enabled = parsed.direct_ip_enabled || host_state.root_direct_enabled;
    let direct_access_port = host_state.root_direct_port.or(parsed.direct_access_port);

    let check_port = direct_access_port.unwrap_or(fallback_port);
    let port_listening = Command::new("ss")
        .args(["-ltn"])
        .output()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .contains(&format!(":{}", check_port))
        })
        .unwrap_or(false);

    let user_has_password = user_rustdesk_identity_toml_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|raw| rustdesk_toml::has_permanent_password(&raw))
        .unwrap_or(false);

    let root_has_password = if is_admin() {
        fs::read_to_string(ROOT_RUSTDESK_IDENTITY_TOML)
            .map(|raw| rustdesk_toml::has_permanent_password(&raw))
            .unwrap_or(false)
    } else {
        host_state.has_root_password
    };

    let version = detect_rustdesk_version(binary_path.as_deref());
    RustDeskStatus {
        installed,
        binary_path,
        version,
        service_running,
        direct_ip_enabled,
        direct_access_port,
        port_listening,
        user_config_path: user_path.map(|p| p.to_string_lossy().to_string()),
        service_config_path: Some(ROOT_RUSTDESK_TOML.to_string()),
        server_config: parsed.server_config,
        allow_remote_config_modification: parsed.allow_remote_config_modification,
        verification_method: parsed.verification_method,
        has_permanent_password: user_has_password || root_has_password,
        enable_privacy_mode: parsed.enable_privacy_mode,
        privacy_mode_impl: parsed.privacy_mode_impl,
        privacy_mode_configured: parsed.privacy_mode_configured,
        virtual_display_driver_installed: false,
        virtual_display_inf_available: false,
    }
}

pub fn install_virtual_display_driver() -> ActionResult {
    ActionResult::err(
        "RustDesk virtual display driver installation is Windows-only.",
        None,
    )
}

pub fn get_firewall_status(port: u16) -> FirewallStatus {
    let out = Command::new("ufw")
        .env("LANGUAGE", "C")
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .arg("status")
        .output();
    match out {
        Ok(o) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout).to_string();
            let active = text.lines().any(|l| {
                let t = l.trim();
                t.eq_ignore_ascii_case("Status: active")
                    || t.replace(' ', "") == "状态：激活"
                    || t.replace(' ', "") == "状态:激活"
            });
            let has_ts = text
                .lines()
                .any(|l| l.contains("tailscale0") && l.contains(&port.to_string()));
            FirewallStatus {
                supported: true,
                tailscale_rule_present: has_ts,
                tailscale_rule_port: if has_ts { Some(port) } else { None },
                strict_mode_active: active && has_ts,
                broad_rustdesk_rules_count: 0,
                details: if active && has_ts {
                    format!("UFW rule allowing tailscale0 on port {} detected.", port)
                } else if has_ts {
                    format!(
                        "UFW rule added on tailscale0:{}, but UFW is currently inactive.",
                        port
                    )
                } else if active {
                    "UFW active; Tailscale-only RustDesk rule not detected.".to_string()
                } else {
                    "UFW is installed but inactive.".to_string()
                },
            }
        }
        _ => {
            if let Some(state) = load_linux_host_state() {
                if state.ufw_installed {
                    let rule_matches = state.ufw_strict_port == Some(port);
                    let strict_active = state.ufw_active && rule_matches;
                    let details = if strict_active {
                        format!("UFW Tailscale-only rule verified on port {}.", port)
                    } else if rule_matches {
                        format!(
                            "UFW rule added on tailscale0:{}, but UFW is currently inactive.",
                            port
                        )
                    } else if state.ufw_active {
                        "UFW active; Tailscale-only RustDesk rule not verified for this port."
                            .to_string()
                    } else {
                        "UFW is installed but inactive.".to_string()
                    };
                    return FirewallStatus {
                        supported: true,
                        tailscale_rule_present: rule_matches,
                        tailscale_rule_port: if rule_matches { Some(port) } else { None },
                        strict_mode_active: strict_active,
                        broad_rustdesk_rules_count: 0,
                        details,
                    };
                }
            }
            FirewallStatus {
                supported: false,
                details: "Run Apply Configuration (admin) to verify and configure UFW.".to_string(),
                ..Default::default()
            }
        }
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

pub fn detect_rustdesk_version(binary_path: Option<&str>) -> Option<String> {
    if let Ok(out) = Command::new("dpkg-query")
        .args(["-W", "-f=${Version}", "rustdesk"])
        .output()
    {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let clean = raw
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
                return Some(clean);
            }
        }
    }
    let bin = binary_path?;
    let out = Command::new(bin).arg("--version").output().ok()?;
    let raw = String::from_utf8_lossy(&out.stdout);
    let clean = raw
        .lines()
        .next()
        .unwrap_or("")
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

pub fn install_tailscale(app: Option<&AppHandle>) -> ActionResult {
    let apt_installed = Command::new("dpkg")
        .args(["-s", "tailscale"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let shell_cmd = if apt_installed {
        "apt-get update && apt-get install --only-upgrade -y tailscale"
    } else {
        "curl -fsSL https://tailscale.com/install.sh | sh"
    };
    updater::emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-ts".to_string(),
            filename: "Tailscale".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: None,
            speed_bps: 0.0,
            stage: "installing".to_string(),
            message: Some(shell_cmd.to_string()),
        },
    );
    let res = run_elevated_shell(shell_cmd);
    updater::emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-ts".to_string(),
            filename: "Tailscale".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: if res.success { Some(100.0) } else { None },
            speed_bps: 0.0,
            stage: if res.success { "done" } else { "error" }.to_string(),
            message: if res.success { None } else { Some(res.message.clone()) },
        },
    );
    if res.success {
        ActionResult::ok("Official Tailscale installed.", None)
    } else {
        res
    }
}

pub fn start_tailscale_login() -> ActionResult {
    let bin = find_tailscale_binary().unwrap_or_else(|| "tailscale".to_string());
    match Command::new("pkexec").args([&bin, "up"]).spawn() {
        Ok(_) => ActionResult::ok("Started `pkexec tailscale up`.", None),
        Err(e) => ActionResult::err("Failed to start tailscale login.", Some(e.to_string())),
    }
}

pub fn set_tailscale_unattended(
    _enabled: bool,
    _delayed_auto: bool,
    _install_watchdog: bool,
) -> ActionResult {
    ActionResult::ok("Linux tailscaled runs as a systemd daemon by default.", None)
}

pub fn get_tailscale_boot_status() -> (Option<String>, Option<bool>) {
    (None, None)
}

pub fn get_tailscale_boot_event_7001_summary() -> Option<String> {
    None
}

pub fn install_rustdesk(app: Option<&AppHandle>, cfg: &AppConfig) -> ActionResult {
    let deb_path = match updater::download_rustdesk_linux_deb(app, cfg) {
        Ok(p) => p,
        Err(e) => {
            updater::emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "install-rd".to_string(),
                    filename: "RustDesk".to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: None,
                    speed_bps: 0.0,
                    stage: "error".to_string(),
                    message: Some(e.clone()),
                },
            );
            return ActionResult::err("Failed to download RustDesk .deb package.", Some(e));
        }
    };

    let fname = deb_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("rustdesk.deb")
        .to_string();

    updater::emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-rd".to_string(),
            filename: fname.clone(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: Some(100.0),
            speed_bps: 0.0,
            stage: "installing".to_string(),
            message: None,
        },
    );

    let escaped = deb_path.to_string_lossy().replace('\'', "'\\''");
    let install_cmd = format!("apt-get update && apt-get install -y '{}'", escaped);
    let res = run_elevated_shell(&install_cmd);
    let _ = fs::remove_file(&deb_path);

    updater::emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-rd".to_string(),
            filename: fname,
            downloaded_bytes: 0,
            total_bytes: None,
            percent: if res.success { Some(100.0) } else { None },
            speed_bps: 0.0,
            stage: if res.success { "done" } else { "error" }.to_string(),
            message: if res.success { None } else { Some(res.message.clone()) },
        },
    );
    if res.success {
        ActionResult::ok("Official RustDesk installed.", None)
    } else {
        res
    }
}

pub fn deploy_rustdesk_config(opts: &RustDeskDeployOptions) -> ActionResult {
    if opts.direct_port == 0 {
        return ActionResult::err("Direct access port must be between 1 and 65535.", None);
    }

    let requested_pwd = opts
        .permanent_password
        .as_deref()
        .filter(|s| !s.is_empty());
    if let Some(pwd) = requested_pwd {
        if let Err(e) = rustdesk_toml::validate_permanent_password(pwd) {
            return ActionResult::err(e, None);
        }
    }

    let Some(user_toml_path) = user_rustdesk_toml_path() else {
        return ActionResult::err("Could not determine RustDesk config directory.", None);
    };
    let Some(user_dir) = user_toml_path.parent() else {
        return ActionResult::err("Could not determine RustDesk config directory.", None);
    };

    // Build a sanitized copy of options (never write plaintext password to JSON).
    let mut sanitized_opts = opts.clone();
    sanitized_opts.permanent_password = None;
    let opts_json = match serde_json::to_string_pretty(&sanitized_opts) {
        Ok(j) => j,
        Err(e) => return ActionResult::err("Failed to serialize options.", Some(e.to_string())),
    };

    let existing_user = fs::read_to_string(&user_toml_path).unwrap_or_default();
    let fallback_patched = match rustdesk_toml::patch_toml(&existing_user, &sanitized_opts) {
        Ok(p) => p,
        Err(e) => return ActionResult::err("Failed to patch RustDesk2.toml.", Some(e)),
    };

    let stamp = format!(
        "{}_{}",
        std::process::id(),
        Local::now().format("%Y%m%d%H%M%S%3f")
    );
    let temp_dir = std::env::temp_dir();
    let opts_tmp = temp_dir.join(format!("rdts_opts_{}.json", stamp));
    let fallback_tmp = temp_dir.join(format!("rdts_toml_{}.toml", stamp));
    let mut pw_tmp: Option<PathBuf> = None;

    if let Err(e) = fs::write(&opts_tmp, opts_json.as_bytes()) {
        return ActionResult::err("Failed to write temporary options file.", Some(e.to_string()));
    }
    if let Err(e) = fs::write(&fallback_tmp, fallback_patched.as_bytes()) {
        let _ = fs::remove_file(&opts_tmp);
        return ActionResult::err("Failed to write temporary config file.", Some(e.to_string()));
    }

    if let Some(pwd) = requested_pwd {
        if find_rustdesk_binary().is_none() {
            let _ = fs::remove_file(&opts_tmp);
            let _ = fs::remove_file(&fallback_tmp);
            return ActionResult::err(
                "RustDesk binary not found; cannot set permanent password.",
                None,
            );
        }
        let tmp = temp_dir.join(format!("rdts_pw_{}", stamp));
        if let Err(e) = fs::write(&tmp, pwd.as_bytes()) {
            let _ = fs::remove_file(&opts_tmp);
            let _ = fs::remove_file(&fallback_tmp);
            return ActionResult::err(
                "Failed to prepare temporary password file.",
                Some(e.to_string()),
            );
        }
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        pw_tmp = Some(tmp);
    }

    let (uid, gid) = current_uid_gid();
    let exe_opt = std::env::current_exe().ok();
    let in_appimage = std::env::var_os("APPIMAGE").is_some()
        || exe_opt
            .as_ref()
            .map(|p| p.to_string_lossy().contains("/.mount_"))
            .unwrap_or(false);

    let bak_stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    let user_dir_esc = shell_escape_single(&user_dir.to_string_lossy());
    let user_toml_esc = shell_escape_single(&user_toml_path.to_string_lossy());
    let root_toml_esc = shell_escape_single(ROOT_RUSTDESK_TOML);
    let root_id_esc = shell_escape_single(ROOT_RUSTDESK_IDENTITY_TOML);
    let opts_tmp_esc = shell_escape_single(&opts_tmp.to_string_lossy());
    let fallback_tmp_esc = shell_escape_single(&fallback_tmp.to_string_lossy());
    let state_path = linux_host_state_path();
    let state_dir_esc = shell_escape_single(
        &state_path
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| ".".to_string()),
    );
    let state_path_esc = shell_escape_single(&state_path.to_string_lossy());

    let mut script_parts = Vec::new();
    script_parts.push(format!("mkdir -p /root/.config/rustdesk '{}'", user_dir_esc));

    // Backup existing configs before patching.
    script_parts.push(format!(
        "if [ -f '{rt}' ]; then cp -a '{rt}' '{rt}.bak_{bak}'; fi",
        rt = root_toml_esc,
        bak = bak_stamp
    ));
    script_parts.push(format!(
        "if [ -f '{ut}' ]; then cp -a '{ut}' '{ut}.bak_{bak}'; chown '{uid}:{gid}' '{ut}.bak_{bak}'; fi",
        ut = user_toml_esc,
        bak = bak_stamp,
        uid = uid,
        gid = gid
    ));

    // Patch BOTH root (service) and user RustDesk2.toml atomically inside the elevated step.
    if let Some(ref exe) = exe_opt {
        if !in_appimage && exe.exists() {
            let exe_esc = shell_escape_single(&exe.to_string_lossy());
            script_parts.push(format!(
                "'{exe}' --apply-toml '{rt}' '{opts}'",
                exe = exe_esc,
                rt = root_toml_esc,
                opts = opts_tmp_esc
            ));
            script_parts.push(format!(
                "'{exe}' --apply-toml '{ut}' '{opts}'",
                exe = exe_esc,
                ut = user_toml_esc,
                opts = opts_tmp_esc
            ));
        } else {
            script_parts.push(format!("cp '{fb}' '{rt}'", fb = fallback_tmp_esc, rt = root_toml_esc));
            script_parts.push(format!("cp '{fb}' '{ut}'", fb = fallback_tmp_esc, ut = user_toml_esc));
        }
    } else {
        script_parts.push(format!("cp '{fb}' '{rt}'", fb = fallback_tmp_esc, rt = root_toml_esc));
        script_parts.push(format!("cp '{fb}' '{ut}'", fb = fallback_tmp_esc, ut = user_toml_esc));
    }
    script_parts.push(format!(
        "chown '{uid}:{gid}' '{ud}' '{ut}'",
        uid = uid,
        gid = gid,
        ud = user_dir_esc,
        ut = user_toml_esc
    ));

    // Set permanent password strictly (never swallow failures) and verify persistence in root config.
    if let Some(ref tmp) = pw_tmp {
        let rd_bin = find_rustdesk_binary().unwrap_or_else(|| "/usr/bin/rustdesk".to_string());
        let tmp_esc = shell_escape_single(&tmp.to_string_lossy());
        let rd_esc = shell_escape_single(&rd_bin);
        script_parts.push(format!(
            "RDTS_PW=$(cat '{tmp}')\nrm -f '{tmp}'\nsystemctl stop rustdesk >/dev/null 2>&1 || true\nHOME=/root '{rd}' --password \"$RDTS_PW\"\nunset RDTS_PW\nif [ ! -f '{rid}' ] || ! grep -Eq \"^password[[:space:]]*=[[:space:]]*['\\\"][^'\\\"]+['\\\"]\" '{rid}'; then\n  echo \"RustDesk did not persist the permanent password. Check password rules or set it in RustDesk Settings -> Security.\" >&2\n  exit 1\nfi",
            tmp = tmp_esc,
            rd = rd_esc,
            rid = root_id_esc
        ));
    }

    // Apply UFW rule only (do NOT force-enable ufw to avoid SSH lockout on remote servers).
    if opts.apply_tailscale_firewall {
        script_parts.push(format!(
            "if command -v ufw >/dev/null 2>&1; then ufw allow in on tailscale0 to any port {} >/dev/null; fi",
            opts.direct_port
        ));
    }

    // Restart RustDesk service cleanly if systemd unit exists.
    script_parts.push(
        "if systemctl list-unit-files rustdesk.service >/dev/null 2>&1; then systemctl restart rustdesk; fi\nsleep 1"
            .to_string(),
    );

    // Record zero-secret host verification snapshot readable by unprivileged UI refreshes.
    script_parts.push(format!(
        r#"HAS_ROOT_PWD=false
if [ -f '{rid}' ] && grep -Eq "^password[[:space:]]*=[[:space:]]*['\"][^'\"]+['\"]" '{rid}'; then HAS_ROOT_PWD=true; fi
ROOT_DIRECT_ENABLED=false
if [ -f '{rt}' ] && grep -Eq "^direct-server[[:space:]]*=[[:space:]]*['\"]?[Yy]" '{rt}'; then ROOT_DIRECT_ENABLED=true; fi
UFW_INSTALLED=false
UFW_ACTIVE=false
UFW_STRICT_PORT=null
if command -v ufw >/dev/null 2>&1; then
  UFW_INSTALLED=true
  UFW_OUT=$(LANGUAGE=C LC_ALL=C LANG=C ufw status 2>/dev/null || true)
  if printf '%s\n' "$UFW_OUT" | grep -qiE "^Status:[[:space:]]*active|^状态[：:][[:space:]]*激活"; then
    UFW_ACTIVE=true
    if printf '%s\n' "$UFW_OUT" | grep "tailscale0" | grep -q "{port}"; then UFW_STRICT_PORT={port}; fi
  else
    UFW_ADDED=$(LANGUAGE=C LC_ALL=C LANG=C ufw show added 2>/dev/null || true)
    if printf '%s\n' "$UFW_ADDED" | grep "tailscale0" | grep -q "{port}"; then UFW_STRICT_PORT={port}; fi
  fi
fi
mkdir -p '{sdir}'
cat > '{spath}' <<EOF
{{"ufwInstalled":$UFW_INSTALLED,"ufwActive":$UFW_ACTIVE,"ufwStrictPort":$UFW_STRICT_PORT,"hasRootPassword":$HAS_ROOT_PWD,"rootDirectEnabled":$ROOT_DIRECT_ENABLED,"rootDirectPort":{port}}}
EOF
chown '{uid}:{gid}' '{sdir}' '{spath}'
chmod 644 '{spath}'"#,
        rid = root_id_esc,
        rt = root_toml_esc,
        port = opts.direct_port,
        sdir = state_dir_esc,
        spath = state_path_esc,
        uid = uid,
        gid = gid,
    ));

    let res = run_elevated_shell(&script_parts.join("\n"));

    let _ = fs::remove_file(&opts_tmp);
    let _ = fs::remove_file(&fallback_tmp);
    if let Some(tmp) = pw_tmp {
        let _ = fs::remove_file(tmp);
    }

    if !res.success {
        return res;
    }

    ActionResult::ok(
        format!(
            "Updated {} and {}",
            ROOT_RUSTDESK_TOML,
            user_toml_path.display()
        ),
        None,
    )
}

pub fn restart_rustdesk_service() -> ActionResult {
    let res = run_elevated_shell("systemctl restart rustdesk");
    if res.success {
        ActionResult::ok("Restarted rustdesk systemd service.", None)
    } else {
        res
    }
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
    let target = format!("{}:{}", ip.trim(), port);
    for bin in ["xfreerdp3", "xfreerdp", "wlfreerdp"] {
        if let Some(path) = find_in_path(bin) {
            let mut cmd = Command::new(path);
            cmd.args([
                &format!("/v:{}", target),
                "/dynamic-resolution",
                "+clipboard",
                "/cert:ignore",
            ]);
            match quality.trim().to_ascii_lowercase().as_str() {
                "low_bw" => {
                    cmd.args([
                        "/bpp:16",
                        "+compression",
                        "+bitmap-cache",
                        "-wallpaper",
                        "-themes",
                        "-window-drag",
                        "-menu-anims",
                        "-fonts",
                    ]);
                }
                "quality" => {
                    cmd.args(["/bpp:32", "+compression", "+bitmap-cache", "+fonts", "/network:lan"]);
                }
                _ => {
                    cmd.args([
                        "/bpp:24",
                        "+compression",
                        "+bitmap-cache",
                        "-wallpaper",
                        "-themes",
                        "-window-drag",
                        "-menu-anims",
                        "+fonts",
                    ]);
                }
            }
            if let Some((user, pass)) = cred {
                if !user.trim().is_empty() {
                    cmd.arg(format!("/u:{}", user.trim()));
                }
                if !pass.is_empty() {
                    cmd.arg(format!("/p:{}", pass));
                }
            }
            return match cmd.spawn() {
                Ok(_) => ActionResult::ok(format!("Launched {} to {}", bin, target), None),
                Err(e) => ActionResult::err(format!("Failed to launch {}.", bin), Some(e.to_string())),
            };
        }
    }
    if let Some(path) = find_in_path("remmina") {
        let url = match cred {
            Some((user, _)) if !user.trim().is_empty() => format!("rdp://{}@{}", user.trim(), target),
            _ => format!("rdp://{}", target),
        };
        return match Command::new(path)
            .args(["-c", &url])
            .spawn()
        {
            Ok(_) => ActionResult::ok(format!("Launched remmina to {}", target), None),
            Err(e) => ActionResult::err("Failed to launch remmina.", Some(e.to_string())),
        };
    }
    ActionResult::err(
        "No RDP client found.",
        Some("Install freerdp2-x11 or remmina (e.g. sudo apt install remmina).".to_string()),
    )
}

pub fn get_openssh_status() -> OpenSshStatus {
    let installed = find_in_path("sshd").is_some() || Path::new("/usr/sbin/sshd").exists();
    let running = Command::new("systemctl")
        .args(["is-active", "--quiet", "ssh"])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
        || Command::new("systemctl")
            .args(["is-active", "--quiet", "sshd"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    let details = if running {
        "OpenSSH Server (ssh) is running.".to_string()
    } else if installed {
        "OpenSSH Server is installed but stopped.".to_string()
    } else {
        "OpenSSH Server is not installed.".to_string()
    };
    OpenSshStatus {
        supported: true,
        installed,
        running,
        port: 22,
        details,
    }
}

pub fn install_openssh_server(tailscale_only_fw: bool) -> ActionResult {
    let mut parts = vec![
        "apt-get update && apt-get install -y openssh-server".to_string(),
        "systemctl enable --now ssh || systemctl enable --now sshd".to_string(),
    ];
    if tailscale_only_fw {
        parts.push(
            "if command -v ufw >/dev/null 2>&1; then ufw allow in on tailscale0 to any port 22 >/dev/null; fi"
                .to_string(),
        );
    }
    let res = run_elevated_shell(&parts.join("\n"));
    if res.success {
        ActionResult::ok("OpenSSH Server enabled.", None)
    } else {
        res
    }
}

pub fn get_rdp_server_status() -> RdpServerStatus {
    let installed = find_in_path("xrdp").is_some() || Path::new("/usr/sbin/xrdp").exists();
    let running = Command::new("systemctl")
        .args(["is-active", "--quiet", "xrdp"])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    let details = if running {
        "xrdp is running on port 3389.".to_string()
    } else if installed {
        "xrdp is installed but stopped.".to_string()
    } else {
        "xrdp is not installed.".to_string()
    };
    RdpServerStatus {
        supported: true,
        installed,
        running,
        port: 3389,
        details,
    }
}

pub fn install_rdp_server(tailscale_only_fw: bool) -> ActionResult {
    let mut parts = vec![
        "apt-get update && apt-get install -y xrdp".to_string(),
        "adduser xrdp ssl-cert >/dev/null 2>&1 || true".to_string(),
        "systemctl enable --now xrdp".to_string(),
    ];
    if tailscale_only_fw {
        parts.push(
            "if command -v ufw >/dev/null 2>&1; then ufw allow in on tailscale0 to any port 3389 >/dev/null; fi"
                .to_string(),
        );
    }
    let res = run_elevated_shell(&parts.join("\n"));
    if res.success {
        ActionResult::ok("xrdp enabled on port 3389.", None)
    } else {
        res
    }
}

pub fn open_rustdesk_app() -> ActionResult {
    let Some(bin) = find_rustdesk_binary() else {
        return ActionResult::err("RustDesk is not installed.", None);
    };
    match Command::new(&bin).spawn() {
        Ok(_) => ActionResult::ok("Opened RustDesk.", None),
        Err(e) => ActionResult::err("Failed to open RustDesk.", Some(e.to_string())),
    }
}

pub fn open_power_settings() -> ActionResult {
    ActionResult::err("Open your desktop environment's Power settings manually.", None)
}

/// Checks whether the active Linux desktop session hosts a StatusNotifierWatcher (system tray).
/// Works across GNOME, KDE Plasma, XFCE (Xubuntu), Cinnamon, MATE, and xrdp sessions.
pub fn is_system_tray_available() -> bool {
    if let Ok(out) = Command::new("gdbus")
        .args([
            "call",
            "--session",
            "--dest",
            "org.freedesktop.DBus",
            "--object-path",
            "/org/freedesktop/DBus",
            "--method",
            "org.freedesktop.DBus.NameHasOwner",
            "org.kde.StatusNotifierWatcher",
        ])
        .output()
    {
        if out.status.success() {
            return String::from_utf8_lossy(&out.stdout).contains("true");
        }
    }

    if let Ok(out) = Command::new("dbus-send")
        .args([
            "--session",
            "--print-reply",
            "--dest=org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus.NameHasOwner",
            "string:org.kde.StatusNotifierWatcher",
        ])
        .output()
    {
        if out.status.success() {
            return String::from_utf8_lossy(&out.stdout).contains("boolean true");
        }
    }

    false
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
    if let Ok(raw) = fs::read_to_string("/etc/passwd") {
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let parts: Vec<&str> = trimmed.split(':').collect();
            if parts.len() < 7 {
                continue;
            }
            let name = parts[0].trim();
            let uid = parts[2].trim().parse::<u32>().unwrap_or(0);
            let shell = parts[6].trim();
            if uid >= 1000
                && uid < 65534
                && !shell.ends_with("/nologin")
                && !shell.ends_with("/false")
                && !name.is_empty()
                && !users.iter().any(|u: &String| u == name)
            {
                users.push(name.to_string());
            }
        }
    }
    users.sort();
    users
}

pub fn show_access_denied_dialog(user: &str) {
    let msg = format!(
        "当前系统用户 \"{}\" 无权启动 RustDeskTailscale。请联系管理员将此账户加入白名单。",
        user
    );
    let ok = Command::new("zenity")
        .args(["--error", "--title=RustDeskTailscale", "--text", &msg])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ok {
        let _ = Command::new("kdialog")
            .args(["--title", "RustDeskTailscale", "--error", &msg])
            .status();
    }
}

fn build_linux_access_shell_script(policy: &UserAccessPolicy) -> String {
    let policy_json = serde_json::to_string_pretty(policy).unwrap_or_else(|_| "{}".to_string());
    let policy_b64 = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        policy_json.as_bytes(),
    );
    let mut script = format!(
        "mkdir -p /etc/rustdesk-tailscale\n\
printf '%s' '{b64}' | base64 -d > /etc/rustdesk-tailscale/allowed-users.json\n\
chown root:root /etc/rustdesk-tailscale/allowed-users.json\n\
chmod 0644 /etc/rustdesk-tailscale/allowed-users.json\n\
TARGETS=''\n\
for b in /usr/bin/rustdesk-tailscale /usr/bin/RustDeskTailscale; do\n\
  [ -f \"$b\" ] && TARGETS=\"$TARGETS $b\"\n\
done\n\
DESKTOPS=''\n\
for d in /usr/share/applications/*RustDeskTailscale*.desktop /usr/share/applications/*rustdesk-tailscale*.desktop; do\n\
  [ -f \"$d\" ] && DESKTOPS=\"$DESKTOPS $d\"\n\
done\n",
        b64 = policy_b64
    );

    if policy.enabled {
        let members = policy.allowed_users.join(",");
        script.push_str(&format!(
            "groupadd -f rustdesktailscale\n\
if command -v gpasswd >/dev/null 2>&1; then gpasswd -M '{members}' rustdesktailscale || true; fi\n\
for b in $TARGETS; do\n\
  chown root:rustdesktailscale \"$b\"\n\
  chmod 0750 \"$b\"\n\
  if command -v setfacl >/dev/null 2>&1; then\n\
    setfacl -b \"$b\" || true\n",
            members = members
        ));
        for u in &policy.allowed_users {
            script.push_str(&format!(
                "    setfacl -m 'u:{u}:rx' \"$b\" || true\n",
                u = u
            ));
        }
        script.push_str("  fi\ndone\n");

        if policy.restrict_shortcuts {
            script.push_str(
                "for d in $DESKTOPS; do\n\
  chown root:rustdesktailscale \"$d\"\n\
  chmod 0640 \"$d\"\n\
  if command -v setfacl >/dev/null 2>&1; then\n\
    setfacl -b \"$d\" || true\n",
            );
            for u in &policy.allowed_users {
                script.push_str(&format!(
                    "    setfacl -m 'u:{u}:r' \"$d\" || true\n",
                    u = u
                ));
            }
            script.push_str("  fi\ndone\n");
        } else {
            script.push_str(
                "for d in $DESKTOPS; do\n\
  chown root:root \"$d\"\n\
  chmod 0644 \"$d\"\n\
  if command -v setfacl >/dev/null 2>&1; then setfacl -b \"$d\" || true; fi\n\
done\n",
            );
        }
    } else {
        script.push_str(
            "for b in $TARGETS; do\n\
  chown root:root \"$b\"\n\
  chmod 0755 \"$b\"\n\
  if command -v setfacl >/dev/null 2>&1; then setfacl -b \"$b\" || true; fi\n\
done\n\
for d in $DESKTOPS; do\n\
  chown root:root \"$d\"\n\
  chmod 0644 \"$d\"\n\
  if command -v setfacl >/dev/null 2>&1; then setfacl -b \"$d\" || true; fi\n\
done\n",
        );
    }

    script.push_str(
        "if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database /usr/share/applications >/dev/null 2>&1 || true; fi\n",
    );
    script
}

pub fn apply_user_access_policy(policy: &UserAccessPolicy) -> ActionResult {
    let script = build_linux_access_shell_script(policy);
    let res = run_elevated_shell(&script);
    if res.success {
        ActionResult::ok(
            if policy.enabled {
                "User access restriction applied."
            } else {
                "User access restriction disabled."
            },
            None,
        )
    } else {
        res
    }
}

/// Installs/upgrades a downloaded local `.deb` package in-place using app-branded `pkexec`.
pub fn install_local_deb_package(deb_path: &Path) -> ActionResult {
    let escaped = deb_path.to_string_lossy().replace('\'', "'\\''");
    let mut cmd = format!(
        "dpkg -i '{deb}' || (apt-get update && apt-get install -f -y)",
        deb = escaped
    );
    let policy = super::load_user_access_policy();
    if policy.enabled {
        cmd.push('\n');
        cmd.push_str(&build_linux_access_shell_script(&policy));
    }
    let res = run_elevated_shell(&cmd);
    if res.success {
        ActionResult::ok("Package upgraded successfully.", None)
    } else {
        res
    }
}

pub fn open_folder(path: &Path) -> ActionResult {
    let _ = fs::create_dir_all(path);
    match Command::new("xdg-open").arg(path).spawn() {
        Ok(_) => ActionResult::ok("Opened folder.", None),
        Err(e) => ActionResult::err("Failed to open folder.", Some(e.to_string())),
    }
}
