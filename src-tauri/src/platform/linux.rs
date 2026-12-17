use crate::models::{
    ActionResult, AppConfig, FirewallStatus, PowerHealthStatus, RustDeskDeployOptions,
    RustDeskStatus,
};
use crate::rustdesk_toml;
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

pub fn install_tailscale(_app: Option<&AppHandle>) -> ActionResult {
    ActionResult::err(
        "Linux guided installation: run `curl -fsSL https://tailscale.com/install.sh | sh`.",
        Some("https://tailscale.com/download/linux".to_string()),
    )
}

pub fn start_tailscale_login() -> ActionResult {
    let cmd_str = "pkexec tailscale up";
    match Command::new("sh").args(["-c", cmd_str]).spawn() {
        Ok(_) => ActionResult::ok("Started `pkexec tailscale up`.", None),
        Err(e) => ActionResult::err("Failed to start tailscale login.", Some(e.to_string())),
    }
}

pub fn set_tailscale_unattended(_enabled: bool) -> ActionResult {
    ActionResult::ok("Linux tailscaled runs as a systemd daemon by default.", None)
}

pub fn install_rustdesk(_app: Option<&AppHandle>, _cfg: &AppConfig) -> ActionResult {
    ActionResult::err(
        "Install the official .deb package from RustDesk GitHub Releases.",
        Some("https://github.com/rustdesk/rustdesk/releases/latest".to_string()),
    )
}

pub fn deploy_rustdesk_config(opts: &RustDeskDeployOptions) -> ActionResult {
    let Some(path) = user_rustdesk_toml_path() else {
        return ActionResult::err("Could not determine RustDesk config directory.", None);
    };
    let existing = fs::read_to_string(&path).unwrap_or_default();
    match rustdesk_toml::patch_toml(&existing, opts) {
        Ok(patched) => {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Err(e) = fs::write(&path, patched) {
                return ActionResult::err("Failed to write RustDesk2.toml.", Some(e.to_string()));
            }
            let fw_note = if opts.apply_tailscale_firewall {
                format!(
                    " To restrict UFW to Tailscale only, run: `sudo ufw allow in on tailscale0 to any port {}`.",
                    opts.direct_port
                )
            } else {
                String::new()
            };
            ActionResult::ok(
                format!("Updated {}.{}", path.display(), fw_note),
                None,
            )
        }
        Err(e) => ActionResult::err("Failed to patch RustDesk2.toml.", Some(e)),
    }
}

pub fn restart_rustdesk_service() -> ActionResult {
    match Command::new("pkexec")
        .args(["systemctl", "restart", "rustdesk"])
        .status()
    {
        Ok(s) if s.success() => ActionResult::ok("Restarted rustdesk systemd service.", None),
        Ok(s) => ActionResult::err(format!("systemctl exited with code {:?}", s.code()), None),
        Err(e) => ActionResult::err("Failed to restart rustdesk service.", Some(e.to_string())),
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

pub fn open_folder(path: &Path) -> ActionResult {
    let _ = fs::create_dir_all(path);
    match Command::new("xdg-open").arg(path).spawn() {
        Ok(_) => ActionResult::ok("Opened folder.", None),
        Err(e) => ActionResult::err("Failed to open folder.", Some(e.to_string())),
    }
}
