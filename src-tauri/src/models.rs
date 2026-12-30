use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionMode {
    TailscaleDirect,
    SelfHostedPublic,
}

impl Default for ConnectionMode {
    fn default() -> Self {
        Self::TailscaleDirect
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeMode {
    Portable,
    Installed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub mode: RuntimeMode,
    pub exe_dir: String,
    pub config_dir: String,
    pub locales_dir: String,
    pub version: String,
    pub os: String,
    pub arch: String,
    pub tray_supported: bool,
}

fn default_language() -> String {
    "auto".to_string()
}

fn default_port() -> u16 {
    21118
}

fn default_close_to_tray() -> bool {
    true
}

fn default_theme() -> String {
    "system".to_string()
}

fn default_mirror_preset() -> String {
    "auto".to_string()
}

fn default_true() -> bool {
    true
}

fn default_terminal_font_size() -> u16 {
    13
}

fn default_external_editor_preset() -> String {
    "system".to_string()
}

fn default_rdp_quality() -> String {
    "smooth".to_string()
}

fn default_auto_update_interval_hours() -> u32 {
    6
}

fn default_ssh_keepalive_interval_sec() -> u32 {
    30
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_port")]
    pub default_port: u16,
    #[serde(default)]
    pub peer_ports: HashMap<String, u16>,
    #[serde(default)]
    pub peer_rdp_ports: HashMap<String, u16>,
    #[serde(default)]
    pub peer_ssh_ports: HashMap<String, u16>,
    #[serde(default)]
    pub peer_ssh_users: HashMap<String, String>,
    #[serde(default)]
    pub peer_aliases: HashMap<String, String>,
    #[serde(default)]
    pub peer_transfer_defaults: HashMap<String, TransferDefaultPref>,
    #[serde(default)]
    pub sftp_download_dir: String,
    #[serde(default)]
    pub sftp_download_no_prompt: bool,
    #[serde(default)]
    pub sftp_session_download_prefs: HashMap<String, SftpSessionDownloadPref>,
    #[serde(default)]
    pub connection_mode: ConnectionMode,
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_mirror_preset")]
    pub mirror_preset: String,
    #[serde(default)]
    pub custom_mirror_prefix: String,
    #[serde(default)]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub auto_update_schedule_enabled: bool,
    #[serde(default = "default_auto_update_interval_hours")]
    pub auto_update_interval_hours: u32,
    #[serde(default)]
    pub include_prerelease: bool,
    #[serde(default)]
    pub custom_rustdesk_path: String,
    #[serde(default = "default_true")]
    pub auto_ping_on_open: bool,
    #[serde(default = "default_true")]
    pub show_startup_tips: bool,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default)]
    pub headless_peers: HashMap<String, bool>,
    #[serde(default = "default_terminal_font_size")]
    pub terminal_font_size: u16,
    #[serde(default = "default_true")]
    pub auto_ssh_display_probe: bool,
    #[serde(default = "default_true")]
    pub ssh_keepalive_enabled: bool,
    #[serde(default = "default_ssh_keepalive_interval_sec")]
    pub ssh_keepalive_interval_sec: u32,
    #[serde(default)]
    pub ssh_auto_reconnect: bool,
    #[serde(default)]
    pub vault_lock_policy: VaultLockPolicy,
    #[serde(default = "default_external_editor_preset")]
    pub external_editor_preset: String,
    #[serde(default)]
    pub external_editor_path: String,
    #[serde(default = "default_rdp_quality")]
    pub rdp_quality: String,
    #[serde(default)]
    pub auto_request_privacy_on_connect: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            language: default_language(),
            default_port: default_port(),
            peer_ports: HashMap::new(),
            peer_rdp_ports: HashMap::new(),
            peer_ssh_ports: HashMap::new(),
            peer_ssh_users: HashMap::new(),
            peer_aliases: HashMap::new(),
            peer_transfer_defaults: HashMap::new(),
            sftp_download_dir: String::new(),
            sftp_download_no_prompt: false,
            sftp_session_download_prefs: HashMap::new(),
            connection_mode: ConnectionMode::TailscaleDirect,
            close_to_tray: default_close_to_tray(),
            theme: default_theme(),
            mirror_preset: default_mirror_preset(),
            custom_mirror_prefix: String::new(),
            auto_check_updates: false,
            auto_update_schedule_enabled: false,
            auto_update_interval_hours: default_auto_update_interval_hours(),
            include_prerelease: false,
            custom_rustdesk_path: String::new(),
            auto_ping_on_open: true,
            show_startup_tips: true,
            sidebar_collapsed: false,
            headless_peers: HashMap::new(),
            terminal_font_size: default_terminal_font_size(),
            auto_ssh_display_probe: true,
            ssh_keepalive_enabled: true,
            ssh_keepalive_interval_sec: default_ssh_keepalive_interval_sec(),
            ssh_auto_reconnect: false,
            vault_lock_policy: VaultLockPolicy::default(),
            external_editor_preset: default_external_editor_preset(),
            external_editor_path: String::new(),
            rdp_quality: default_rdp_quality(),
            auto_request_privacy_on_connect: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerInfo {
    pub hostname: String,
    pub os: String,
    pub online: bool,
    pub tailscale_ip: String,
    pub ipv6: Option<String>,
    pub dns_name: String,
    pub effective_port: u16,
    pub connection_type: String,
    pub cur_addr: Option<String>,
    pub relay: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingResult {
    pub ip: String,
    pub reachable: bool,
    pub mode: String,
    pub endpoint: Option<String>,
    pub latency_ms: Option<f64>,
    pub raw_output: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedProxyClient {
    pub id: String,
    pub label: String,
    pub matched_names: Vec<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClashBypassSnippets {
    pub detected_proxies: Vec<String>,
    pub detected_clients: Vec<DetectedProxyClient>,
    pub yaml_snippet: String,
    pub js_override_snippet: String,
    pub js_merge_snippet: String,
    pub v2rayn_snippet: String,
    pub singbox_snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub is_prerelease: bool,
    pub source: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub sha256sums_url: Option<String>,
    pub release_notes: String,
    pub release_page_url: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub task_id: String,
    pub filename: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<f64>,
    pub speed_bps: f64,
    pub stage: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CompanionComponentUpdate {
    pub name: String,
    pub installed: bool,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub release_page_url: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CompanionUpdateCheckResult {
    pub tailscale: CompanionComponentUpdate,
    pub rustdesk: CompanionComponentUpdate,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    pub installed: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub running: bool,
    pub logged_in: bool,
    pub backend_state: String,
    pub self_hostname: Option<String>,
    pub local_ip: Option<String>,
    #[serde(default)]
    pub self_ipv6: Option<String>,
    pub auth_url: Option<String>,
    #[serde(default)]
    pub health: Vec<String>,
    #[serde(default)]
    pub exit_node_active: bool,
    #[serde(default)]
    pub unattended: Option<bool>,
    #[serde(default)]
    pub service_start_mode: Option<String>,
    #[serde(default)]
    pub boot_watchdog_installed: Option<bool>,
    #[serde(default)]
    pub self_key_expiry: Option<String>,
    pub peers: Vec<PeerInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RustDeskServerConfig {
    pub rendezvous_server: Option<String>,
    pub custom_rendezvous_server: Option<String>,
    pub relay_server: Option<String>,
    pub api_server: Option<String>,
    pub key: Option<String>,
    pub has_self_hosted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RustDeskStatus {
    pub installed: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub service_running: bool,
    pub direct_ip_enabled: bool,
    pub direct_access_port: Option<u16>,
    pub port_listening: bool,
    pub user_config_path: Option<String>,
    pub service_config_path: Option<String>,
    pub server_config: RustDeskServerConfig,
    pub allow_remote_config_modification: bool,
    pub verification_method: Option<String>,
    pub has_permanent_password: bool,
    pub enable_privacy_mode: bool,
    pub privacy_mode_impl: Option<String>,
    pub privacy_mode_configured: bool,
    pub virtual_display_driver_installed: bool,
    pub virtual_display_inf_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FirewallStatus {
    pub supported: bool,
    pub tailscale_rule_present: bool,
    pub tailscale_rule_port: Option<u16>,
    pub strict_mode_active: bool,
    pub broad_rustdesk_rules_count: usize,
    pub details: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PowerHealthStatus {
    pub checked: bool,
    pub ac_sleep_minutes: Option<u32>,
    pub ac_hibernate_minutes: Option<u32>,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvOverview {
    pub os: String,
    pub is_admin: bool,
    pub tailscale: TailscaleStatus,
    pub rustdesk: RustDeskStatus,
    pub firewall: FirewallStatus,
    pub power: PowerHealthStatus,
    pub setup_complete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemHealthResult {
    pub firewall: FirewallStatus,
    pub power: PowerHealthStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfHostedServerInput {
    pub custom_rendezvous_server: String,
    pub relay_server: String,
    pub api_server: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum ServerConfigAction {
    Preserve,
    Update(SelfHostedServerInput),
    ClearToDefault,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RustDeskDeployOptions {
    pub enable_direct_ip: bool,
    pub direct_port: u16,
    pub apply_tailscale_firewall: bool,
    pub disable_broad_firewall_rules: bool,
    pub server_config_action: ServerConfigAction,
    #[serde(default)]
    pub allow_remote_config_modification: Option<bool>,
    #[serde(default)]
    pub verification_method: Option<String>,
    #[serde(default)]
    pub permanent_password: Option<String>,
    #[serde(default)]
    pub enable_privacy_mode: Option<bool>,
    #[serde(default)]
    pub privacy_mode_impl: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub success: bool,
    pub message: String,
    pub details: Option<String>,
    pub needs_elevation_cancelled: bool,
}

impl ActionResult {
    pub fn ok(message: impl Into<String>, details: Option<String>) -> Self {
        Self {
            success: true,
            message: message.into(),
            details,
            needs_elevation_cancelled: false,
        }
    }

    pub fn err(message: impl Into<String>, details: Option<String>) -> Self {
        Self {
            success: false,
            message: message.into(),
            details,
            needs_elevation_cancelled: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocaleMeta {
    pub code: String,
    pub name: String,
    pub native_name: String,
    pub short_code: String,
    pub version: String,
    pub author: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocaleSummary {
    pub code: String,
    pub name: String,
    pub native_name: String,
    pub short_code: String,
    pub version: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalePack {
    pub meta: LocaleMeta,
    pub source: String,
    pub messages: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerProbeResult {
    pub ip: String,
    pub rustdesk_open: bool,
    pub rdp_open: bool,
    pub ssh_open: bool,
}

fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshJumpHop {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub auth_type: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub key_passphrase: Option<String>,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub device_key_id: Option<String>,
    #[serde(default)]
    pub identities_only: bool,
    #[serde(default)]
    pub source_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TunnelTemplate {
    pub id: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    #[serde(default)]
    pub label: String,
    #[serde(default = "default_true")]
    pub auto_start: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigCandidate {
    pub alias: String,
    pub host_name: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    #[serde(default)]
    pub proxy_jump: Option<String>,
    #[serde(default)]
    pub identities_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHint {
    pub matched_user: Option<String>,
    pub matched_port: Option<u16>,
    pub matched_key: Option<String>,
    #[serde(default)]
    pub matched_proxy_jump: Option<String>,
    #[serde(default)]
    pub matched_identities_only: bool,
    pub identity_files: Vec<String>,
    #[serde(default)]
    pub candidates: Vec<SshConfigCandidate>,
    #[serde(default)]
    pub known_users: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConnectRequest {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub key_passphrase: Option<String>,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub device_key_id: Option<String>,
    #[serde(default)]
    pub identities_only: bool,
    #[serde(default)]
    pub proxy_jump: Option<String>,
    #[serde(default)]
    pub jump_hops: Vec<SshJumpHop>,
    #[serde(default)]
    pub saved_session_id: Option<String>,
    pub cols: u32,
    pub rows: u32,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub startup_shell: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConnectResponse {
    pub session_id: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub sftp_ready: bool,
    pub initial_cwd: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshOutputEvent {
    pub session_id: String,
    pub data_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshClosedEvent {
    pub session_id: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub mtime: Option<u32>,
    pub permissions: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpListResult {
    pub cwd: String,
    pub entries: Vec<SftpEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntryDetails {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub mtime: Option<u32>,
    pub permissions: Option<u32>,
    pub link_target: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshDiskMetric {
    pub mount: String,
    pub used_pct: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshMetricsEvent {
    pub session_id: String,
    pub hostname: String,
    pub cpu_pct: Option<f32>,
    pub mem_used_gb: Option<f32>,
    pub mem_total_gb: Option<f32>,
    pub net_rx_mbps: Option<f32>,
    pub net_tx_mbps: Option<f32>,
    pub uptime: String,
    pub users: String,
    pub disks: Vec<SshDiskMetric>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OpenSshStatus {
    pub supported: bool,
    pub installed: bool,
    pub running: bool,
    pub port: u16,
    pub details: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RdpServerStatus {
    pub supported: bool,
    pub installed: bool,
    pub running: bool,
    pub port: u16,
    pub details: String,
}

fn default_lock_mode() -> String {
    "timeout".to_string()
}

fn default_lock_timeout_minutes() -> u32 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultLockPolicy {
    #[serde(default = "default_lock_mode")]
    pub mode: String,
    #[serde(default = "default_lock_timeout_minutes")]
    pub timeout_minutes: u32,
    #[serde(default = "default_true")]
    pub lock_on_hide: bool,
    #[serde(default)]
    pub lock_on_blur: bool,
    #[serde(default)]
    pub lock_on_close: bool,
    #[serde(default)]
    pub allow_launch_while_locked: bool,
}

impl Default for VaultLockPolicy {
    fn default() -> Self {
        Self {
            mode: default_lock_mode(),
            timeout_minutes: default_lock_timeout_minutes(),
            lock_on_hide: true,
            lock_on_blur: false,
            lock_on_close: false,
            allow_launch_while_locked: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshDisplayStateEvent {
    pub session_id: String,
    pub host: String,
    pub label: Option<String>,
    pub headless: bool,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshDisplayProbeRequest {
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub os_hint: Option<String>,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub device_key_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshDisplayProbeResult {
    pub state: String,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnelInfo {
    pub tunnel_id: String,
    pub session_id: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub master_protected: bool,
    pub unlocked: bool,
    #[serde(default)]
    pub lock_state: String,
    #[serde(default)]
    pub can_launch_saved: bool,
    pub has_credentials: bool,
    pub credential_count: usize,
    pub device_key_count: usize,
    pub session_count: usize,
    #[serde(default)]
    pub lock_policy: VaultLockPolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultCredentialSummary {
    pub id: String,
    pub nickname: String,
    pub username: String,
    pub has_password: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultDeviceKeySummary {
    pub id: String,
    pub nickname: String,
    pub host: String,
    pub username: String,
    pub key_path: String,
    pub has_passphrase: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSession {
    pub id: String,
    pub host: String,
    #[serde(default)]
    pub hostname: String,
    pub protocol: String,
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub auth_type: String,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub device_key_id: Option<String>,
    #[serde(default)]
    pub is_custom_host: bool,
    #[serde(default)]
    pub linked_host: Option<String>,
    #[serde(default)]
    pub startup_shell: Option<String>,
    #[serde(default)]
    pub os_hint: Option<String>,
    #[serde(default)]
    pub proxy_jump: Option<String>,
    #[serde(default)]
    pub identities_only: bool,
    #[serde(default)]
    pub tunnel_templates: Vec<TunnelTemplate>,
    #[serde(default)]
    pub fallback_session_id: Option<String>,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VaultSnapshot {
    pub status: VaultStatus,
    pub credentials: Vec<VaultCredentialSummary>,
    pub device_keys: Vec<VaultDeviceKeySummary>,
    pub sessions: Vec<SavedSession>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCredentialInput {
    #[serde(default)]
    pub id: Option<String>,
    pub nickname: String,
    pub username: String,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDeviceKeyInput {
    #[serde(default)]
    pub id: Option<String>,
    pub nickname: String,
    pub host: String,
    pub username: String,
    pub key_path: String,
    #[serde(default)]
    pub passphrase: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpExternalWatchInfo {
    pub watch_id: String,
    pub session_id: String,
    pub remote_path: String,
    pub temp_path: String,
    pub filename: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpExternalModifiedEvent {
    pub watch_id: String,
    pub session_id: String,
    pub host: String,
    pub remote_path: String,
    pub temp_path: String,
    pub filename: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShellProfile {
    pub id: String,
    pub label: String,
    pub program: String,
    pub args: Vec<String>,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEditor {
    pub id: String,
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerpLatencyEntry {
    pub id: u32,
    pub code: String,
    pub latency_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetcheckReport {
    pub available: bool,
    pub udp: bool,
    pub ipv4: bool,
    pub ipv6: bool,
    pub mapping_varies_by_dest_ip: Option<bool>,
    pub upnp: bool,
    pub pmp: bool,
    pub pcp: bool,
    pub preferred_derp_id: Option<u32>,
    pub preferred_derp_code: Option<String>,
    pub preferred_derp_ms: Option<f64>,
    #[serde(default)]
    pub global_v4: Option<String>,
    #[serde(default)]
    pub global_v6: Option<String>,
    #[serde(default)]
    pub hair_pinning: Option<bool>,
    #[serde(default)]
    pub top_derp_latencies: Vec<DerpLatencyEntry>,
    pub captive_portal: bool,
    pub tip_codes: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpEndpointTarget {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShellStartRequest {
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub program: Option<String>,
    #[serde(default)]
    pub args: Option<Vec<String>>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub tab_label: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShellStartResponse {
    pub session_id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShellOutputEvent {
    pub session_id: String,
    pub data_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShellClosedEvent {
    pub session_id: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFsRoot {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFsListResult {
    pub cwd: String,
    pub parent: Option<String>,
    pub entries: Vec<LocalFsEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRequest {
    pub session_id: String,
    pub direction: String,
    pub local_path: String,
    pub remote_path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SftpSessionDownloadPref {
    #[serde(default)]
    pub download_dir: String,
    #[serde(default)]
    pub no_prompt: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TransferDefaultPref {
    pub protocol: String,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub saved_session_id: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultImportResult {
    pub snapshot: VaultSnapshot,
    pub added_credentials: usize,
    pub added_device_keys: usize,
    pub added_sessions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachedTermHandoff {
    pub session_id: String,
    pub kind: String,
    pub label: String,
    pub hostname: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub closed: bool,
    pub sftp_ready: bool,
    pub home_dir: String,
    pub cwd: String,
    pub show_hidden: bool,
    pub follow_cwd: bool,
    pub serialized_buffer_b64: String,
    #[serde(default)]
    pub reconnect_req: Option<SshConnectRequest>,
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub terminal_font_size: Option<u16>,
    #[serde(default)]
    pub default_download_dir: Option<String>,
    #[serde(default)]
    pub sftp_download_dir: Option<String>,
    #[serde(default)]
    pub sftp_download_no_prompt: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachedWindowInfo {
    pub label: String,
    pub title: String,
    pub session_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpEndpointProbeResult {
    pub open: bool,
    pub latency_ms: Option<u64>,
    #[serde(default)]
    pub os_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserAccessPolicy {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub allowed_users: Vec<String>,
    #[serde(default = "default_true")]
    pub restrict_shortcuts: bool,
}

impl Default for UserAccessPolicy {
    fn default() -> Self {
        Self {
            enabled: false,
            allowed_users: Vec::new(),
            restrict_shortcuts: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserAccessStatus {
    pub supported: bool,
    pub current_user: String,
    pub system_users: Vec<String>,
    pub policy: UserAccessPolicy,
    pub policy_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgressEvent {
    pub id: String,
    pub session_id: String,
    pub direction: String,
    pub filename: String,
    pub local_path: String,
    pub remote_path: String,
    pub is_dir: bool,
    pub transferred_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: f64,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagPeerLinkInput {
    pub hostname: String,
    pub tailscale_ip: String,
    #[serde(default)]
    pub ping_mode: Option<String>,
    #[serde(default)]
    pub ping_endpoint: Option<String>,
    #[serde(default)]
    pub ping_latency_ms: Option<f64>,
    #[serde(default)]
    pub rustdesk_open: Option<bool>,
    #[serde(default)]
    pub rdp_open: Option<bool>,
    #[serde(default)]
    pub ssh_open: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticReportResult {
    pub markdown: String,
    pub sanitized: bool,
    pub log_count: usize,
    pub generated_at: String,
}
