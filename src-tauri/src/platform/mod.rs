use crate::models::{
    ActionResult, AppConfig, FirewallStatus, OpenSshStatus, PowerHealthStatus, RdpServerStatus,
    RustDeskDeployOptions, RustDeskStatus,
};
use tauri::AppHandle;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as imp;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as imp;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as imp;

pub fn os_name() -> String {
    std::env::consts::OS.to_string()
}

#[allow(dead_code)]
pub fn is_admin() -> bool {
    imp::is_admin()
}

pub fn find_tailscale_binary() -> Option<String> {
    imp::find_tailscale_binary()
}

pub fn get_rustdesk_status(fallback_port: u16) -> RustDeskStatus {
    imp::get_rustdesk_status(fallback_port)
}

pub fn get_configured_direct_port(fallback_port: u16) -> u16 {
    imp::get_configured_direct_port(fallback_port)
}

pub fn get_firewall_status(port: u16) -> FirewallStatus {
    imp::get_firewall_status(port)
}

pub fn get_power_health() -> PowerHealthStatus {
    imp::get_power_health()
}

pub fn install_tailscale(app: Option<&AppHandle>) -> ActionResult {
    imp::install_tailscale(app)
}

pub fn start_tailscale_login() -> ActionResult {
    imp::start_tailscale_login()
}

pub fn set_tailscale_unattended(enabled: bool) -> ActionResult {
    imp::set_tailscale_unattended(enabled)
}

pub fn install_rustdesk(app: Option<&AppHandle>, cfg: &AppConfig) -> ActionResult {
    imp::install_rustdesk(app, cfg)
}

pub fn deploy_rustdesk_config(opts: &RustDeskDeployOptions) -> ActionResult {
    imp::deploy_rustdesk_config(opts)
}

pub fn restart_rustdesk_service() -> ActionResult {
    imp::restart_rustdesk_service()
}

pub fn connect_rustdesk_target(target: &str) -> ActionResult {
    imp::connect_rustdesk_target(target)
}

pub fn connect_rustdesk_file_transfer(target: &str) -> ActionResult {
    imp::connect_rustdesk_file_transfer(target)
}

pub fn build_rdp_file_content(target: &str, username: Option<&str>, quality: &str) -> String {
    let mut lines = vec![
        format!("full address:s:{}", target),
        "compression:i:1".to_string(),
        "bitmapcachepersistenable:i:1".to_string(),
        "autoreconnection enabled:i:1".to_string(),
        "smart sizing:i:1".to_string(),
        "dynamic resolution:i:1".to_string(),
    ];
    if let Some(u) = username.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("username:s:{}", u));
    }
    match quality.trim().to_ascii_lowercase().as_str() {
        "low_bw" => {
            lines.extend([
                "session bpp:i:16".to_string(),
                "connection type:i:1".to_string(),
                "disable wallpaper:i:1".to_string(),
                "allow font smoothing:i:0".to_string(),
                "allow desktop composition:i:0".to_string(),
                "disable full window drag:i:1".to_string(),
                "disable menu anims:i:1".to_string(),
                "disable themes:i:1".to_string(),
            ]);
        }
        "quality" => {
            lines.extend([
                "session bpp:i:32".to_string(),
                "connection type:i:6".to_string(),
                "disable wallpaper:i:0".to_string(),
                "allow font smoothing:i:1".to_string(),
                "allow desktop composition:i:1".to_string(),
                "disable full window drag:i:0".to_string(),
                "disable menu anims:i:0".to_string(),
                "disable themes:i:0".to_string(),
            ]);
        }
        _ => {
            lines.extend([
                "session bpp:i:24".to_string(),
                "connection type:i:2".to_string(),
                "disable wallpaper:i:1".to_string(),
                "allow font smoothing:i:1".to_string(),
                "allow desktop composition:i:0".to_string(),
                "disable full window drag:i:1".to_string(),
                "disable menu anims:i:1".to_string(),
                "disable themes:i:1".to_string(),
            ]);
        }
    }
    format!("{}\r\n", lines.join("\r\n"))
}

pub fn write_temp_rdp_file(
    host: &str,
    port: u16,
    username: Option<&str>,
    quality: &str,
) -> std::io::Result<std::path::PathBuf> {
    let dir = std::env::temp_dir().join("RustDeskTailscale");
    std::fs::create_dir_all(&dir)?;
    let safe_host: String = host
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '_' })
        .collect();
    let path = dir.join(format!("rdp_{}_{}.rdp", safe_host, port));
    let target = format!("{}:{}", host.trim(), port);
    let content = build_rdp_file_content(&target, username, quality);
    std::fs::write(&path, content)?;
    Ok(path)
}

pub fn connect_rdp_target(
    ip: &str,
    port: u16,
    cred: Option<(&str, &str)>,
    quality: &str,
) -> ActionResult {
    imp::connect_rdp_target(ip, port, cred, quality)
}

pub fn get_openssh_status() -> OpenSshStatus {
    imp::get_openssh_status()
}

pub fn install_openssh_server(tailscale_only_fw: bool) -> ActionResult {
    imp::install_openssh_server(tailscale_only_fw)
}

pub fn get_rdp_server_status() -> RdpServerStatus {
    imp::get_rdp_server_status()
}

pub fn install_rdp_server(tailscale_only_fw: bool) -> ActionResult {
    imp::install_rdp_server(tailscale_only_fw)
}

pub fn open_rustdesk_app() -> ActionResult {
    imp::open_rustdesk_app()
}

pub fn open_power_settings() -> ActionResult {
    imp::open_power_settings()
}

pub fn open_folder(path: &std::path::Path) -> ActionResult {
    imp::open_folder(path)
}

pub fn is_system_tray_available() -> bool {
    imp::is_system_tray_available()
}

#[cfg(target_os = "linux")]
pub fn install_local_deb_package(deb_path: &std::path::Path) -> ActionResult {
    imp::install_local_deb_package(deb_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_rdp_profiles_without_passwords() {
        let smooth = build_rdp_file_content("100.64.0.10:3389", Some("alice"), "smooth");
        assert!(smooth.contains("full address:s:100.64.0.10:3389\r\n"));
        assert!(smooth.contains("username:s:alice\r\n"));
        assert!(smooth.contains("session bpp:i:24\r\n"));
        assert!(smooth.contains("disable wallpaper:i:1\r\n"));
        assert!(!smooth.to_lowercase().contains("password"));

        let low = build_rdp_file_content("198.51.100.10:7033", None, "low_bw");
        assert!(low.contains("session bpp:i:16\r\n"));
        assert!(low.contains("allow font smoothing:i:0\r\n"));

        let hi = build_rdp_file_content("100.64.0.10:3389", None, "quality");
        assert!(hi.contains("session bpp:i:32\r\n"));
        assert!(hi.contains("allow desktop composition:i:1\r\n"));
    }
}
