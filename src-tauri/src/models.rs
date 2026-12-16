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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub language: String,
    pub default_port: u16,
    pub peer_ports: HashMap<String, u16>,
    pub connection_mode: ConnectionMode,
    pub close_to_tray: bool,
    pub theme: String,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            language: "auto".to_string(),
            default_port: 21118,
            peer_ports: HashMap::new(),
            connection_mode: ConnectionMode::TailscaleDirect,
            close_to_tray: true,
            theme: "system".to_string(),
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
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    pub installed: bool,
    pub binary_path: Option<String>,
    pub running: bool,
    pub logged_in: bool,
    pub backend_state: String,
    pub self_hostname: Option<String>,
    pub local_ip: Option<String>,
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
    pub service_running: bool,
    pub direct_ip_enabled: bool,
    pub direct_access_port: Option<u16>,
    pub port_listening: bool,
    pub user_config_path: Option<String>,
    pub service_config_path: Option<String>,
    pub server_config: RustDeskServerConfig,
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
    pub version: String,
    pub author: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocaleSummary {
    pub code: String,
    pub name: String,
    pub native_name: String,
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
