mod commands;
mod config;
mod diag_log;
mod i18n;
mod local_fs;
mod local_shell;
mod models;
mod network;
mod platform;
mod rustdesk_toml;
mod ssh_workbench;
mod tailscale;
mod updater;
mod vault;

use commands::AppState;
use models::{PeerInfo, RustDeskDeployOptions};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

pub mod tray_helper {
    use super::*;

    pub static TRAY_PEERS: once_cell_shim::PeerMap = once_cell_shim::PeerMap::new();

    fn tr(pack: &crate::models::LocalePack, key: &str, fallback: &str) -> String {
        pack.messages
            .get(key)
            .cloned()
            .unwrap_or_else(|| fallback.to_string())
    }

    pub fn refresh_tray_menu(app: &AppHandle, peers: &[PeerInfo]) -> Result<(), String> {
        let Some(tray) = app.tray_by_id("main-tray") else {
            return Ok(());
        };

        let state = app.state::<AppState>();
        if let Ok(mut guard) = state.cached_peers.lock() {
            *guard = peers.to_vec();
        }
        let hint = state
            .ui_locale_hint
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let cfg = config::load_config();
        let pack = i18n::get_locale_pack(&cfg.language, hint.as_deref());

        let menu = Menu::new(app).map_err(|e| e.to_string())?;
        let open_item = MenuItem::with_id(
            app,
            "open_dashboard",
            tr(&pack, "tray.open", "Open RustDeskTailscale"),
            true,
            None::<&str>,
        )
        .map_err(|e| e.to_string())?;
        menu.append(&open_item).map_err(|e| e.to_string())?;
        menu.append(&PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;

        let mut targets = Vec::new();
        let online_peers: Vec<&PeerInfo> = peers.iter().filter(|p| p.online).take(12).collect();
        if online_peers.is_empty() {
            let empty_item = MenuItem::with_id(
                app,
                "no_peers",
                tr(&pack, "tray.no_peers", "No online peers"),
                false,
                None::<&str>,
            )
            .map_err(|e| e.to_string())?;
            menu.append(&empty_item).map_err(|e| e.to_string())?;
        } else {
            for (idx, p) in online_peers.iter().enumerate() {
                let id = format!("peer_{}", idx);
                let target = format!("{}:{}", p.tailscale_ip, p.effective_port);
                let label = format!("{}  ({})", p.hostname, target);
                let item = MenuItem::with_id(app, &id, label, true, None::<&str>)
                    .map_err(|e| e.to_string())?;
                menu.append(&item).map_err(|e| e.to_string())?;
                targets.push((id, target));
            }
        }
        TRAY_PEERS.replace(targets);

        menu.append(&PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;

        let restart_item = MenuItem::with_id(
            app,
            "restart_rustdesk",
            tr(&pack, "tray.restart_rustdesk", "Restart RustDesk Service"),
            true,
            None::<&str>,
        )
        .map_err(|e| e.to_string())?;
        menu.append(&restart_item).map_err(|e| e.to_string())?;

        #[cfg(target_os = "windows")]
        {
            let reset_privacy_item = MenuItem::with_id(
                app,
                "reset_privacy_screen",
                tr(&pack, "tray.reset_privacy_screen", "Reset Stuck Privacy Screen"),
                true,
                None::<&str>,
            )
            .map_err(|e| e.to_string())?;
            menu.append(&reset_privacy_item).map_err(|e| e.to_string())?;
        }

        let auto_enabled = app.autolaunch().is_enabled().unwrap_or(false);
        let auto_item = CheckMenuItem::with_id(
            app,
            "toggle_autostart",
            tr(&pack, "tray.autostart", "Start at Login"),
            true,
            auto_enabled,
            None::<&str>,
        )
        .map_err(|e| e.to_string())?;
        menu.append(&auto_item).map_err(|e| e.to_string())?;

        menu.append(&PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;

        let exit_item = MenuItem::with_id(
            app,
            "exit_app",
            tr(&pack, "tray.exit", "Exit"),
            true,
            None::<&str>,
        )
        .map_err(|e| e.to_string())?;
        menu.append(&exit_item).map_err(|e| e.to_string())?;

        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
        Ok(())
    }
}

mod once_cell_shim {
    use super::Mutex;

    pub struct PeerMap {
        inner: Mutex<Vec<(String, String)>>,
    }

    impl PeerMap {
        pub const fn new() -> Self {
            Self {
                inner: Mutex::new(Vec::new()),
            }
        }

        pub fn replace(&self, items: Vec<(String, String)>) {
            if let Ok(mut guard) = self.inner.lock() {
                *guard = items;
            }
        }

        pub fn lookup(&self, id: &str) -> Option<String> {
            self.inner
                .lock()
                .ok()
                .and_then(|g| g.iter().find(|(k, _)| k == id).map(|(_, v)| v.clone()))
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit("window-shown", ());
    }
}

fn maybe_handle_cli_helper() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();

    #[cfg(target_os = "windows")]
    if let Some(pos) = args.iter().position(|a| a == "--run-elevated-ps") {
        let Some(script_path) = args.get(pos + 1) else {
            return Some(2);
        };
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            script_path,
        ]);
        tailscale::configure_hidden_command(&mut cmd);
        return match cmd.status() {
            Ok(s) => Some(s.code().unwrap_or(1)),
            Err(_) => Some(1),
        };
    }

    #[cfg(target_os = "linux")]
    if let Some(pos) = args.iter().position(|a| a == "--run-elevated-sh") {
        let Some(script_path) = args.get(pos + 1) else {
            return Some(2);
        };
        return match std::process::Command::new("/bin/sh").arg(script_path).status() {
            Ok(s) => Some(s.code().unwrap_or(1)),
            Err(_) => Some(1),
        };
    }

    if let Some(pos) = args.iter().position(|a| a == "--apply-toml") {
        let Some(toml_path) = args.get(pos + 1) else {
            eprintln!("Missing <toml_path> argument.");
            return Some(2);
        };
        let Some(opts_path) = args.get(pos + 2) else {
            eprintln!("Missing <options_json_path> argument.");
            return Some(2);
        };
        let target = Path::new(toml_path);
        if target.file_name().and_then(|n| n.to_str()) != Some("RustDesk2.toml") {
            eprintln!("Refusing to patch non-RustDesk2.toml target: {}", toml_path);
            return Some(3);
        }
        let opts_raw = match fs::read_to_string(opts_path) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("Failed to read options JSON: {}", e);
                return Some(4);
            }
        };
        let opts: RustDeskDeployOptions = match serde_json::from_str(&opts_raw) {
            Ok(o) => o,
            Err(e) => {
                eprintln!("Invalid options JSON: {}", e);
                return Some(5);
            }
        };
        let existing = fs::read_to_string(target).unwrap_or_default();
        match rustdesk_toml::patch_toml(&existing, &opts) {
            Ok(patched) => {
                if let Some(parent) = target.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Err(e) = fs::write(target, patched) {
                    eprintln!("Failed to write {}: {}", toml_path, e);
                    return Some(6);
                }
                return Some(0);
            }
            Err(e) => {
                eprintln!("Failed to patch TOML: {}", e);
                return Some(7);
            }
        }
    }
    None
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(exit_code) = maybe_handle_cli_helper() {
        std::process::exit(exit_code);
    }

    if let Err(msg) = platform::enforce_user_access_on_startup() {
        eprintln!("{}", msg);
        std::process::exit(13);
    }

    let args: Vec<String> = std::env::args().collect();
    let start_in_tray = args.iter().any(|a| a == "--tray");

    tauri::Builder::default()
        .manage(AppState {
            exiting: AtomicBool::new(false),
            start_in_tray: AtomicBool::new(start_in_tray),
            revealed: AtomicBool::new(false),
            ui_locale_hint: Mutex::new(None),
            cached_peers: Mutex::new(Vec::new()),
            detached_handoffs: Mutex::new(std::collections::HashMap::new()),
            detached_window_sessions: Mutex::new(std::collections::HashMap::new()),
            detached_window_ready: Mutex::new(std::collections::HashSet::new()),
            ssh: ssh_workbench::SshManager::default(),
            local_shell: local_shell::LocalShellManager::default(),
            vault: vault::VaultManager::default(),
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--tray"]),
        ))
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if !argv.iter().any(|a| a == "--tray") {
                show_main_window(app);
            }
        }))
        .setup(move |app| {
            let handle = app.handle().clone();
            let rt = config::get_runtime_info();
            diag_log::info(
                "app",
                format!(
                    "Startup v{} ({}/{} mode={:?})",
                    rt.version, rt.os, rt.arch, rt.mode
                ),
            );

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("RustDeskTailscale")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        show_main_window(tray.app_handle());
                    }
                    _ => {}
                })
                .on_menu_event(|app, event| {
                    let id = event.id().as_ref();
                    match id {
                        "open_dashboard" => show_main_window(app),
                        "restart_rustdesk" => {
                            let _ = std::thread::spawn(platform::restart_rustdesk_service);
                        }
                        "reset_privacy_screen" => {
                            let _ = std::thread::spawn(platform::reset_stuck_privacy_screen);
                        }
                        "toggle_autostart" => {
                            let mgr = app.autolaunch();
                            let enabled = mgr.is_enabled().unwrap_or(false);
                            let _ = if enabled {
                                mgr.disable()
                            } else {
                                mgr.enable()
                            };
                            let new_state = mgr.is_enabled().unwrap_or(!enabled);
                            let _ = app.emit("autostart-changed", new_state);
                            let state = app.state::<AppState>();
                            let peers = state
                                .cached_peers
                                .lock()
                                .map(|g| g.clone())
                                .unwrap_or_default();
                            let _ = tray_helper::refresh_tray_menu(app, &peers);
                        }
                        "exit_app" => {
                            let state = app.state::<AppState>();
                            state.exiting.store(true, Ordering::SeqCst);
                            state.local_shell.close_all();
                            tauri::async_runtime::block_on(state.ssh.disconnect_all());
                            for (_, w) in app.webview_windows() {
                                let _ = w.destroy();
                            }
                            app.exit(0);
                        }
                        other => {
                            if let Some(target) = tray_helper::TRAY_PEERS.lookup(other) {
                                let _ = platform::connect_rustdesk_target(&target);
                            }
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            if start_in_tray {
                let cfg = config::load_config();
                let handle_for_peers = handle.clone();
                std::thread::spawn(move || {
                    let mut last_state = String::new();
                    let mut last_count = usize::MAX;
                    for attempt in 0..15 {
                        if handle_for_peers
                            .state::<AppState>()
                            .exiting
                            .load(Ordering::SeqCst)
                        {
                            break;
                        }
                        let ts = tailscale::get_status(&cfg);
                        let online_count = ts.peers.iter().filter(|p| p.online).count();
                        if attempt == 0 || ts.backend_state != last_state || online_count != last_count {
                            last_state = ts.backend_state.clone();
                            last_count = online_count;
                            let _ = tray_helper::refresh_tray_menu(&handle_for_peers, &ts.peers);
                        }
                        if ts.running && online_count > 0 {
                            break;
                        }
                        std::thread::sleep(std::time::Duration::from_secs(4));
                    }
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label().to_string();
            let app = window.app_handle();
            let state = app.state::<AppState>();
            if label == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if !state.exiting.load(Ordering::SeqCst) {
                        let policy = state.vault.current_lock_policy();
                        let cfg = config::load_config();
                        if cfg.close_to_tray && platform::is_system_tray_available() {
                            if policy.mode == "trigger" && policy.lock_on_hide {
                                let _ = state.vault.lock();
                                let _ = app.emit("vault-locked", ());
                            }
                            api.prevent_close();
                            let _ = window.hide();
                        } else if policy.mode == "trigger" && policy.lock_on_close {
                            let _ = state.vault.lock();
                        }
                    }
                }
            } else if label.starts_with("term-") {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if !state.exiting.load(Ordering::SeqCst) {
                            let has_session = state
                                .detached_window_sessions
                                .lock()
                                .ok()
                                .map(|m| m.get(&label).map(|v| !v.is_empty()).unwrap_or(false))
                                .unwrap_or(false);
                            let is_ready = state
                                .detached_window_ready
                                .lock()
                                .ok()
                                .map(|s| s.contains(&label))
                                .unwrap_or(false);
                            if has_session && is_ready {
                                api.prevent_close();
                                let _ = window.emit("detached-window-close-requested", label);
                            }
                        }
                    }
                    WindowEvent::Destroyed => {
                        if let Ok(mut ready) = state.detached_window_ready.lock() {
                            ready.remove(&label);
                        }
                        if let Ok(mut handoffs) = state.detached_handoffs.lock() {
                            handoffs.remove(&label);
                        }
                        let sids = state
                            .detached_window_sessions
                            .lock()
                            .ok()
                            .and_then(|mut m| m.remove(&label))
                            .unwrap_or_default();
                        for sid in sids {
                            let _ = state.local_shell.close(&sid);
                            let app_h = app.clone();
                            let sid_c = sid.clone();
                            tauri::async_runtime::spawn(async move {
                                let st = app_h.state::<AppState>();
                                let _ = st.ssh.disconnect(&sid_c).await;
                            });
                            let _ = app.emit("detached-session-closed", sid);
                        }
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::reveal_main_window,
            commands::focus_main_window,
            commands::get_runtime_info,
            commands::get_fast_overview,
            commands::get_system_health,
            commands::get_env_overview,
            commands::refresh_peers,
            commands::ping_peer,
            commands::get_network_diagnostics,
            commands::get_tailscale_netcheck,
            commands::generate_diagnostic_report,
            commands::pick_diagnostic_save_path,
            commands::save_diagnostic_report,
            commands::detect_external_editors,
            commands::check_app_update,
            commands::check_companion_updates,
            commands::download_and_apply_update,
            commands::get_app_config,
            commands::save_app_config,
            commands::list_locales,
            commands::get_locale_pack,
            commands::open_locales_dir,
            commands::install_tailscale,
            commands::start_tailscale_login,
            commands::set_tailscale_unattended,
            commands::install_rustdesk,
            commands::install_rustdesk_virtual_display_driver,
            commands::deploy_rustdesk_config,
            commands::restart_rustdesk_service,
            commands::reset_rustdesk_privacy_screen,
            commands::set_viewer_auto_privacy,
            commands::connect_peer,
            commands::connect_rustdesk_file_transfer,
            commands::local_fs_list_roots,
            commands::local_fs_list_dir,
            commands::local_fs_mkdir,
            commands::local_fs_delete,
            commands::local_fs_rename,
            commands::local_fs_exists,
            commands::get_default_download_dir,
            commands::pick_local_folder,
            commands::get_user_access_status,
            commands::apply_user_access_policy,
            commands::local_fs_open_folder,
            commands::sftp_start_transfer,
            commands::sftp_pause_transfer,
            commands::sftp_cancel_transfer,
            commands::connect_rdp_peer,
            commands::connect_rustdesk_id,
            commands::probe_peer_channels,
            commands::probe_tcp_endpoints,
            commands::probe_tcp_endpoints_detailed,
            commands::get_ssh_config_hint,
            commands::list_ssh_config_aliases,
            commands::list_local_ssh_keys,
            commands::ssh_connect,
            commands::ssh_write,
            commands::ssh_write_bytes,
            commands::ssh_resize,
            commands::ssh_disconnect,
            commands::sftp_list_dir,
            commands::sftp_mkdir,
            commands::sftp_delete,
            commands::sftp_rename,
            commands::sftp_upload_file,
            commands::sftp_download_file,
            commands::sftp_exists,
            commands::sftp_stat,
            commands::sftp_chmod,
            commands::sftp_read_text,
            commands::sftp_write_text,
            commands::sftp_open_external_edit,
            commands::sftp_upload_external_edit,
            commands::sftp_stop_external_watch,
            commands::list_local_shell_profiles,
            commands::local_shell_start,
            commands::local_shell_write,
            commands::local_shell_write_bytes,
            commands::local_shell_resize,
            commands::local_shell_close,
            commands::open_external_ssh_terminal,
            commands::open_detached_terminal_window,
            commands::reveal_detached_terminal_window,
            commands::take_detached_terminal_handoff,
            commands::list_terminal_windows,
            commands::update_detached_window_session,
            commands::merge_terminal_tab_to_window,
            commands::transfer_terminal_tab_by_drop,
            commands::merge_detached_terminal_to_main,
            commands::close_detached_terminal_window,
            commands::sftp_download_entry,
            commands::vault_get_snapshot,
            commands::vault_unlock,
            commands::vault_lock,
            commands::vault_hard_lock,
            commands::probe_peer_display_via_ssh,
            commands::vault_enable_master,
            commands::vault_change_master,
            commands::vault_disable_master,
            commands::vault_save_credential,
            commands::vault_delete_credential,
            commands::vault_save_device_key,
            commands::vault_delete_device_key,
            commands::vault_save_session,
            commands::vault_delete_session,
            commands::vault_set_lock_policy,
            commands::pick_vault_backup_save_path,
            commands::pick_vault_backup_open_path,
            commands::vault_export_backup,
            commands::vault_import_backup,
            commands::ssh_add_tunnel,
            commands::ssh_list_tunnels,
            commands::ssh_remove_tunnel,
            commands::get_openssh_status,
            commands::install_openssh_server,
            commands::get_rdp_server_status,
            commands::install_rdp_server,
            commands::open_rustdesk_app,
            commands::open_power_settings,
            commands::open_external_url,
            commands::get_autostart_enabled,
            commands::set_autostart_enabled,
            commands::exit_application,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
