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

pub fn connect_rdp_target(ip: &str, port: u16, cred: Option<(&str, &str)>) -> ActionResult {
    imp::connect_rdp_target(ip, port, cred)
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
