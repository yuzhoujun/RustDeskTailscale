use crate::config;
use crate::i18n;
use crate::models::{
    ActionResult, AppConfig, EnvOverview, LocalePack, LocaleSummary, RustDeskDeployOptions,
    TailscaleStatus,
};
use crate::platform;
use crate::tailscale;
use crate::tray_helper;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    pub exiting: std::sync::atomic::AtomicBool,
}

#[tauri::command]
pub async fn get_env_overview(app: AppHandle) -> Result<EnvOverview, String> {
    let cfg = config::load_config();
    let app_clone = app.clone();
    let overview = tauri::async_runtime::spawn_blocking(move || {
        let ts = tailscale::get_status(&cfg);
        let rd = platform::get_rustdesk_status(cfg.default_port);
        let port = rd.direct_access_port.unwrap_or(cfg.default_port);
        let fw = platform::get_firewall_status(port);
        let pwr = platform::get_power_health();

        let setup_complete = ts.installed
            && ts.logged_in
            && rd.installed
            && rd.service_running
            && rd.direct_ip_enabled
            && (!fw.supported || fw.strict_mode_active);

        let _ = tray_helper::refresh_tray_menu(&app_clone, &ts.peers);

        EnvOverview {
            os: platform::os_name(),
            is_admin: platform::is_admin(),
            tailscale: ts,
            rustdesk: rd,
            firewall: fw,
            power: pwr,
            setup_complete,
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    Ok(overview)
}

#[tauri::command]
pub async fn refresh_peers(app: AppHandle) -> Result<TailscaleStatus, String> {
    let cfg = config::load_config();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let ts = tailscale::get_status(&cfg);
        let _ = tray_helper::refresh_tray_menu(&app_clone, &ts.peers);
        ts
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_app_config() -> AppConfig {
    config::load_config()
}

#[tauri::command]
pub fn save_app_config(cfg: AppConfig) -> Result<ActionResult, String> {
    config::save_config(&cfg)?;
    Ok(ActionResult::ok("Configuration saved.", None))
}

#[tauri::command]
pub fn list_locales() -> Vec<LocaleSummary> {
    i18n::list_locales()
}

#[tauri::command]
pub fn get_locale_pack(code: String) -> LocalePack {
    i18n::get_locale_pack(&code)
}

#[tauri::command]
pub fn open_locales_dir() -> ActionResult {
    let dir = i18n::user_locales_dir();
    platform::open_folder(&dir)
}

#[tauri::command]
pub async fn install_tailscale() -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(platform::install_tailscale)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_tailscale_login() -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(platform::start_tailscale_login)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_tailscale_unattended(enabled: bool) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || platform::set_tailscale_unattended(enabled))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_rustdesk() -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(platform::install_rustdesk)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn deploy_rustdesk_config(opts: RustDeskDeployOptions) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || platform::deploy_rustdesk_config(&opts))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restart_rustdesk_service() -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(platform::restart_rustdesk_service)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn connect_peer(ip: String, port: u16) -> ActionResult {
    if port == 0 {
        return ActionResult::err("Invalid port.", None);
    }
    let target = format!("{}:{}", ip.trim(), port);
    platform::connect_rustdesk_target(&target)
}

#[tauri::command]
pub fn connect_rustdesk_id(id: String) -> ActionResult {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return ActionResult::err("RustDesk ID cannot be empty.", None);
    }
    platform::connect_rustdesk_target(trimmed)
}

#[tauri::command]
pub fn open_rustdesk_app() -> ActionResult {
    platform::open_rustdesk_app()
}

#[tauri::command]
pub fn open_power_settings() -> ActionResult {
    platform::open_power_settings()
}

#[tauri::command]
pub fn open_external_url(app: AppHandle, url: String) -> Result<ActionResult, String> {
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| format!("Failed to open URL: {}", e))?;
    Ok(ActionResult::ok(format!("Opened {}", url), None))
}

#[tauri::command]
pub fn get_autostart_enabled(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
pub fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<ActionResult, String> {
    let mgr = app.autolaunch();
    let res = if enabled {
        mgr.enable()
    } else {
        mgr.disable()
    };
    res.map_err(|e| format!("Failed to update autostart: {}", e))?;
    Ok(ActionResult::ok(
        if enabled {
            "Autostart enabled."
        } else {
            "Autostart disabled."
        },
        None,
    ))
}

#[tauri::command]
pub fn exit_application(app: AppHandle, state: State<AppState>) {
    state
        .exiting
        .store(true, std::sync::atomic::Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.destroy();
    }
    app.exit(0);
}
