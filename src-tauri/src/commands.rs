use crate::config;
use crate::diag_log;
use crate::i18n;
use crate::models::{
    ActionResult, AppConfig, ClashBypassSnippets, CompanionUpdateCheckResult, DetachedTermHandoff,
    DetachedWindowInfo, DetectedEditor, DiagPeerLinkInput, DiagnosticReportResult, EnvOverview,
    FirewallStatus, LocalePack, LocaleSummary, LocalFsListResult, LocalFsRoot, LocalShellProfile,
    LocalShellStartRequest, LocalShellStartResponse, NetcheckReport, OpenSshStatus, PeerInfo,
    PeerProbeResult, PingResult, PowerHealthStatus, RdpServerStatus, RuntimeInfo,
    RustDeskDeployOptions, SaveCredentialInput, SaveDeviceKeyInput, SavedSession,
    SftpEntryDetails, SftpExternalWatchInfo, SftpListResult, SshConfigCandidate, SshConfigHint,
    SshConnectRequest, SshConnectResponse, SshDisplayProbeRequest, SshDisplayProbeResult,
    SshTunnelInfo, SystemHealthResult, TailscaleStatus, TcpEndpointProbeResult, TcpEndpointTarget,
    TransferRequest, UpdateCheckResult, UserAccessPolicy, UserAccessStatus,
    VaultDeviceKeySummary, VaultLockPolicy, VaultSnapshot,
};
use crate::local_fs;
use crate::local_shell;
use crate::network;
use crate::platform;
use crate::ssh_workbench;
use crate::tailscale;
use crate::tray_helper;
use crate::updater;
use crate::vault;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

static DETACHED_WIN_SEQ: AtomicU64 = AtomicU64::new(1);

pub struct AppState {
    pub exiting: AtomicBool,
    pub start_in_tray: AtomicBool,
    pub revealed: AtomicBool,
    pub ui_locale_hint: Mutex<Option<String>>,
    pub cached_peers: Mutex<Vec<PeerInfo>>,
    pub detached_handoffs: Mutex<HashMap<String, DetachedTermHandoff>>,
    pub detached_window_sessions: Mutex<HashMap<String, Vec<String>>>,
    pub detached_window_ready: Mutex<HashSet<String>>,
    pub ssh: ssh_workbench::SshManager,
    pub local_shell: local_shell::LocalShellManager,
    pub vault: vault::VaultManager,
}

#[tauri::command]
pub fn reveal_main_window(app: AppHandle, state: State<AppState>) {
    if !state.start_in_tray.load(Ordering::SeqCst)
        && !state.revealed.swap(true, Ordering::SeqCst)
    {
        crate::show_main_window(&app);
    }
}

#[tauri::command]
pub fn focus_main_window(app: AppHandle) {
    crate::show_main_window(&app);
}

#[tauri::command]
pub fn get_runtime_info() -> RuntimeInfo {
    config::get_runtime_info()
}

#[tauri::command]
pub async fn get_fast_overview(app: AppHandle) -> Result<EnvOverview, String> {
    let cfg = config::load_config();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (ts, rd) = std::thread::scope(|s| {
            let t_handle = s.spawn(|| tailscale::get_status(&cfg));
            let r_handle = s.spawn(|| platform::get_rustdesk_status(cfg.default_port));
            (t_handle.join().unwrap(), r_handle.join().unwrap())
        });

        let _ = tray_helper::refresh_tray_menu(&app_clone, &ts.peers);
        let setup_complete =
            ts.installed && ts.logged_in && rd.installed && rd.service_running && rd.direct_ip_enabled;

        EnvOverview {
            os: platform::os_name(),
            is_admin: false,
            tailscale: ts,
            rustdesk: rd,
            firewall: FirewallStatus {
                supported: cfg!(target_os = "windows"),
                details: "Checking...".to_string(),
                ..Default::default()
            },
            power: PowerHealthStatus::default(),
            setup_complete,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_system_health(port: Option<u16>) -> Result<SystemHealthResult, String> {
    let cfg = config::load_config();
    let target_port = port.unwrap_or(cfg.default_port);
    tauri::async_runtime::spawn_blocking(move || {
        let (firewall, power) = std::thread::scope(|s| {
            let f_handle = s.spawn(|| platform::get_firewall_status(target_port));
            let p_handle = s.spawn(platform::get_power_health);
            (f_handle.join().unwrap(), p_handle.join().unwrap())
        });
        SystemHealthResult { firewall, power }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_env_overview(app: AppHandle) -> Result<EnvOverview, String> {
    let cfg = config::load_config();
    let app_clone = app.clone();
    let overview = tauri::async_runtime::spawn_blocking(move || {
        let (ts, rd, pwr) = std::thread::scope(|s| {
            let t_handle = s.spawn(|| tailscale::get_status(&cfg));
            let r_handle = s.spawn(|| platform::get_rustdesk_status(cfg.default_port));
            let p_handle = s.spawn(platform::get_power_health);
            (
                t_handle.join().unwrap(),
                r_handle.join().unwrap(),
                p_handle.join().unwrap(),
            )
        });
        let port = rd.direct_access_port.unwrap_or(cfg.default_port);
        let fw = platform::get_firewall_status(port);

        let setup_complete = ts.installed
            && ts.logged_in
            && rd.installed
            && rd.service_running
            && rd.direct_ip_enabled
            && (!fw.supported || fw.strict_mode_active);

        let _ = tray_helper::refresh_tray_menu(&app_clone, &ts.peers);

        EnvOverview {
            os: platform::os_name(),
            is_admin: false,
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
pub async fn ping_peer(ip: String) -> Result<PingResult, String> {
    tauri::async_runtime::spawn_blocking(move || tailscale::ping_peer(ip.trim()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_network_diagnostics(
    state: State<'_, AppState>,
    include_custom_hosts: Option<bool>,
) -> Result<ClashBypassSnippets, String> {
    let cfg = config::load_config();
    let custom_hosts: Vec<String> = if include_custom_hosts.unwrap_or(false) {
        state
            .vault
            .snapshot()
            .map(|snap| {
                snap.sessions
                    .into_iter()
                    .filter(|s| s.is_custom_host)
                    .map(|s| s.host.trim().to_string())
                    .filter(|h| h.parse::<std::net::IpAddr>().is_ok())
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let port = platform::get_configured_direct_port(cfg.default_port);
        network::generate_clash_bypass_snippets(port, &custom_hosts)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_tailscale_netcheck() -> Result<NetcheckReport, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let proxy_running = network::detect_proxy_clients()
            .iter()
            .any(|c| c.status == "running");
        let rep = tailscale::run_netcheck(proxy_running);
        if !rep.available {
            diag_log::warn(
                "netcheck",
                format!(
                    "netcheck unavailable: {}",
                    rep.error.as_deref().unwrap_or("unknown")
                ),
            );
        } else {
            let nat_str = match rep.mapping_varies_by_dest_ip {
                Some(true) => "true",
                Some(false) => "false",
                None => "unknown",
            };
            let derp_str = match (
                rep.preferred_derp_code.as_deref(),
                rep.preferred_derp_ms,
            ) {
                (Some(c), Some(ms)) => format!("{}({:.1}ms)", c, ms),
                (Some(c), None) => c.to_string(),
                _ => "-".to_string(),
            };
            diag_log::info(
                "netcheck",
                format!(
                    "udp={} ipv4={} ipv6={} nat_varies={} upnp={} pmp={} pcp={} derp={}",
                    rep.udp,
                    rep.ipv4,
                    rep.ipv6,
                    nat_str,
                    rep.upnp,
                    rep.pmp,
                    rep.pcp,
                    derp_str
                ),
            );
        }
        rep
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn generate_diagnostic_report(
    sanitize: bool,
    peer_pings: Option<Vec<DiagPeerLinkInput>>,
) -> Result<DiagnosticReportResult, String> {
    let cfg = config::load_config();
    let runtime = config::get_runtime_info();
    let pings = peer_pings.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let (ts, rd, pwr, proxies, openssh, rdp, env_details) = std::thread::scope(|s| {
            let t_h = s.spawn(|| tailscale::get_status(&cfg));
            let r_h = s.spawn(|| platform::get_rustdesk_status(cfg.default_port));
            let p_h = s.spawn(platform::get_power_health);
            let px_h = s.spawn(network::detect_proxy_clients);
            let ssh_h = s.spawn(platform::get_openssh_status);
            let rdp_h = s.spawn(platform::get_rdp_server_status);
            let env_h = s.spawn(diag_log::collect_env_details);
            (
                t_h.join().unwrap(),
                r_h.join().unwrap(),
                p_h.join().unwrap(),
                px_h.join().unwrap(),
                ssh_h.join().unwrap(),
                rdp_h.join().unwrap(),
                env_h.join().unwrap(),
            )
        });
        let port = rd.direct_access_port.unwrap_or(cfg.default_port);
        let fw = platform::get_firewall_status(port);
        let proxy_running = proxies.iter().any(|c| c.status == "running");
        let netcheck = tailscale::run_netcheck(proxy_running);
        let logs = diag_log::recent_entries(80);
        let log_count = logs.len();
        let generated_at = chrono::Utc::now().format("%Y-%m-%d %H:%M:%S UTC").to_string();
        let markdown = diag_log::build_diagnostic_report(
            &runtime,
            &env_details,
            &cfg,
            &ts,
            &rd,
            &fw,
            &pwr,
            &netcheck,
            &proxies,
            &openssh,
            &rdp,
            &pings,
            &logs,
            sanitize,
        );
        diag_log::info(
            "diag",
            format!("Generated diagnostic report (sanitize={}, logs={})", sanitize, log_count),
        );
        DiagnosticReportResult {
            markdown,
            sanitized: sanitize,
            log_count,
            generated_at,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pick_diagnostic_save_path(
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let init = local_fs::get_default_download_dir();
        let fallback_name = format!(
            "rustdesktailscale-diag-{}.md",
            chrono::Local::now().format("%Y%m%d-%H%M%S")
        );
        let name = default_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&fallback_name);
        local_fs::pick_save_markdown_file(Some(name), Some(&init))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_diagnostic_report(
    path: String,
    content: String,
) -> Result<ActionResult, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Ok(ActionResult::err("Destination path is required.", None));
    }
    tauri::async_runtime::spawn_blocking(move || {
        match std::fs::write(&trimmed, content.as_bytes()) {
            Ok(_) => {
                diag_log::info("diag", format!("Saved diagnostic report ({} bytes)", content.len()));
                ActionResult::ok("Diagnostic report saved.", Some(trimmed))
            }
            Err(e) => {
                diag_log::error("diag", format!("Failed to save diagnostic report: {}", e));
                ActionResult::err(format!("Failed to save diagnostic report: {}", e), None)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn detect_external_editors() -> Vec<DetectedEditor> {
    ssh_workbench::detect_external_editors()
}

#[tauri::command]
pub async fn check_app_update() -> Result<UpdateCheckResult, String> {
    let cfg = config::load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let res = updater::check_app_update(&cfg);
        if let Some(err) = res.error.as_deref() {
            diag_log::warn("updater", format!("check_app_update error (source={}): {}", res.source, err));
        } else {
            diag_log::info(
                "updater",
                format!(
                    "check_app_update ok: current={} latest={} has_update={} source={}",
                    res.current_version, res.latest_version, res.has_update, res.source
                ),
            );
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_companion_updates() -> Result<CompanionUpdateCheckResult, String> {
    let cfg = config::load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let ts_bin = platform::find_tailscale_binary();
        let ts_installed = ts_bin.is_some();
        let ts_ver = ts_bin
            .as_deref()
            .and_then(tailscale::detect_tailscale_version);

        let rd_bin = platform::find_rustdesk_binary();
        let rd_installed = rd_bin.is_some();
        let rd_ver = platform::detect_rustdesk_version(rd_bin.as_deref());

        updater::check_companion_updates(
            &cfg,
            ts_installed,
            ts_ver.as_deref(),
            rd_installed,
            rd_ver.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn download_and_apply_update(
    app: AppHandle,
    asset_url: String,
    asset_name: String,
    sha256sums_url: Option<String>,
) -> Result<ActionResult, String> {
    let cfg = config::load_config();
    let app_clone = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let r = updater::download_and_apply_update(
            Some(&app_clone),
            &asset_url,
            &asset_name,
            sha256sums_url.as_deref(),
            &cfg,
        );
        if r.success {
            diag_log::info("updater", format!("download_and_apply_update ok: {}", r.message));
        } else {
            diag_log::error("updater", format!("download_and_apply_update failed: {}", r.message));
        }
        r
    })
    .await
    .map_err(|e| e.to_string())?;

    if res.success
        && (res.message == "PORTABLE_UPDATE_READY" || res.message == "INSTALLER_LAUNCHED")
    {
        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(450));
            let state = app_clone.state::<AppState>();
            state.exiting.store(true, Ordering::SeqCst);
            if let Some(w) = app_clone.get_webview_window("main") {
                let _ = w.destroy();
            }
            app_clone.exit(0);
        });
    }

    Ok(res)
}

#[tauri::command]
pub fn get_app_config() -> AppConfig {
    config::load_config()
}

#[tauri::command]
pub fn save_app_config(
    app: AppHandle,
    state: State<AppState>,
    cfg: AppConfig,
) -> Result<ActionResult, String> {
    config::save_config(&cfg)?;
    let peers = state
        .cached_peers
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let _ = tray_helper::refresh_tray_menu(&app, &peers);
    Ok(ActionResult::ok("Configuration saved.", None))
}

#[tauri::command]
pub fn list_locales() -> Vec<LocaleSummary> {
    i18n::list_locales()
}

#[tauri::command]
pub fn get_locale_pack(
    state: State<AppState>,
    code: String,
    hint: Option<String>,
) -> LocalePack {
    if let Some(ref h) = hint {
        if let Ok(mut guard) = state.ui_locale_hint.lock() {
            *guard = Some(h.clone());
        }
    }
    i18n::get_locale_pack(&code, hint.as_deref())
}

#[tauri::command]
pub fn open_locales_dir() -> ActionResult {
    let dir = i18n::user_locales_dir();
    i18n::ensure_external_locales_readme(&dir);
    platform::open_folder(&dir)
}

#[tauri::command]
pub async fn install_tailscale(app: AppHandle) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::install_tailscale(Some(&app));
        if res.success {
            diag_log::info("tailscale", format!("install_tailscale ok: {}", res.message));
        } else if res.needs_elevation_cancelled {
            diag_log::warn("tailscale", "install_tailscale elevation cancelled");
        } else {
            diag_log::error("tailscale", format!("install_tailscale failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_tailscale_login(app: AppHandle) -> Result<ActionResult, String> {
    let cfg = config::load_config();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let initial = tailscale::get_status(&cfg);
        if !initial.installed {
            return ActionResult::err(
                "Tailscale is not installed yet.",
                Some("Install Tailscale first in Step 1.".to_string()),
            );
        }

        if let Some(url) = initial.auth_url {
            let _ = app_clone.opener().open_url(&url, None::<&str>);
            return ActionResult::ok(
                "Opened Tailscale login page in your browser.",
                Some(url),
            );
        }

        if initial.running && initial.logged_in {
            let admin_url = "https://login.tailscale.com/admin/machines".to_string();
            let _ = app_clone.opener().open_url(&admin_url, None::<&str>);
            return ActionResult::ok(
                "Tailscale is already signed in. Opened Admin Console.",
                Some(admin_url),
            );
        }

        let start_res = platform::start_tailscale_login();
        if !start_res.success {
            diag_log::error("tailscale", format!("start_tailscale_login failed: {}", start_res.message));
            return start_res;
        }
        diag_log::info("tailscale", "start_tailscale_login initiated");

        for _ in 0..25 {
            std::thread::sleep(std::time::Duration::from_millis(400));
            let st = tailscale::get_status(&cfg);
            if let Some(url) = st.auth_url {
                let _ = app_clone.opener().open_url(&url, None::<&str>);
                return ActionResult::ok(
                    "Opened Tailscale login page in your browser.",
                    Some(url),
                );
            }
            if st.running && st.logged_in {
                return ActionResult::ok("Tailscale signed in.", None);
            }
        }

        ActionResult::ok(
            "Tailscale login started. Complete authorization when prompted.",
            None,
        )
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_tailscale_unattended(
    enabled: bool,
    delayed_auto: Option<bool>,
    install_watchdog: Option<bool>,
) -> Result<ActionResult, String> {
    let eff_delayed = delayed_auto.unwrap_or(enabled);
    let eff_watchdog = install_watchdog.unwrap_or(enabled);
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::set_tailscale_unattended(enabled, eff_delayed, eff_watchdog);
        if res.success {
            diag_log::info(
                "tailscale",
                format!(
                    "set_tailscale_unattended(enabled={}, delayed={}, watchdog={}) ok",
                    enabled, eff_delayed, eff_watchdog
                ),
            );
        } else if res.needs_elevation_cancelled {
            diag_log::warn("tailscale", "set_tailscale_unattended elevation cancelled");
        } else {
            diag_log::error(
                "tailscale",
                format!(
                    "set_tailscale_unattended(enabled={}, delayed={}, watchdog={}) failed: {}",
                    enabled, eff_delayed, eff_watchdog, res.message
                ),
            );
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_rustdesk(app: AppHandle) -> Result<ActionResult, String> {
    let cfg = config::load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::install_rustdesk(Some(&app), &cfg);
        if res.success {
            diag_log::info("rustdesk", format!("install_rustdesk ok: {}", res.message));
        } else if res.needs_elevation_cancelled {
            diag_log::warn("rustdesk", "install_rustdesk elevation cancelled");
        } else {
            diag_log::error("rustdesk", format!("install_rustdesk failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_rustdesk_virtual_display_driver() -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let res = platform::install_virtual_display_driver();
        if res.success {
            diag_log::info("rustdesk", format!("install_vdd ok: {}", res.message));
        } else {
            diag_log::error("rustdesk", format!("install_vdd failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn deploy_rustdesk_config(opts: RustDeskDeployOptions) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::deploy_rustdesk_config(&opts);
        // Never log permanent_password or server_config.key
        let summary = format!(
            "direct_ip={} port={} apply_fw={} disable_broad={} privacy={:?} impl={:?}",
            opts.enable_direct_ip,
            opts.direct_port,
            opts.apply_tailscale_firewall,
            opts.disable_broad_firewall_rules,
            opts.enable_privacy_mode,
            opts.privacy_mode_impl
        );
        if res.success {
            diag_log::info("deploy", format!("deploy_rustdesk_config ok ({})", summary));
        } else if res.needs_elevation_cancelled {
            diag_log::warn("deploy", format!("deploy_rustdesk_config elevation cancelled ({})", summary));
        } else {
            diag_log::error("deploy", format!("deploy_rustdesk_config failed ({}): {}", summary, res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restart_rustdesk_service() -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let res = platform::restart_rustdesk_service();
        if res.success {
            diag_log::info("rustdesk", "restart_rustdesk_service ok");
        } else {
            diag_log::error("rustdesk", format!("restart_rustdesk_service failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reset_rustdesk_privacy_screen() -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let res = platform::reset_stuck_privacy_screen();
        if res.success {
            diag_log::info("privacy", "reset_rustdesk_privacy_screen ok");
        } else {
            diag_log::error("privacy", format!("reset_rustdesk_privacy_screen failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_viewer_auto_privacy(enabled: bool) -> Result<ActionResult, String> {
    let mut cfg = config::load_config();
    cfg.auto_request_privacy_on_connect = enabled;
    config::save_config(&cfg)?;
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::apply_viewer_auto_privacy_preference(enabled);
        if res.success {
            diag_log::info("privacy", format!("set_viewer_auto_privacy({}) ok", enabled));
        } else {
            diag_log::error("privacy", format!("set_viewer_auto_privacy({}) failed: {}", enabled, res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn connect_peer(ip: String, port: u16) -> ActionResult {
    if port == 0 {
        return ActionResult::err("Invalid port.", None);
    }
    let target = format!("{}:{}", ip.trim(), port);
    let res = platform::connect_rustdesk_target(&target);
    if !res.success {
        diag_log::error("rustdesk", format!("connect_peer({}) failed: {}", target, res.message));
    }
    res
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
pub fn set_autostart_enabled(
    app: AppHandle,
    state: State<AppState>,
    enabled: bool,
) -> Result<ActionResult, String> {
    let mgr = app.autolaunch();
    let res = if enabled {
        mgr.enable()
    } else {
        mgr.disable()
    };
    res.map_err(|e| format!("Failed to update autostart: {}", e))?;
    let peers = state
        .cached_peers
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let _ = tray_helper::refresh_tray_menu(&app, &peers);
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
pub async fn probe_peer_channels(
    ip: String,
    rustdesk_port: u16,
    rdp_port: u16,
    ssh_port: u16,
) -> Result<PeerProbeResult, String> {
    Ok(network::probe_peer_channels(&ip, rustdesk_port, rdp_port, ssh_port).await)
}

#[tauri::command]
pub async fn probe_tcp_endpoints(
    endpoints: Vec<TcpEndpointTarget>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    Ok(network::probe_tcp_endpoints(endpoints).await)
}

#[tauri::command]
pub async fn probe_tcp_endpoints_detailed(
    endpoints: Vec<TcpEndpointTarget>,
) -> Result<std::collections::HashMap<String, TcpEndpointProbeResult>, String> {
    Ok(network::probe_tcp_endpoints_detailed(endpoints).await)
}

#[tauri::command]
pub fn connect_rdp_peer(
    state: State<'_, AppState>,
    ip: String,
    port: u16,
    credential_id: Option<String>,
    username: Option<String>,
    password: Option<String>,
    quality: Option<String>,
) -> ActionResult {
    if port == 0 {
        return ActionResult::err("Invalid RDP port.", None);
    }
    let resolved = if let Some(cid) = credential_id.as_deref().filter(|s| !s.trim().is_empty()) {
        match state.vault.resolve_credential(cid) {
            Ok(pair) => Some(pair),
            Err(e) => return ActionResult::err(e, None),
        }
    } else if let Some(u) = username.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some((u.to_string(), password.unwrap_or_default()))
    } else {
        None
    };
    let eff_quality = quality
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| config::load_config().rdp_quality);
    tailscale::warm_peer_tunnel_async(ip.clone());
    let cred_ref = resolved.as_ref().map(|(u, p)| (u.as_str(), p.as_str()));
    let res = platform::connect_rdp_target(&ip, port, cred_ref, &eff_quality);
    if !res.success {
        diag_log::error("rdp", format!("connect_rdp_peer({}:{}) failed: {}", ip.trim(), port, res.message));
    }
    res
}

#[tauri::command]
pub fn get_ssh_config_hint(host_ip: String, hostname: String) -> SshConfigHint {
    ssh_workbench::get_ssh_config_hint(&host_ip, &hostname)
}

#[tauri::command]
pub fn list_ssh_config_aliases() -> Vec<SshConfigCandidate> {
    ssh_workbench::list_ssh_config_aliases()
}

#[tauri::command]
pub fn list_local_ssh_keys() -> Vec<String> {
    ssh_workbench::list_local_ssh_keys()
}

fn session_display_label(s: &SavedSession) -> String {
    let l = s.label.trim();
    if !l.is_empty() {
        return l.to_string();
    }
    let port = if s.port == 0 { 22 } else { s.port };
    if !s.username.trim().is_empty() {
        format!("{}@{}:{}", s.username.trim(), s.host.trim(), port)
    } else {
        format!("{}:{}", s.host.trim(), port)
    }
}

fn is_ssh_account_session(s: &SavedSession) -> bool {
    !s.username.trim().is_empty() || s.credential_id.is_some() || s.device_key_id.is_some()
}

fn effective_hop_auth_type(s: &SavedSession) -> String {
    let raw = s.auth_type.trim().to_ascii_lowercase();
    if raw.is_empty() {
        if s.device_key_id.is_some() {
            "key".to_string()
        } else if s.credential_id.is_some() {
            "password".to_string()
        } else {
            "auto".to_string()
        }
    } else if raw == "password" && s.credential_id.is_none() {
        "auto".to_string()
    } else {
        raw
    }
}

fn short_domain_label(raw: &str) -> Option<&str> {
    let t = raw.trim();
    if t.contains('.') && t.parse::<std::net::IpAddr>().is_err() {
        t.split('.').next().filter(|s| !s.is_empty())
    } else {
        None
    }
}

fn pick_best_saved_ssh_session<'a>(
    sessions: &'a [SavedSession],
    preferred_user: Option<&str>,
    matcher: impl Fn(&SavedSession) -> bool,
) -> Option<&'a SavedSession> {
    let pref = preferred_user.map(str::trim).filter(|s| !s.is_empty());
    sessions
        .iter()
        .filter(|s| s.protocol.eq_ignore_ascii_case("ssh") && matcher(s))
        .max_by_key(|s| {
            let is_acct = u8::from(is_ssh_account_session(s));
            let user_match = u8::from(
                pref.map(|u| s.username.trim().eq_ignore_ascii_case(u))
                    .unwrap_or(false),
            );
            let has_secret = u8::from(s.device_key_id.is_some() || s.credential_id.is_some());
            (is_acct, user_match, has_secret, s.updated_at)
        })
}

fn resolve_proxy_jump_recursive(
    spec: &str,
    default_user: &str,
    sessions: &[SavedSession],
    device_keys: &[VaultDeviceKeySummary],
    peers: &[PeerInfo],
    visited: &mut HashSet<String>,
    out: &mut Vec<crate::models::SshJumpHop>,
) -> Result<(), String> {
    let parsed = ssh_workbench::parse_proxy_jump_spec(spec);
    for item in parsed {
        if out.len() >= 5 {
            return Err("ProxyJump chain exceeds maximum supported depth (5 hops).".to_string());
        }
        let visit_key = if let Some(ref sid) = item.session_id {
            format!("session:{}", sid.to_ascii_lowercase())
        } else {
            format!("host:{}", item.host.to_ascii_lowercase())
        };
        if !visited.insert(visit_key.clone()) {
            return Err(format!("Detected cyclic ProxyJump reference: {}", visit_key));
        }

        // 1. Explicit saved session reference (`session:<id>`)
        if let Some(ref sid) = item.session_id {
            let sess = sessions
                .iter()
                .find(|s| s.id == *sid && s.protocol.eq_ignore_ascii_case("ssh"))
                .ok_or_else(|| format!("ProxyJump saved session not found: {}", sid))?;
            let eff_user = if sess.username.trim().is_empty() {
                default_user.to_string()
            } else {
                sess.username.clone()
            };
            if let Some(ref nested) = sess.proxy_jump.as_deref().filter(|s| !s.trim().is_empty()) {
                resolve_proxy_jump_recursive(
                    nested,
                    &eff_user,
                    sessions,
                    device_keys,
                    peers,
                    visited,
                    out,
                )?;
            }
            out.push(crate::models::SshJumpHop {
                host: sess.host.clone(),
                port: if sess.port == 0 { 22 } else { sess.port },
                username: eff_user,
                auth_type: effective_hop_auth_type(sess),
                credential_id: sess.credential_id.clone(),
                device_key_id: sess.device_key_id.clone(),
                identities_only: sess.identities_only,
                source_hint: Some(format!("vault session '{}'", session_display_label(sess))),
                ..Default::default()
            });
            visited.remove(&visit_key);
            continue;
        }

        // 2. ~/.ssh/config alias / HostName / short-label match
        if let Some(cand) =
            ssh_workbench::read_ssh_config_alias_for_user(&item.host, item.user.as_deref())
        {
            let eff_user = item
                .user
                .clone()
                .or(cand.user)
                .unwrap_or_else(|| default_user.to_string());
            if let Some(ref nested) = cand.proxy_jump.as_deref().filter(|s| !s.trim().is_empty()) {
                resolve_proxy_jump_recursive(
                    nested,
                    &eff_user,
                    sessions,
                    device_keys,
                    peers,
                    visited,
                    out,
                )?;
            }
            let eff_host = cand
                .host_name
                .filter(|h| !h.trim().is_empty())
                .unwrap_or_else(|| item.host.clone());
            let eff_port = item.port.or(cand.port).unwrap_or(22);
            let auth_type = if cand.identity_file.is_some() && cand.identities_only {
                "key".to_string()
            } else {
                "auto".to_string()
            };
            out.push(crate::models::SshJumpHop {
                host: eff_host,
                port: eff_port,
                username: eff_user,
                auth_type,
                key_path: cand.identity_file,
                identities_only: cand.identities_only,
                source_hint: Some(format!("~/.ssh/config '{}'", cand.alias)),
                ..Default::default()
            });
            visited.remove(&visit_key);
            continue;
        }

        // 3. Saved vault SSH session match by hostname / label / host / linked_host / short domain
        let low = item.host.to_ascii_lowercase();
        let short_low = short_domain_label(&low);
        if let Some(sess) = pick_best_saved_ssh_session(sessions, item.user.as_deref(), |s| {
            let hn = s.hostname.trim().to_ascii_lowercase();
            let lb = s.label.trim().to_ascii_lowercase();
            let ho = s.host.trim().to_ascii_lowercase();
            let lk = s
                .linked_host
                .as_deref()
                .map(|v| v.trim().to_ascii_lowercase())
                .unwrap_or_default();
            hn == low
                || lb == low
                || ho == low
                || (!lk.is_empty() && lk == low)
                || short_low
                    .map(|sh| hn == sh || lb == sh || (!lk.is_empty() && lk == sh))
                    .unwrap_or(false)
        }) {
            let eff_user = item
                .user
                .clone()
                .filter(|u| !u.is_empty())
                .unwrap_or_else(|| {
                    if sess.username.trim().is_empty() {
                        default_user.to_string()
                    } else {
                        sess.username.clone()
                    }
                });
            if let Some(ref nested) = sess.proxy_jump.as_deref().filter(|s| !s.trim().is_empty()) {
                resolve_proxy_jump_recursive(
                    nested,
                    &eff_user,
                    sessions,
                    device_keys,
                    peers,
                    visited,
                    out,
                )?;
            }
            out.push(crate::models::SshJumpHop {
                host: sess.host.clone(),
                port: item
                    .port
                    .unwrap_or(if sess.port == 0 { 22 } else { sess.port }),
                username: eff_user,
                auth_type: effective_hop_auth_type(sess),
                credential_id: sess.credential_id.clone(),
                device_key_id: sess.device_key_id.clone(),
                identities_only: sess.identities_only,
                source_hint: Some(format!("vault session '{}'", session_display_label(sess))),
                ..Default::default()
            });
            visited.remove(&visit_key);
            continue;
        }

        // 4. Tailscale peer lookup with credential/config/key back-lookup
        let peer_match = peers.iter().find(|p| {
            let phn = p.hostname.trim().to_ascii_lowercase();
            phn == low
                || p.tailscale_ip.trim().eq_ignore_ascii_case(&low)
                || short_low.map(|sh| phn == sh).unwrap_or(false)
        });
        if let Some(peer) = peer_match {
            let phn_low = peer.hostname.trim().to_ascii_lowercase();
            let pip_low = peer.tailscale_ip.trim().to_ascii_lowercase();

            // 4a. Saved Vault SSH session belonging to this Tailscale peer
            if let Some(sess) = pick_best_saved_ssh_session(sessions, item.user.as_deref(), |s| {
                s.host.trim().eq_ignore_ascii_case(&pip_low)
                    || s.hostname.trim().eq_ignore_ascii_case(&phn_low)
                    || s.linked_host
                        .as_deref()
                        .map(|v| v.trim().eq_ignore_ascii_case(&phn_low))
                        .unwrap_or(false)
            }) {
                let eff_user = item
                    .user
                    .clone()
                    .filter(|u| !u.is_empty())
                    .unwrap_or_else(|| {
                        if sess.username.trim().is_empty() {
                            default_user.to_string()
                        } else {
                            sess.username.clone()
                        }
                    });
                if let Some(ref nested) =
                    sess.proxy_jump.as_deref().filter(|s| !s.trim().is_empty())
                {
                    resolve_proxy_jump_recursive(
                        nested,
                        &eff_user,
                        sessions,
                        device_keys,
                        peers,
                        visited,
                        out,
                    )?;
                }
                out.push(crate::models::SshJumpHop {
                    host: if sess.host.trim().is_empty() {
                        peer.tailscale_ip.clone()
                    } else {
                        sess.host.clone()
                    },
                    port: item
                        .port
                        .unwrap_or(if sess.port == 0 { 22 } else { sess.port }),
                    username: eff_user,
                    auth_type: effective_hop_auth_type(sess),
                    credential_id: sess.credential_id.clone(),
                    device_key_id: sess.device_key_id.clone(),
                    identities_only: sess.identities_only,
                    source_hint: Some(format!(
                        "Tailscale peer '{}' -> vault session '{}'",
                        peer.hostname,
                        session_display_label(sess)
                    )),
                    ..Default::default()
                });
                visited.remove(&visit_key);
                continue;
            }

            // 4b. ~/.ssh/config entry matching peer hostname or Tailscale IP
            if let Some(cand) =
                ssh_workbench::read_ssh_config_alias_for_user(&peer.hostname, item.user.as_deref())
                    .or_else(|| {
                        ssh_workbench::read_ssh_config_alias_for_user(
                            &peer.tailscale_ip,
                            item.user.as_deref(),
                        )
                    })
            {
                let eff_user = item
                    .user
                    .clone()
                    .or(cand.user)
                    .unwrap_or_else(|| default_user.to_string());
                if let Some(ref nested) =
                    cand.proxy_jump.as_deref().filter(|s| !s.trim().is_empty())
                {
                    resolve_proxy_jump_recursive(
                        nested,
                        &eff_user,
                        sessions,
                        device_keys,
                        peers,
                        visited,
                        out,
                    )?;
                }
                let auth_type = if cand.identity_file.is_some() && cand.identities_only {
                    "key".to_string()
                } else {
                    "auto".to_string()
                };
                out.push(crate::models::SshJumpHop {
                    host: peer.tailscale_ip.clone(),
                    port: item.port.or(cand.port).unwrap_or(22),
                    username: eff_user,
                    auth_type,
                    key_path: cand.identity_file,
                    identities_only: cand.identities_only,
                    source_hint: Some(format!(
                        "Tailscale peer '{}' -> ~/.ssh/config '{}'",
                        peer.hostname, cand.alias
                    )),
                    ..Default::default()
                });
                visited.remove(&visit_key);
                continue;
            }

            // 4c. Vault device key bound to this Tailscale peer
            let pref_u = item.user.as_deref().map(str::trim).filter(|s| !s.is_empty());
            if let Some(dk) = device_keys
                .iter()
                .filter(|k| {
                    k.host.trim().eq_ignore_ascii_case(&phn_low)
                        || k.host.trim().eq_ignore_ascii_case(&pip_low)
                })
                .max_by_key(|k| {
                    let um = u8::from(
                        pref_u
                            .map(|u| k.username.trim().eq_ignore_ascii_case(u))
                            .unwrap_or(false),
                    );
                    (um, k.updated_at)
                })
            {
                let eff_user = item
                    .user
                    .clone()
                    .filter(|u| !u.is_empty())
                    .unwrap_or_else(|| {
                        if dk.username.trim().is_empty() {
                            default_user.to_string()
                        } else {
                            dk.username.clone()
                        }
                    });
                out.push(crate::models::SshJumpHop {
                    host: peer.tailscale_ip.clone(),
                    port: item.port.unwrap_or(22),
                    username: eff_user,
                    auth_type: "key".to_string(),
                    device_key_id: Some(dk.id.clone()),
                    source_hint: Some(format!(
                        "Tailscale peer '{}' -> vault key '{}'",
                        peer.hostname, dk.nickname
                    )),
                    ..Default::default()
                });
                visited.remove(&visit_key);
                continue;
            }

            // 4d. Bare Tailscale peer fallback
            out.push(crate::models::SshJumpHop {
                host: peer.tailscale_ip.clone(),
                port: item.port.unwrap_or(22),
                username: item.user.unwrap_or_else(|| default_user.to_string()),
                auth_type: "auto".to_string(),
                source_hint: Some(format!("Tailscale peer '{}'", peer.hostname)),
                ..Default::default()
            });
            visited.remove(&visit_key);
            continue;
        }

        // 5. Raw host fallback
        out.push(crate::models::SshJumpHop {
            host: item.host,
            port: item.port.unwrap_or(22),
            username: item.user.unwrap_or_else(|| default_user.to_string()),
            auth_type: "auto".to_string(),
            source_hint: Some("raw host".to_string()),
            ..Default::default()
        });
        visited.remove(&visit_key);
    }
    Ok(())
}

#[tauri::command]
pub async fn ssh_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    mut req: SshConnectRequest,
) -> Result<SshConnectResponse, String> {
    if let Some(cid) = req.credential_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let (u, p) = state.vault.resolve_credential(cid)?;
        if req.username.trim().is_empty() {
            req.username = u;
        }
        req.password = Some(p);
    }
    if let Some(kid) = req.device_key_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let (kp, pp) = state.vault.resolve_device_key(kid)?;
        req.key_path = Some(kp);
        if pp.is_some() {
            req.key_passphrase = pp;
        }
    }

    if req.jump_hops.is_empty() {
        if let Some(pj) = req.proxy_jump.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let (sessions, device_keys) = state
                .vault
                .snapshot()
                .map(|snap| (snap.sessions, snap.device_keys))
                .unwrap_or_default();
            let peers = state
                .cached_peers
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let mut visited = HashSet::new();
            let mut resolved_hops = Vec::new();
            resolve_proxy_jump_recursive(
                pj,
                &req.username,
                &sessions,
                &device_keys,
                &peers,
                &mut visited,
                &mut resolved_hops,
            )?;
            req.jump_hops = resolved_hops;
        }
    }

    for hop in &mut req.jump_hops {
        if let Some(cid) = hop.credential_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let (u, p) = state.vault.resolve_credential(cid)?;
            if hop.username.trim().is_empty() {
                hop.username = u;
            }
            hop.password = Some(p);
        }
        if let Some(kid) = hop.device_key_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let (kp, pp) = state.vault.resolve_device_key(kid)?;
            hop.key_path = Some(kp);
            if pp.is_some() {
                hop.key_passphrase = pp;
            }
        }
    }

    let host_label = req.host.clone();
    let port_val = req.port;
    let hop_count = req.jump_hops.len();
    let res = state.ssh.connect(app, req).await;
    if let Err(ref e) = res {
        diag_log::error(
            "ssh",
            format!(
                "ssh_connect({}:{}, hops={}) failed: {}",
                host_label, port_val, hop_count, e
            ),
        );
    } else if hop_count > 0 {
        diag_log::info(
            "ssh",
            format!("ssh_connect({}:{}) connected via {} ProxyJump hop(s)", host_label, port_val, hop_count),
        );
    }
    res
}

#[tauri::command]
pub async fn ssh_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    state.ssh.write(&session_id, data).await
}

#[tauri::command]
pub async fn ssh_write_bytes(
    state: State<'_, AppState>,
    session_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    state.ssh.write_bytes(&session_id, data).await
}

#[tauri::command]
pub async fn ssh_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    state.ssh.resize(&session_id, cols, rows).await
}

#[tauri::command]
pub async fn ssh_disconnect(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    state.ssh.disconnect(&session_id).await
}

#[tauri::command]
pub async fn sftp_list_dir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpListResult, String> {
    state.ssh.sftp_list_dir(&session_id, &path).await
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    state.ssh.sftp_mkdir(&session_id, &path).await
}

#[tauri::command]
pub async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    state.ssh.sftp_delete(&session_id, &path, is_dir).await
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    session_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    state.ssh.sftp_rename(&session_id, &old_path, &new_path).await
}

#[tauri::command]
pub async fn sftp_upload_file(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote_dir: String,
    filename: String,
    data_b64: String,
) -> Result<String, String> {
    state
        .ssh
        .sftp_upload_file(&app, &session_id, &remote_dir, &filename, &data_b64)
        .await
}

#[tauri::command]
pub async fn sftp_download_file(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
) -> Result<String, String> {
    state
        .ssh
        .sftp_download_file(&app, &session_id, &remote_path)
        .await
}

#[tauri::command]
pub async fn sftp_exists(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<bool, String> {
    state.ssh.sftp_exists(&session_id, &path).await
}

#[tauri::command]
pub async fn sftp_stat(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpEntryDetails, String> {
    state.ssh.sftp_stat(&session_id, &path).await
}

#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    mode: u32,
) -> Result<(), String> {
    state.ssh.sftp_chmod(&session_id, &path, mode).await
}

#[tauri::command]
pub async fn sftp_read_text(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<String, String> {
    state.ssh.sftp_read_text(&session_id, &path).await
}

#[tauri::command]
pub async fn sftp_write_text(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    content: String,
) -> Result<(), String> {
    state.ssh.sftp_write_text(&session_id, &path, &content).await
}

#[tauri::command]
pub async fn sftp_open_external_edit(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    editor_preset: String,
    editor_path: String,
) -> Result<SftpExternalWatchInfo, String> {
    state
        .ssh
        .sftp_open_external_edit(app, &session_id, &remote_path, &editor_preset, &editor_path)
        .await
}

#[tauri::command]
pub async fn sftp_upload_external_edit(
    state: State<'_, AppState>,
    session_id: String,
    watch_id: String,
    remote_path: String,
    temp_path: String,
) -> Result<(), String> {
    state
        .ssh
        .sftp_upload_external_edit(&session_id, &watch_id, &remote_path, &temp_path)
        .await
}

#[tauri::command]
pub async fn sftp_stop_external_watch(
    state: State<'_, AppState>,
    watch_id: String,
) -> Result<(), String> {
    state.ssh.sftp_stop_external_watch(&watch_id).await
}

#[tauri::command]
pub fn list_local_shell_profiles() -> Vec<LocalShellProfile> {
    local_shell::list_local_shell_profiles()
}

#[tauri::command]
pub fn local_shell_start(
    app: AppHandle,
    state: State<'_, AppState>,
    req: LocalShellStartRequest,
) -> Result<LocalShellStartResponse, String> {
    state.local_shell.start(app, req)
}

#[tauri::command]
pub fn local_shell_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    state.local_shell.write(&session_id, &data)
}

#[tauri::command]
pub fn local_shell_write_bytes(
    state: State<'_, AppState>,
    session_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    state.local_shell.write_bytes(&session_id, &data)
}

#[tauri::command]
pub fn local_shell_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.local_shell.resize(&session_id, cols, rows)
}

#[tauri::command]
pub fn local_shell_close(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    state.local_shell.close(&session_id)
}

#[tauri::command]
pub fn open_external_ssh_terminal(
    host: String,
    port: u16,
    username: String,
    key_path: Option<String>,
) -> Result<(), String> {
    local_shell::open_external_ssh_terminal(&host, port, &username, key_path.as_deref())
}

#[tauri::command]
pub async fn sftp_download_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    is_dir: bool,
    target_dir: Option<String>,
) -> Result<String, String> {
    state
        .ssh
        .sftp_download_entry(&app, &session_id, &remote_path, is_dir, target_dir.as_deref())
        .await
}

#[tauri::command]
pub fn vault_get_snapshot(state: State<'_, AppState>) -> Result<VaultSnapshot, String> {
    state.vault.snapshot()
}

#[tauri::command]
pub fn vault_unlock(
    state: State<'_, AppState>,
    master_password: String,
) -> Result<VaultSnapshot, String> {
    state.vault.unlock(&master_password)
}

#[tauri::command]
pub fn vault_lock(state: State<'_, AppState>) -> Result<VaultSnapshot, String> {
    state.vault.lock()
}

#[tauri::command]
pub fn vault_hard_lock(state: State<'_, AppState>) -> Result<VaultSnapshot, String> {
    state.vault.hard_lock()
}

#[tauri::command]
pub async fn probe_peer_display_via_ssh(
    state: State<'_, AppState>,
    req: SshDisplayProbeRequest,
) -> Result<SshDisplayProbeResult, String> {
    let mut username = req.username.trim().to_string();
    let mut resolved_pass: Option<String> = None;
    let mut resolved_key: Option<(String, Option<String>)> = None;
    if let Some(cid) = req.credential_id.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Ok((u, p)) = state.vault.resolve_credential(cid) {
            if username.is_empty() {
                username = u;
            }
            resolved_pass = Some(p);
        }
    }
    if let Some(kid) = req.device_key_id.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Ok(pair) = state.vault.resolve_device_key(kid) {
            resolved_key = Some(pair);
        }
    }
    let mut effective_req = req;
    effective_req.username = username;
    Ok(state
        .ssh
        .probe_display_once(effective_req, resolved_pass, resolved_key)
        .await)
}

#[tauri::command]
pub fn vault_enable_master(
    state: State<'_, AppState>,
    new_password: String,
) -> Result<VaultSnapshot, String> {
    state.vault.enable_master_password(&new_password)
}

#[tauri::command]
pub fn vault_change_master(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<VaultSnapshot, String> {
    state
        .vault
        .change_master_password(&current_password, &new_password)
}

#[tauri::command]
pub fn vault_disable_master(
    state: State<'_, AppState>,
    current_password: String,
) -> Result<VaultSnapshot, String> {
    state.vault.disable_master_password(&current_password)
}

#[tauri::command]
pub fn vault_save_credential(
    state: State<'_, AppState>,
    input: SaveCredentialInput,
) -> Result<VaultSnapshot, String> {
    state.vault.save_credential(input)
}

#[tauri::command]
pub fn vault_delete_credential(
    state: State<'_, AppState>,
    id: String,
) -> Result<VaultSnapshot, String> {
    state.vault.delete_credential(&id)
}

#[tauri::command]
pub fn vault_save_device_key(
    state: State<'_, AppState>,
    input: SaveDeviceKeyInput,
) -> Result<VaultSnapshot, String> {
    state.vault.save_device_key(input)
}

#[tauri::command]
pub fn vault_delete_device_key(
    state: State<'_, AppState>,
    id: String,
) -> Result<VaultSnapshot, String> {
    state.vault.delete_device_key(&id)
}

#[tauri::command]
pub fn vault_save_session(
    state: State<'_, AppState>,
    session: SavedSession,
) -> Result<VaultSnapshot, String> {
    state.vault.save_session(session)
}

#[tauri::command]
pub fn vault_delete_session(
    state: State<'_, AppState>,
    id: String,
) -> Result<VaultSnapshot, String> {
    state.vault.delete_session(&id)
}

#[tauri::command]
pub fn vault_set_lock_policy(
    state: State<'_, AppState>,
    policy: VaultLockPolicy,
) -> Result<VaultSnapshot, String> {
    state.vault.set_lock_policy(policy)
}

#[tauri::command]
pub fn pick_vault_backup_save_path(default_name: Option<String>) -> Option<String> {
    let init = local_fs::get_default_download_dir();
    local_fs::pick_save_file(default_name.as_deref(), Some(&init))
}

#[tauri::command]
pub fn pick_vault_backup_open_path() -> Option<String> {
    let init = local_fs::get_default_download_dir();
    local_fs::pick_open_file(Some(&init))
}

#[tauri::command]
pub fn vault_export_backup(
    state: State<'_, AppState>,
    password: String,
    dest_path: String,
) -> Result<String, String> {
    let path = dest_path.trim();
    if path.is_empty() {
        return Err("Destination path is required.".to_string());
    }
    let cfg = config::load_config();
    let json = state.vault.export_backup_json(&password, cfg.peer_aliases)?;
    std::fs::write(path, json.as_bytes())
        .map_err(|e| format!("Failed to write backup file: {}", e))?;
    Ok(path.to_string())
}

#[tauri::command]
pub fn vault_import_backup(
    state: State<'_, AppState>,
    password: String,
    src_path: String,
) -> Result<crate::models::VaultImportResult, String> {
    let path = src_path.trim();
    if path.is_empty() {
        return Err("Backup file path is required.".to_string());
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read backup file: {}", e))?;
    let (res, aliases) = state.vault.import_backup_json(&password, &raw)?;
    if !aliases.is_empty() {
        let mut cfg = config::load_config();
        let mut changed = false;
        for (k, v) in aliases {
            if !v.trim().is_empty() && !cfg.peer_aliases.contains_key(&k) {
                cfg.peer_aliases.insert(k, v);
                changed = true;
            }
        }
        if changed {
            let _ = config::save_config(&cfg);
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn ssh_add_tunnel(
    state: State<'_, AppState>,
    session_id: String,
    local_port: u16,
    remote_host: String,
    remote_port: u16,
    label: Option<String>,
) -> Result<SshTunnelInfo, String> {
    state
        .ssh
        .add_tunnel(&session_id, local_port, remote_host, remote_port, label)
        .await
}

#[tauri::command]
pub async fn ssh_list_tunnels(
    state: State<'_, AppState>,
    session_id: Option<String>,
) -> Result<Vec<SshTunnelInfo>, String> {
    Ok(state.ssh.list_tunnels(session_id.as_deref()).await)
}

#[tauri::command]
pub async fn ssh_remove_tunnel(
    state: State<'_, AppState>,
    tunnel_id: String,
) -> Result<(), String> {
    state.ssh.remove_tunnel(&tunnel_id).await
}

#[tauri::command]
pub fn connect_rustdesk_file_transfer(ip: String, port: u16) -> ActionResult {
    let target = format!("{}:{}", ip.trim(), port);
    platform::connect_rustdesk_file_transfer(&target)
}

#[tauri::command]
pub fn local_fs_list_roots() -> Vec<LocalFsRoot> {
    local_fs::list_roots()
}

#[tauri::command]
pub fn local_fs_list_dir(path: Option<String>) -> Result<LocalFsListResult, String> {
    local_fs::list_dir(path.as_deref())
}

#[tauri::command]
pub fn local_fs_mkdir(path: String) -> Result<(), String> {
    local_fs::mkdir(&path)
}

#[tauri::command]
pub fn local_fs_delete(path: String, is_dir: bool) -> Result<(), String> {
    local_fs::delete(&path, is_dir)
}

#[tauri::command]
pub fn local_fs_rename(old_path: String, new_path: String) -> Result<(), String> {
    local_fs::rename(&old_path, &new_path)
}

#[tauri::command]
pub fn local_fs_exists(path: String) -> bool {
    local_fs::exists(&path)
}

#[tauri::command]
pub fn get_default_download_dir() -> String {
    local_fs::get_default_download_dir()
}

#[tauri::command]
pub async fn pick_local_folder(initial_dir: Option<String>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || local_fs::pick_local_folder(initial_dir.as_deref()))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn get_user_access_status() -> Result<UserAccessStatus, String> {
    tauri::async_runtime::spawn_blocking(platform::get_user_access_status)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn apply_user_access_policy(policy: UserAccessPolicy) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::apply_user_access_policy(policy);
        if res.success {
            diag_log::info("access", "apply_user_access_policy ok");
        } else {
            diag_log::error("access", format!("apply_user_access_policy failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_fs_open_folder(path: String) -> ActionResult {
    let p = std::path::Path::new(path.trim());
    let dir = if p.is_file() {
        p.parent().unwrap_or(p)
    } else {
        p
    };
    platform::open_folder(dir)
}

#[tauri::command]
pub async fn sftp_start_transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TransferRequest,
) -> Result<String, String> {
    state.ssh.sftp_start_transfer(app, req).await
}

#[tauri::command]
pub async fn sftp_pause_transfer(
    state: State<'_, AppState>,
    id: String,
    paused: bool,
) -> Result<(), String> {
    state.ssh.sftp_pause_transfer(&id, paused).await
}

#[tauri::command]
pub async fn sftp_cancel_transfer(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.ssh.sftp_cancel_transfer(&id).await
}

#[tauri::command]
pub async fn get_openssh_status() -> Result<OpenSshStatus, String> {
    tauri::async_runtime::spawn_blocking(platform::get_openssh_status)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_openssh_server(tailscale_only_fw: bool) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::install_openssh_server(tailscale_only_fw);
        if res.success {
            diag_log::info("openssh", format!("install_openssh_server(ts_only={}) ok", tailscale_only_fw));
        } else {
            diag_log::error("openssh", format!("install_openssh_server failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_rdp_server_status() -> Result<RdpServerStatus, String> {
    tauri::async_runtime::spawn_blocking(platform::get_rdp_server_status)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_rdp_server(tailscale_only_fw: bool) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = platform::install_rdp_server(tailscale_only_fw);
        if res.success {
            diag_log::info("rdp", format!("install_rdp_server(ts_only={}) ok", tailscale_only_fw));
        } else {
            diag_log::error("rdp", format!("install_rdp_server failed: {}", res.message));
        }
        res
    })
    .await
    .map_err(|e| e.to_string())
}

fn remove_session_from_window(state: &AppState, window_label: &str, session_id: &str) -> usize {
    if let Ok(mut map) = state.detached_window_sessions.lock() {
        if let Some(list) = map.get_mut(window_label) {
            list.retain(|s| s != session_id);
            let left = list.len();
            if left == 0 {
                map.remove(window_label);
            }
            return left;
        }
    }
    0
}

fn schedule_destroy_window(app: AppHandle, window_label: String) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        if let Some(w) = app.get_webview_window(&window_label) {
            let _ = w.destroy();
        }
    });
}

fn spawn_detached_window(
    app: &AppHandle,
    state: &AppState,
    handoff: DetachedTermHandoff,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
) -> Result<String, String> {
    let millis = chrono::Utc::now().timestamp_millis();
    let seq = DETACHED_WIN_SEQ.fetch_add(1, Ordering::SeqCst);
    let win_label = format!("term-{}-{}", millis, seq);
    let title = format!("{} — RustDeskTailscale", handoff.label);
    let session_id = handoff.session_id.clone();

    if let Ok(mut map) = state.detached_handoffs.lock() {
        map.insert(win_label.clone(), handoff);
    }
    if let Ok(mut map) = state.detached_window_sessions.lock() {
        map.insert(win_label.clone(), vec![session_id]);
    }

    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        &win_label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(title)
    .inner_size(920.0, 620.0)
    .min_inner_size(560.0, 380.0)
    .browser_accelerator_keys(false)
    .visible(false);

    if let (Some(sx), Some(sy)) = (screen_x, screen_y) {
        builder = builder.position((sx - 180.0).max(20.0), (sy - 24.0).max(20.0));
    }

    if let Err(e) = builder.build() {
        if let Ok(mut map) = state.detached_handoffs.lock() {
            map.remove(&win_label);
        }
        if let Ok(mut map) = state.detached_window_sessions.lock() {
            map.remove(&win_label);
        }
        if let Ok(mut ready) = state.detached_window_ready.lock() {
            ready.remove(&win_label);
        }
        return Err(format!("Failed to open detached terminal window: {}", e));
    }

    let app_fb = app.clone();
    let label_fb = win_label.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        if let Some(w) = app_fb.get_webview_window(&label_fb) {
            if !w.is_visible().unwrap_or(true) {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
    });

    Ok(win_label)
}

#[tauri::command]
pub fn reveal_detached_terminal_window(app: AppHandle, window_label: String) {
    if let Some(w) = app.get_webview_window(&window_label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn deliver_tab_to_window(
    app: &AppHandle,
    state: &AppState,
    source_window: &str,
    target_window: &str,
    handoff: DetachedTermHandoff,
    source_remaining_tabs: usize,
) -> Result<(), String> {
    if source_window.starts_with("term-") {
        remove_session_from_window(state, source_window, &handoff.session_id);
    }
    if target_window.starts_with("term-") {
        if let Ok(mut map) = state.detached_window_sessions.lock() {
            let entry = map.entry(target_window.to_string()).or_default();
            if !entry.iter().any(|s| s == &handoff.session_id) {
                entry.push(handoff.session_id.clone());
            }
        }
    }
    let seq = DETACHED_WIN_SEQ.fetch_add(1, Ordering::SeqCst);
    let adopt_key = format!("adopt-{}-{}", target_window, seq);
    if let Ok(mut map) = state.detached_handoffs.lock() {
        map.insert(adopt_key.clone(), handoff);
    }

    let payload = serde_json::json!({
        "targetWindow": target_window,
        "key": adopt_key,
    });
    if target_window == "main" {
        crate::show_main_window(app);
        let _ = app.emit("terminal-adopt-tab", payload);
    } else if let Some(target_win) = app.get_webview_window(target_window) {
        let _ = target_win.unminimize();
        let _ = target_win.show();
        let _ = target_win.set_focus();
        let _ = app.emit("terminal-adopt-tab", payload);
    } else {
        if let Ok(mut map) = state.detached_handoffs.lock() {
            map.remove(&adopt_key);
        }
        return Err("Target terminal window is no longer available.".to_string());
    }

    if source_window.starts_with("term-") && source_remaining_tabs == 0 {
        if let Ok(mut map) = state.detached_window_sessions.lock() {
            map.remove(source_window);
        }
        if let Ok(mut ready) = state.detached_window_ready.lock() {
            ready.remove(source_window);
        }
        schedule_destroy_window(app.clone(), source_window.to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn open_detached_terminal_window(
    app: AppHandle,
    state: State<'_, AppState>,
    handoff: DetachedTermHandoff,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
) -> Result<String, String> {
    spawn_detached_window(&app, &state, handoff, screen_x, screen_y)
}

#[tauri::command]
pub fn take_detached_terminal_handoff(
    state: State<'_, AppState>,
    key: String,
) -> Option<DetachedTermHandoff> {
    if key.starts_with("term-") {
        if let Ok(mut ready) = state.detached_window_ready.lock() {
            ready.insert(key.clone());
        }
    }
    state
        .detached_handoffs
        .lock()
        .ok()
        .and_then(|mut m| m.remove(&key))
}

#[tauri::command]
pub fn list_terminal_windows(
    app: AppHandle,
    state: State<'_, AppState>,
    exclude_label: String,
) -> Vec<DetachedWindowInfo> {
    let mut out = Vec::new();
    let sessions_snap = state
        .detached_window_sessions
        .lock()
        .map(|m| m.clone())
        .unwrap_or_default();
    for (label, win) in app.webview_windows() {
        if label == exclude_label || !(label == "main" || label.starts_with("term-")) {
            continue;
        }
        if !win.is_visible().unwrap_or(false) {
            continue;
        }
        let title = win.title().unwrap_or_else(|_| label.clone());
        let session_count = if label == "main" {
            0
        } else {
            sessions_snap.get(&label).map(|v| v.len()).unwrap_or(0)
        };
        out.push(DetachedWindowInfo {
            label,
            title,
            session_count,
        });
    }
    out.sort_by(|a, b| a.label.cmp(&b.label));
    out
}

#[tauri::command]
pub fn update_detached_window_session(
    app: AppHandle,
    state: State<'_, AppState>,
    window_label: String,
    old_session_id: Option<String>,
    session_id: String,
    title: Option<String>,
) {
    if window_label.starts_with("term-") {
        if let Ok(mut map) = state.detached_window_sessions.lock() {
            let list = map.entry(window_label.clone()).or_default();
            if let Some(old) = old_session_id {
                if let Some(slot) = list.iter_mut().find(|s| *s == &old) {
                    *slot = session_id.clone();
                } else if !list.iter().any(|s| s == &session_id) {
                    list.push(session_id.clone());
                }
            } else if !list.iter().any(|s| s == &session_id) {
                list.push(session_id.clone());
            }
        }
    }
    if let Some(t) = title {
        if let Some(w) = app.get_webview_window(&window_label) {
            let _ = w.set_title(&format!("{} — RustDeskTailscale", t));
        }
    }
}

#[tauri::command]
pub async fn merge_terminal_tab_to_window(
    app: AppHandle,
    state: State<'_, AppState>,
    source_window: String,
    target_window: String,
    handoff: DetachedTermHandoff,
    source_remaining_tabs: usize,
) -> Result<(), String> {
    deliver_tab_to_window(
        &app,
        &state,
        &source_window,
        &target_window,
        handoff,
        source_remaining_tabs,
    )
}

#[tauri::command]
pub async fn transfer_terminal_tab_by_drop(
    app: AppHandle,
    state: State<'_, AppState>,
    source_window: String,
    handoff: DetachedTermHandoff,
    screen_x: f64,
    screen_y: f64,
    source_remaining_tabs: usize,
) -> Result<String, String> {
    let mut hit_target: Option<String> = None;
    for (label, win) in app.webview_windows() {
        if label == source_window || !(label == "main" || label.starts_with("term-")) {
            continue;
        }
        if !win.is_visible().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
            continue;
        }
        let Ok(pos) = win.outer_position() else {
            continue;
        };
        let Ok(size) = win.outer_size() else {
            continue;
        };
        let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
        let lx = pos.x as f64 / scale;
        let ly = pos.y as f64 / scale;
        let lw = size.width as f64 / scale;
        let lh = size.height as f64 / scale;
        if screen_x >= lx && screen_x <= lx + lw && screen_y >= ly && screen_y <= ly + lh {
            hit_target = Some(label);
            break;
        }
    }

    if let Some(target_label) = hit_target {
        deliver_tab_to_window(
            &app,
            &state,
            &source_window,
            &target_label,
            handoff,
            source_remaining_tabs,
        )?;
        return Ok(format!("merged:{}", target_label));
    }

    if source_window == "main" || source_remaining_tabs > 0 {
        if source_window.starts_with("term-") {
            remove_session_from_window(&state, &source_window, &handoff.session_id);
        }
        let new_label = spawn_detached_window(&app, &state, handoff, Some(screen_x), Some(screen_y))?;
        return Ok(format!("detached:{}", new_label));
    }

    if let Some(w) = app.get_webview_window(&source_window) {
        let _ = w.set_position(tauri::LogicalPosition::new(
            (screen_x - 160.0).max(16.0),
            (screen_y - 20.0).max(16.0),
        ));
    }
    Ok("noop".to_string())
}

#[tauri::command]
pub async fn merge_detached_terminal_to_main(
    app: AppHandle,
    state: State<'_, AppState>,
    window_label: String,
    handoff: DetachedTermHandoff,
) -> Result<(), String> {
    deliver_tab_to_window(&app, &state, &window_label, "main", handoff, 0)
}

#[tauri::command]
pub async fn close_detached_terminal_window(
    app: AppHandle,
    state: State<'_, AppState>,
    window_label: String,
    session_id: Option<String>,
    close_window: Option<bool>,
) -> Result<(), String> {
    let should_close = close_window.unwrap_or(true) || session_id.is_none();
    if should_close {
        let removed = state
            .detached_window_sessions
            .lock()
            .ok()
            .and_then(|mut m| m.remove(&window_label))
            .unwrap_or_default();
        if let Ok(mut ready) = state.detached_window_ready.lock() {
            ready.remove(&window_label);
        }
        if removed.is_empty() {
            if let Some(sid) = session_id {
                let _ = app.emit("detached-session-closed", sid);
            }
        } else {
            for sid in removed {
                let _ = app.emit("detached-session-closed", sid);
            }
        }
        schedule_destroy_window(app, window_label);
    } else if let Some(sid) = session_id {
        let left = remove_session_from_window(&state, &window_label, &sid);
        let _ = app.emit("detached-session-closed", sid);
        if left == 0 {
            if let Ok(mut ready) = state.detached_window_ready.lock() {
                ready.remove(&window_label);
            }
            schedule_destroy_window(app, window_label);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn exit_application(app: AppHandle, state: State<AppState>) {
    state.exiting.store(true, Ordering::SeqCst);
    state.local_shell.close_all();
    tauri::async_runtime::block_on(state.ssh.disconnect_all());
    for (_, w) in app.webview_windows() {
        let _ = w.destroy();
    }
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_tailscale_peer_jump_using_saved_vault_session() {
        let peers = vec![PeerInfo {
            hostname: "demo-bastion".to_string(),
            os: "linux".to_string(),
            online: true,
            tailscale_ip: "100.64.0.10".to_string(),
            ipv6: None,
            dns_name: "demo-bastion.example.ts.net".to_string(),
            effective_port: 21118,
            connection_type: "direct".to_string(),
            cur_addr: None,
            relay: None,
        }];
        let sessions = vec![SavedSession {
            id: "sess-bastion".to_string(),
            host: "100.64.0.10".to_string(),
            hostname: "demo-bastion".to_string(),
            protocol: "ssh".to_string(),
            port: 2222,
            username: "jump-user".to_string(),
            label: "Bastion".to_string(),
            auth_type: "key".to_string(),
            credential_id: None,
            device_key_id: Some("dk-1".to_string()),
            is_custom_host: false,
            linked_host: Some("demo-bastion".to_string()),
            startup_shell: None,
            os_hint: Some("linux".to_string()),
            proxy_jump: None,
            identities_only: false,
            tunnel_templates: Vec::new(),
            fallback_session_id: None,
            updated_at: 100,
        }];
        let mut visited = HashSet::new();
        let mut hops = Vec::new();
        resolve_proxy_jump_recursive(
            "demo-bastion",
            "container-user",
            &sessions,
            &[],
            &peers,
            &mut visited,
            &mut hops,
        )
        .unwrap();
        assert_eq!(hops.len(), 1);
        assert_eq!(hops[0].host, "100.64.0.10");
        assert_eq!(hops[0].port, 2222);
        assert_eq!(hops[0].username, "jump-user");
        assert_eq!(hops[0].device_key_id.as_deref(), Some("dk-1"));
        assert!(hops[0]
            .source_hint
            .as_deref()
            .unwrap_or("")
            .contains("Bastion"));
    }

    #[test]
    fn downgrades_password_only_hop_without_cred_to_auto() {
        let sess = SavedSession {
            id: "s1".to_string(),
            host: "198.51.100.10".to_string(),
            hostname: "demo".to_string(),
            protocol: "ssh".to_string(),
            port: 22,
            username: "alice".to_string(),
            label: "demo".to_string(),
            auth_type: "password".to_string(),
            credential_id: None,
            device_key_id: None,
            is_custom_host: true,
            linked_host: None,
            startup_shell: None,
            os_hint: None,
            proxy_jump: None,
            identities_only: false,
            tunnel_templates: Vec::new(),
            fallback_session_id: None,
            updated_at: 1,
        };
        assert_eq!(effective_hop_auth_type(&sess), "auto");
    }
}
