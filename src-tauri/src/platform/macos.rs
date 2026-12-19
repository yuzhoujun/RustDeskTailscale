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

fn user_rustdesk_toml_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| {
        h.join("Library")
            .join("Preferences")
            .join("com.carriez.RustDesk")
            .join("RustDesk2.toml")
    })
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

    RustDeskStatus {
        installed,
        binary_path,
        service_running: installed,
        direct_ip_enabled: parsed.direct_ip_enabled,
        direct_access_port: parsed.direct_access_port,
        port_listening,
        user_config_path: user_path.map(|p| p.to_string_lossy().to_string()),
        service_config_path: None,
        server_config: parsed.server_config,
    }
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

pub fn set_tailscale_unattended(_enabled: bool) -> ActionResult {
    ActionResult::ok("Use macOS Tailscale menu bar app for background login item.", None)
}

pub fn install_rustdesk(_app: Option<&AppHandle>, _cfg: &AppConfig) -> ActionResult {
    ActionResult::err(
        "Install RustDesk via Homebrew (`brew install --cask rustdesk`) or GitHub Releases.",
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
            match fs::write(&path, patched) {
                Ok(_) => ActionResult::ok(format!("Updated {}", path.display()), None),
                Err(e) => ActionResult::err("Failed to write RustDesk2.toml.", Some(e.to_string())),
            }
        }
        Err(e) => ActionResult::err("Failed to patch RustDesk2.toml.", Some(e)),
    }
}

pub fn restart_rustdesk_service() -> ActionResult {
    ActionResult::ok("Restart RustDesk manually from the macOS menu bar if needed.", None)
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

pub fn open_folder(path: &Path) -> ActionResult {
    let _ = fs::create_dir_all(path);
    match Command::new("open").arg(path).spawn() {
        Ok(_) => ActionResult::ok("Opened folder.", None),
        Err(e) => ActionResult::err("Failed to open folder.", Some(e.to_string())),
    }
}
