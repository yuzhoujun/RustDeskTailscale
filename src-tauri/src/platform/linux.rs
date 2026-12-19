use crate::config;
use crate::models::{
    ActionResult, AppConfig, DownloadProgressEvent, FirewallStatus, PowerHealthStatus,
    RustDeskDeployOptions, RustDeskStatus,
};
use crate::rustdesk_toml;
use crate::updater;
use chrono::Local;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;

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

fn user_rustdesk_toml_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("rustdesk").join("config").join("RustDesk2.toml"))
}

fn user_rustdesk_identity_toml_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("rustdesk").join("config").join("RustDesk.toml"))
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

    let check_port = parsed.direct_access_port.unwrap_or(fallback_port);
    let port_listening = Command::new("ss")
        .args(["-ltn"])
        .output()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .contains(&format!(":{}", check_port))
        })
        .unwrap_or(false);

    let has_permanent_password = user_rustdesk_identity_toml_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|raw| rustdesk_toml::has_permanent_password(&raw))
        .unwrap_or(false);

    RustDeskStatus {
        installed,
        binary_path,
        service_running,
        direct_ip_enabled: parsed.direct_ip_enabled,
        direct_access_port: parsed.direct_access_port,
        port_listening,
        user_config_path: user_path.map(|p| p.to_string_lossy().to_string()),
        service_config_path: None,
        server_config: parsed.server_config,
        allow_remote_config_modification: parsed.allow_remote_config_modification,
        verification_method: parsed.verification_method,
        has_permanent_password,
    }
}

pub fn get_firewall_status(port: u16) -> FirewallStatus {
    let out = Command::new("ufw").arg("status").output();
    match out {
        Ok(o) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout).to_string();
            let has_ts = text.contains("tailscale0") && text.contains(&port.to_string());
            FirewallStatus {
                supported: true,
                tailscale_rule_present: has_ts,
                tailscale_rule_port: if has_ts { Some(port) } else { None },
                strict_mode_active: has_ts,
                broad_rustdesk_rules_count: 0,
                details: if has_ts {
                    format!("UFW rule allowing tailscale0 on port {} detected.", port)
                } else {
                    "UFW active; Tailscale-only RustDesk rule not detected.".to_string()
                },
            }
        }
        _ => FirewallStatus {
            supported: false,
            details: "UFW status requires elevated permissions or is not installed.".to_string(),
            ..Default::default()
        },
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

pub fn install_tailscale(app: Option<&AppHandle>) -> ActionResult {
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
            message: Some("curl -fsSL https://tailscale.com/install.sh | sh".to_string()),
        },
    );
    let res = run_elevated_shell("curl -fsSL https://tailscale.com/install.sh | sh");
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

pub fn set_tailscale_unattended(_enabled: bool) -> ActionResult {
    ActionResult::ok("Linux tailscaled runs as a systemd daemon by default.", None)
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
    let Some(path) = user_rustdesk_toml_path() else {
        return ActionResult::err("Could not determine RustDesk config directory.", None);
    };
    let existing = fs::read_to_string(&path).unwrap_or_default();
    if path.exists() {
        let bak = format!(
            "{}.bak_{}",
            path.display(),
            Local::now().format("%Y%m%d-%H%M%S")
        );
        let _ = fs::copy(&path, bak);
    }
    match rustdesk_toml::patch_toml(&existing, opts) {
        Ok(patched) => {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Err(e) = fs::write(&path, patched) {
                return ActionResult::err("Failed to write RustDesk2.toml.", Some(e.to_string()));
            }
            let mut script_parts = Vec::new();
            let mut pw_tmp: Option<PathBuf> = None;
            if let Some(ref pwd) = opts.permanent_password {
                let trimmed = pwd.trim();
                if !trimmed.is_empty() {
                    if let Some(rd_bin) = find_rustdesk_binary() {
                        let tmp = std::env::temp_dir().join(format!(
                            "rdts_pw_{}_{}",
                            std::process::id(),
                            Local::now().format("%Y%m%d%H%M%S%3f")
                        ));
                        if fs::write(&tmp, trimmed.as_bytes()).is_ok() {
                            let tmp_esc = tmp.to_string_lossy().replace('\'', "'\\''");
                            let rd_esc = rd_bin.replace('\'', "'\\''");
                            script_parts.push(format!(
                                "RDTS_PW=$(cat '{tmp}') && rm -f '{tmp}' && '{rd}' --password \"$RDTS_PW\" || true",
                                tmp = tmp_esc,
                                rd = rd_esc
                            ));
                            pw_tmp = Some(tmp);
                        }
                    }
                }
            }
            if opts.apply_tailscale_firewall && find_in_path("ufw").is_some() {
                script_parts.push(format!(
                    "ufw allow in on tailscale0 to any port {}",
                    opts.direct_port
                ));
            }
            script_parts.push("systemctl restart rustdesk || true".to_string());
            let _ = run_elevated_shell(&script_parts.join("\n"));
            if let Some(tmp) = pw_tmp {
                let _ = fs::remove_file(tmp);
            }
            ActionResult::ok(format!("Updated {}", path.display()), None)
        }
        Err(e) => ActionResult::err("Failed to patch RustDesk2.toml.", Some(e)),
    }
}

pub fn restart_rustdesk_service() -> ActionResult {
    let res = run_elevated_shell("systemctl restart rustdesk");
    if res.success {
        ActionResult::ok("Restarted rustdesk systemd service.", None)
    } else {
        res
    }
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

/// Installs/upgrades a downloaded local `.deb` package in-place using app-branded `pkexec`.
pub fn install_local_deb_package(deb_path: &Path) -> ActionResult {
    let escaped = deb_path.to_string_lossy().replace('\'', "'\\''");
    let cmd = format!(
        "dpkg -i '{deb}' || (apt-get update && apt-get install -f -y)",
        deb = escaped
    );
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
