use crate::models::{
    ActionResult, AppConfig, FirewallStatus, OpenSshStatus, PowerHealthStatus, RdpServerStatus,
    RustDeskDeployOptions, RustDeskStatus, UserAccessPolicy, UserAccessStatus,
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

pub fn find_rustdesk_binary() -> Option<String> {
    imp::find_rustdesk_binary()
}

pub fn detect_rustdesk_version(binary_path: Option<&str>) -> Option<String> {
    imp::detect_rustdesk_version(binary_path)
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

pub fn set_tailscale_unattended(
    enabled: bool,
    delayed_auto: bool,
    install_watchdog: bool,
) -> ActionResult {
    imp::set_tailscale_unattended(enabled, delayed_auto, install_watchdog)
}

pub fn get_tailscale_boot_status() -> (Option<String>, Option<bool>) {
    imp::get_tailscale_boot_status()
}

pub fn get_tailscale_boot_event_7001_summary() -> Option<String> {
    imp::get_tailscale_boot_event_7001_summary()
}

pub fn install_rustdesk(app: Option<&AppHandle>, cfg: &AppConfig) -> ActionResult {
    imp::install_rustdesk(app, cfg)
}

pub fn install_virtual_display_driver() -> ActionResult {
    imp::install_virtual_display_driver()
}

pub fn deploy_rustdesk_config(opts: &RustDeskDeployOptions) -> ActionResult {
    imp::deploy_rustdesk_config(opts)
}

pub fn restart_rustdesk_service() -> ActionResult {
    imp::restart_rustdesk_service()
}

pub fn reset_stuck_privacy_screen() -> ActionResult {
    imp::reset_stuck_privacy_screen()
}

pub fn apply_viewer_auto_privacy_preference(enabled: bool) -> ActionResult {
    let Some(cfg_dir) = imp::rustdesk_user_config_dir() else {
        return ActionResult::err("Could not locate local RustDesk config directory.", None);
    };
    if let Err(e) = std::fs::create_dir_all(&cfg_dir) {
        return ActionResult::err(
            "Failed to create local RustDesk config directory.",
            Some(e.to_string()),
        );
    }
    let main_toml_path = cfg_dir.join("RustDesk2.toml");
    let existing = std::fs::read_to_string(&main_toml_path).unwrap_or_default();
    let patched = match crate::rustdesk_toml::patch_viewer_privacy_default(&existing, enabled) {
        Ok(s) => s,
        Err(e) => return ActionResult::err("Failed to patch RustDesk2.toml.", Some(e)),
    };
    if let Err(e) = std::fs::write(&main_toml_path, patched) {
        return ActionResult::err("Failed to write RustDesk2.toml.", Some(e.to_string()));
    }

    let mut updated_peers = 0usize;
    let peers_dir = cfg_dir.join("peers");
    if peers_dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&peers_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) != Some("toml") {
                    continue;
                }
                let Ok(raw) = std::fs::read_to_string(&p) else {
                    continue;
                };
                if let Ok(next) = crate::rustdesk_toml::patch_peer_privacy_mode(&raw, enabled) {
                    if std::fs::write(&p, next).is_ok() {
                        updated_peers += 1;
                    }
                }
            }
        }
    }

    let state_word = if enabled { "enabled" } else { "disabled" };
    ActionResult::ok(
        format!(
            "Auto-request privacy mode {} (updated RustDesk2.toml and {} peer profile(s)).",
            state_word, updated_peers
        ),
        None,
    )
}

fn sync_peer_auto_privacy_before_connect(target: &str) {
    let cfg = crate::config::load_config();
    if !cfg.auto_request_privacy_on_connect {
        return;
    }
    let Some(cfg_dir) = imp::rustdesk_user_config_dir() else {
        return;
    };
    let main_toml_path = cfg_dir.join("RustDesk2.toml");
    let existing = std::fs::read_to_string(&main_toml_path).unwrap_or_default();
    if let Ok(patched) = crate::rustdesk_toml::patch_viewer_privacy_default(&existing, true) {
        let _ = std::fs::write(&main_toml_path, patched);
    }
    let peer_file = cfg_dir
        .join("peers")
        .join(crate::rustdesk_toml::peer_config_filename(target));
    if peer_file.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&peer_file) {
            if let Ok(next) = crate::rustdesk_toml::patch_peer_privacy_mode(&raw, true) {
                let _ = std::fs::write(&peer_file, next);
            }
        }
    }
}

pub fn connect_rustdesk_target(target: &str) -> ActionResult {
    sync_peer_auto_privacy_before_connect(target);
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

pub fn policy_file_path() -> std::path::PathBuf {
    #[cfg(target_os = "windows")]
    {
        std::path::PathBuf::from(r"C:\ProgramData\RustDeskTailscale\allowed-users.json")
    }
    #[cfg(target_os = "linux")]
    {
        std::path::PathBuf::from("/etc/rustdesk-tailscale/allowed-users.json")
    }
    #[cfg(target_os = "macos")]
    {
        std::path::PathBuf::from(
            "/Library/Application Support/RustDeskTailscale/allowed-users.json",
        )
    }
}

pub fn sanitize_allowed_users(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in raw {
        let u = item.trim();
        if u.is_empty() || u.len() > 64 {
            continue;
        }
        let valid = u.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || c == '.'
                || c == '_'
                || c == '-'
                || (cfg!(target_os = "windows") && c == ' ')
        });
        if !valid {
            continue;
        }
        let exists = if cfg!(target_os = "windows") {
            out.iter().any(|x: &String| x.eq_ignore_ascii_case(u))
        } else {
            out.iter().any(|x: &String| x == u)
        };
        if !exists {
            out.push(u.to_string());
        }
    }
    out
}

pub fn is_user_allowed(policy: &UserAccessPolicy, current_user: &str) -> bool {
    if !policy.enabled {
        return true;
    }
    let cur = current_user.trim();
    if cur.is_empty() {
        return false;
    }
    #[cfg(not(target_os = "windows"))]
    if cur == "root" {
        return true;
    }
    if cfg!(target_os = "windows") {
        policy
            .allowed_users
            .iter()
            .any(|u| u.eq_ignore_ascii_case(cur))
    } else {
        policy.allowed_users.iter().any(|u| u == cur)
    }
}

pub fn parse_user_access_policy_str(raw: &str) -> UserAccessPolicy {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return UserAccessPolicy::default();
    }
    serde_json::from_str::<UserAccessPolicy>(cleaned).unwrap_or_default()
}

pub fn load_user_access_policy() -> UserAccessPolicy {
    let path = policy_file_path();
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return UserAccessPolicy::default();
    };
    parse_user_access_policy_str(&raw)
}

pub fn get_user_access_status() -> UserAccessStatus {
    let mut current_user = imp::current_os_username();
    let mut system_users = imp::list_system_users();
    if !current_user.is_empty() {
        if cfg!(target_os = "windows") {
            if let Some(matched) = system_users
                .iter()
                .find(|u| u.eq_ignore_ascii_case(&current_user))
                .cloned()
            {
                current_user = matched;
            } else {
                system_users.insert(0, current_user.clone());
            }
        } else if !system_users.iter().any(|u| u == &current_user) {
            system_users.insert(0, current_user.clone());
        }
    }
    let mut policy = load_user_access_policy();
    if cfg!(target_os = "windows") {
        let mut deduped = Vec::new();
        for u in policy.allowed_users {
            let canonical = system_users
                .iter()
                .find(|s| s.eq_ignore_ascii_case(&u))
                .cloned()
                .unwrap_or(u);
            if !deduped.iter().any(|x: &String| x.eq_ignore_ascii_case(&canonical)) {
                deduped.push(canonical);
            }
        }
        policy.allowed_users = deduped;
    }
    UserAccessStatus {
        supported: true,
        current_user,
        system_users,
        policy,
        policy_path: policy_file_path().to_string_lossy().to_string(),
    }
}

pub fn apply_user_access_policy(mut policy: UserAccessPolicy) -> ActionResult {
    policy.allowed_users = sanitize_allowed_users(&policy.allowed_users);
    if policy.enabled && policy.allowed_users.is_empty() {
        return ActionResult::err("Select at least one allowed OS user.", None);
    }
    imp::apply_user_access_policy(&policy)
}

pub fn enforce_user_access_on_startup() -> Result<(), String> {
    let policy = load_user_access_policy();
    if !policy.enabled {
        return Ok(());
    }
    let current_user = imp::current_os_username();
    if is_user_allowed(&policy, &current_user) {
        return Ok(());
    }
    let msg = format!(
        "Access denied: OS user '{}' is not authorized to launch RustDeskTailscale.",
        current_user
    );
    imp::show_access_denied_dialog(&current_user);
    Err(msg)
}

#[cfg(target_os = "linux")]
pub fn install_local_deb_package(deb_path: &std::path::Path) -> ActionResult {
    imp::install_local_deb_package(deb_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_allowed_users_filters_unsafe_chars() {
        let raw = vec![
            "alice".to_string(),
            " bob ".to_string(),
            "bad;rm -rf".to_string(),
            "../root".to_string(),
            "alice".to_string(),
            "".to_string(),
            "dev-user_1.2".to_string(),
        ];
        let clean = sanitize_allowed_users(&raw);
        assert_eq!(clean, vec!["alice", "bob", "dev-user_1.2"]);
    }

    #[test]
    fn is_user_allowed_enforces_whitelist_and_allows_root() {
        let disabled = UserAccessPolicy {
            enabled: false,
            allowed_users: vec!["alice".to_string()],
            restrict_shortcuts: true,
        };
        assert!(is_user_allowed(&disabled, "bob"));

        let enabled = UserAccessPolicy {
            enabled: true,
            allowed_users: vec!["alice".to_string()],
            restrict_shortcuts: true,
        };
        assert!(is_user_allowed(&enabled, "alice"));
        assert!(!is_user_allowed(&enabled, "bob"));
        #[cfg(not(target_os = "windows"))]
        assert!(is_user_allowed(&enabled, "root"));
    }

    #[test]
    fn user_access_policy_defaults_and_roundtrip() {
        let def = UserAccessPolicy::default();
        assert!(!def.enabled);
        assert!(def.allowed_users.is_empty());
        assert!(def.restrict_shortcuts);
        let parsed: UserAccessPolicy = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, def);
        let policy = UserAccessPolicy {
            enabled: true,
            allowed_users: vec!["alice".to_string(), "bob".to_string()],
            restrict_shortcuts: true,
        };
        let json = serde_json::to_string(&policy).unwrap();
        let roundtrip: UserAccessPolicy = serde_json::from_str(&json).unwrap();
        assert_eq!(roundtrip, policy);
    }

    #[test]
    fn parse_user_access_policy_strips_utf8_bom() {
        let bom_json = "\u{feff}{\"enabled\":true,\"allowedUsers\":[\"Administrator\"],\"restrictShortcuts\":true}";
        let parsed = parse_user_access_policy_str(bom_json);
        assert!(parsed.enabled);
        assert_eq!(parsed.allowed_users, vec!["Administrator"]);
        assert!(parsed.restrict_shortcuts);
    }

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
