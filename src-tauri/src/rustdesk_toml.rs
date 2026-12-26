use crate::models::{RustDeskDeployOptions, RustDeskServerConfig, ServerConfigAction};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use toml_edit::{value, DocumentMut, Item, Table};

#[derive(Debug, Clone, Default)]
pub struct ParsedRustDeskToml {
    pub direct_ip_enabled: bool,
    pub direct_access_port: Option<u16>,
    pub server_config: RustDeskServerConfig,
    pub allow_remote_config_modification: bool,
    pub verification_method: Option<String>,
    pub enable_privacy_mode: bool,
    pub privacy_mode_impl: Option<String>,
    pub privacy_mode_configured: bool,
}

fn get_option_str(doc: &DocumentMut, key: &str) -> Option<String> {
    doc.get("options")
        .and_then(|item| item.as_table())
        .and_then(|tbl| tbl.get(key))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn get_root_str(doc: &DocumentMut, key: &str) -> Option<String> {
    doc.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn inspect_toml(content: &str) -> ParsedRustDeskToml {
    let Ok(doc) = content.parse::<DocumentMut>() else {
        return ParsedRustDeskToml::default();
    };

    let direct_server = get_option_str(&doc, "direct-server");
    let direct_ip_enabled = matches!(
        direct_server.as_deref(),
        Some("Y") | Some("y") | Some("true") | Some("1")
    );

    let direct_access_port = get_option_str(&doc, "direct-access-port")
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|&p| p > 0);

    let rendezvous_server = get_root_str(&doc, "rendezvous_server");
    let custom_rendezvous_server = get_option_str(&doc, "custom-rendezvous-server");
    let relay_server = get_option_str(&doc, "relay-server");
    let api_server = get_option_str(&doc, "api-server");
    let key = get_option_str(&doc, "key");

    let has_self_hosted = custom_rendezvous_server.is_some()
        || relay_server.is_some()
        || api_server.is_some()
        || key.is_some();

    let allow_remote_cfg_str = get_option_str(&doc, "allow-remote-config-modification");
    let allow_remote_config_modification = matches!(
        allow_remote_cfg_str.as_deref(),
        Some("Y") | Some("y") | Some("true") | Some("1")
    );
    let verification_method = get_option_str(&doc, "verification-method");
    let enable_privacy_str = get_option_str(&doc, "enable-privacy-mode");
    let privacy_mode_configured = enable_privacy_str.is_some();
    let enable_privacy_mode = matches!(
        enable_privacy_str.as_deref(),
        Some("Y") | Some("y") | Some("true") | Some("1")
    );
    let privacy_mode_impl = get_option_str(&doc, "privacy-mode-impl-key");

    ParsedRustDeskToml {
        direct_ip_enabled,
        direct_access_port,
        server_config: RustDeskServerConfig {
            rendezvous_server,
            custom_rendezvous_server,
            relay_server,
            api_server,
            key,
            has_self_hosted,
        },
        allow_remote_config_modification,
        verification_method,
        enable_privacy_mode,
        privacy_mode_impl,
        privacy_mode_configured,
    }
}

/// Validates RustDesk permanent password complexity rules without echoing the secret.
/// Requires 8–128 characters with uppercase, lowercase, digit, and no whitespace (symbols optional).
pub fn validate_permanent_password(pwd: &str) -> Result<(), String> {
    if pwd.chars().any(|c| c.is_whitespace()) {
        return Err("Permanent password must not contain spaces or whitespace.".to_string());
    }
    let len = pwd.chars().count();
    let mut missing = Vec::new();
    if len < 8 {
        missing.push("at least 8 characters");
    } else if len > 128 {
        missing.push("at most 128 characters");
    }
    if !pwd.chars().any(|c| c.is_ascii_uppercase()) {
        missing.push("an uppercase letter (A-Z)");
    }
    if !pwd.chars().any(|c| c.is_ascii_lowercase()) {
        missing.push("a lowercase letter (a-z)");
    }
    if !pwd.chars().any(|c| c.is_ascii_digit()) {
        missing.push("a digit (0-9)");
    }
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Permanent password does not meet RustDesk requirements: missing {}.",
            missing.join(", ")
        ))
    }
}

/// Checks whether RustDesk's identity file (`RustDesk.toml`) has a non-empty encrypted password.
/// Never returns or logs the secret value itself.
pub fn has_permanent_password(rustdesk_toml: &str) -> bool {
    let Ok(doc) = rustdesk_toml.parse::<DocumentMut>() else {
        return false;
    };
    get_root_str(&doc, "password").is_some()
}

fn set_or_remove_option(tbl: &mut Table, key: &str, val: &str) {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        tbl.remove(key);
    } else {
        tbl.insert(key, value(trimmed));
    }
}

pub fn patch_toml(existing: &str, opts: &RustDeskDeployOptions) -> Result<String, String> {
    if opts.direct_port == 0 {
        return Err("Direct access port must be between 1 and 65535.".to_string());
    }

    let mut doc = if existing.trim().is_empty() {
        DocumentMut::new()
    } else {
        existing
            .parse::<DocumentMut>()
            .map_err(|e| format!("Failed to parse RustDesk2.toml: {}", e))?
    };

    if !doc.contains_key("options") || !doc["options"].is_table() {
        doc.insert("options", Item::Table(Table::new()));
    }

    {
        let options = doc["options"]
            .as_table_mut()
            .ok_or_else(|| "Invalid [options] table in RustDesk2.toml".to_string())?;

        options.insert(
            "direct-server",
            value(if opts.enable_direct_ip { "Y" } else { "N" }),
        );
        options.insert("direct-access-port", value(opts.direct_port.to_string()));

        if let Some(allow) = opts.allow_remote_config_modification {
            options.insert(
                "allow-remote-config-modification",
                value(if allow { "Y" } else { "N" }),
            );
        }

        if let Some(ref vm) = opts.verification_method {
            let trimmed = vm.trim();
            if !trimmed.is_empty() {
                options.insert("verification-method", value(trimmed));
            }
        }

        if let Some(enable_pm) = opts.enable_privacy_mode {
            options.insert("enable-privacy-mode", value(if enable_pm { "Y" } else { "N" }));
            if enable_pm {
                if let Some(ref impl_key) = opts.privacy_mode_impl {
                    let trimmed = impl_key.trim();
                    if !trimmed.is_empty() {
                        options.insert("privacy-mode-impl-key", value(trimmed));
                    }
                }
            }
        }

        match &opts.server_config_action {
            ServerConfigAction::Preserve => {}
            ServerConfigAction::Update(input) => {
                set_or_remove_option(
                    options,
                    "custom-rendezvous-server",
                    &input.custom_rendezvous_server,
                );
                set_or_remove_option(options, "relay-server", &input.relay_server);
                set_or_remove_option(options, "api-server", &input.api_server);
                set_or_remove_option(options, "key", &input.key);
            }
            ServerConfigAction::ClearToDefault => {
                options.remove("custom-rendezvous-server");
                options.remove("relay-server");
                options.remove("api-server");
                options.remove("key");
            }
        }
    }

    if matches!(opts.server_config_action, ServerConfigAction::ClearToDefault) {
        doc.remove("rendezvous_server");
    }

    Ok(doc.to_string())
}

/// Patches the local viewer's default privacy mode preference (`[options] privacy-mode = 'Y'/'N'`)
/// inside user-level `RustDesk2.toml`, preserving all comments and unrelated keys.
pub fn patch_viewer_privacy_default(existing: &str, enabled: bool) -> Result<String, String> {
    let mut doc = if existing.trim().is_empty() {
        DocumentMut::new()
    } else {
        existing
            .parse::<DocumentMut>()
            .map_err(|e| format!("Failed to parse RustDesk2.toml: {}", e))?
    };
    if !doc.contains_key("options") || !doc["options"].is_table() {
        doc.insert("options", Item::Table(Table::new()));
    }
    let options = doc["options"]
        .as_table_mut()
        .ok_or_else(|| "Invalid [options] table in RustDesk2.toml".to_string())?;
    options.insert("privacy-mode", value(if enabled { "Y" } else { "N" }));
    Ok(doc.to_string())
}

/// Patches a per-peer RustDesk config file's root `privacy_mode = true/false` key
/// while preserving all `[options]`, `[ui_flutter]`, `[info]`, and `[transfer]` tables.
pub fn patch_peer_privacy_mode(existing: &str, enabled: bool) -> Result<String, String> {
    let mut doc = if existing.trim().is_empty() {
        DocumentMut::new()
    } else {
        existing
            .parse::<DocumentMut>()
            .map_err(|e| format!("Failed to parse peer TOML: {}", e))?
    };
    doc["privacy_mode"] = value(enabled);
    Ok(doc.to_string())
}

/// Maps a RustDesk connect target (numeric ID or direct `host:port`) to its filename in `peers/`.
pub fn peer_config_filename(target: &str) -> String {
    let trimmed = target.trim();
    if !trimmed.is_empty()
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        format!("{}.toml", trimmed)
    } else {
        format!("base64_{}.toml", BASE64.encode(trimmed.as_bytes()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SelfHostedServerInput;

    const SAMPLE_TOML: &str = r#"# User RustDesk Config
rendezvous_server = 'id.example.com:21116'
nat_type = 1
serial = 42

[options]
av1-test = 'Y'
custom-rendezvous-server = 'id.example.com'
relay-server = 'relay.example.com'
key = 'my-public-key=='
direct-server = 'N'
direct-access-port = '21118'
"#;

    #[test]
    fn preserve_keeps_self_hosted_and_comments_intact() {
        let opts = RustDeskDeployOptions {
            enable_direct_ip: true,
            direct_port: 22118,
            apply_tailscale_firewall: true,
            disable_broad_firewall_rules: true,
            server_config_action: ServerConfigAction::Preserve,
            allow_remote_config_modification: None,
            verification_method: None,
            permanent_password: None,
            enable_privacy_mode: None,
            privacy_mode_impl: None,
        };
        let updated = patch_toml(SAMPLE_TOML, &opts).unwrap();
        assert!(updated.contains("# User RustDesk Config"));
        assert!(updated.contains("nat_type = 1"));
        assert!(updated.contains("av1-test = 'Y'"));

        let parsed = inspect_toml(&updated);
        assert!(parsed.direct_ip_enabled);
        assert_eq!(parsed.direct_access_port, Some(22118));
        assert!(parsed.server_config.has_self_hosted);
        assert_eq!(
            parsed.server_config.custom_rendezvous_server.as_deref(),
            Some("id.example.com")
        );
        assert_eq!(
            parsed.server_config.relay_server.as_deref(),
            Some("relay.example.com")
        );
        assert_eq!(
            parsed.server_config.key.as_deref(),
            Some("my-public-key==")
        );
    }

    #[test]
    fn update_and_clear_server_config_work() {
        let opts_update = RustDeskDeployOptions {
            enable_direct_ip: true,
            direct_port: 21118,
            apply_tailscale_firewall: false,
            disable_broad_firewall_rules: false,
            server_config_action: ServerConfigAction::Update(SelfHostedServerInput {
                custom_rendezvous_server: "new-id.myhost.net".to_string(),
                relay_server: "new-relay.myhost.net".to_string(),
                api_server: "".to_string(),
                key: "new-key=".to_string(),
            }),
            allow_remote_config_modification: None,
            verification_method: None,
            permanent_password: None,
            enable_privacy_mode: None,
            privacy_mode_impl: None,
        };
        let updated = patch_toml("", &opts_update).unwrap();
        let parsed = inspect_toml(&updated);
        assert_eq!(
            parsed.server_config.custom_rendezvous_server.as_deref(),
            Some("new-id.myhost.net")
        );
        assert_eq!(parsed.server_config.api_server, None);

        let opts_clear = RustDeskDeployOptions {
            enable_direct_ip: true,
            direct_port: 21118,
            apply_tailscale_firewall: false,
            disable_broad_firewall_rules: false,
            server_config_action: ServerConfigAction::ClearToDefault,
            allow_remote_config_modification: None,
            verification_method: None,
            permanent_password: None,
            enable_privacy_mode: None,
            privacy_mode_impl: None,
        };
        let cleared = patch_toml(&updated, &opts_clear).unwrap();
        let parsed_cleared = inspect_toml(&cleared);
        assert!(!parsed_cleared.server_config.has_self_hosted);
        assert!(parsed_cleared.direct_ip_enabled);
        assert_eq!(parsed_cleared.direct_access_port, Some(21118));
    }

    #[test]
    fn patches_security_options_and_detects_password() {
        let opts = RustDeskDeployOptions {
            enable_direct_ip: true,
            direct_port: 21118,
            apply_tailscale_firewall: false,
            disable_broad_firewall_rules: false,
            server_config_action: ServerConfigAction::Preserve,
            allow_remote_config_modification: Some(true),
            verification_method: Some("use-both-passwords".to_string()),
            permanent_password: None,
            enable_privacy_mode: None,
            privacy_mode_impl: None,
        };
        let updated = patch_toml(SAMPLE_TOML, &opts).unwrap();
        let parsed = inspect_toml(&updated);
        assert!(parsed.allow_remote_config_modification);
        assert_eq!(
            parsed.verification_method.as_deref(),
            Some("use-both-passwords")
        );

        let opts_off = RustDeskDeployOptions {
            allow_remote_config_modification: Some(false),
            ..opts
        };
        let updated_off = patch_toml(&updated, &opts_off).unwrap();
        assert!(!inspect_toml(&updated_off).allow_remote_config_modification);

        assert!(!has_permanent_password("password = ''\n"));
        assert!(!has_permanent_password("enc_id = 'abc'\n"));
        assert!(has_permanent_password("password = 'encrypted-blob'\n"));
    }

    #[test]
    fn patches_privacy_mode_off_overlay_and_virtual_display() {
        assert!(!inspect_toml(SAMPLE_TOML).privacy_mode_configured);
        let base = RustDeskDeployOptions {
            enable_direct_ip: true,
            direct_port: 21118,
            apply_tailscale_firewall: false,
            disable_broad_firewall_rules: false,
            server_config_action: ServerConfigAction::Preserve,
            allow_remote_config_modification: None,
            verification_method: None,
            permanent_password: None,
            enable_privacy_mode: Some(true),
            privacy_mode_impl: Some("privacy_mode_impl_exclude_from_capture".to_string()),
        };
        let overlay = patch_toml(SAMPLE_TOML, &base).unwrap();
        let parsed_overlay = inspect_toml(&overlay);
        assert!(parsed_overlay.privacy_mode_configured);
        assert!(parsed_overlay.enable_privacy_mode);
        assert_eq!(
            parsed_overlay.privacy_mode_impl.as_deref(),
            Some("privacy_mode_impl_exclude_from_capture")
        );

        let vdd = RustDeskDeployOptions {
            enable_privacy_mode: Some(true),
            privacy_mode_impl: Some("privacy_mode_impl_virtual_display".to_string()),
            ..base.clone()
        };
        let black = patch_toml(&overlay, &vdd).unwrap();
        let parsed_black = inspect_toml(&black);
        assert!(parsed_black.enable_privacy_mode);
        assert_eq!(
            parsed_black.privacy_mode_impl.as_deref(),
            Some("privacy_mode_impl_virtual_display")
        );

        let off = RustDeskDeployOptions {
            enable_privacy_mode: Some(false),
            privacy_mode_impl: None,
            ..base
        };
        let disabled = patch_toml(&black, &off).unwrap();
        let parsed_off = inspect_toml(&disabled);
        assert!(parsed_off.privacy_mode_configured);
        assert!(!parsed_off.enable_privacy_mode);
    }

    #[test]
    fn validates_permanent_password_complexity() {
        assert!(validate_permanent_password("Strong1Pass").is_ok());
        assert!(validate_permanent_password("Str0ng!Pass").is_ok());
        assert!(validate_permanent_password("Ab1wxyz2").is_ok());

        // Too short
        assert!(validate_permanent_password("Ab1xy").is_err());
        // Too long (>128)
        let too_long = format!("Aa1{}", "x".repeat(126));
        assert!(validate_permanent_password(&too_long).is_err());
        // Missing uppercase
        assert!(validate_permanent_password("strong1pass").is_err());
        // Missing lowercase
        assert!(validate_permanent_password("STRONG1PASS").is_err());
        // Missing digit
        assert!(validate_permanent_password("StrongPass").is_err());
        // Contains whitespace
        assert!(validate_permanent_password("Str0ng Pass").is_err());
        assert!(validate_permanent_password(" Str0ngPass").is_err());
    }

    #[test]
    fn patches_viewer_default_and_peer_privacy_mode() {
        let viewer_on = patch_viewer_privacy_default(SAMPLE_TOML, true).unwrap();
        assert!(viewer_on.contains("# User RustDesk Config"));
        assert!(viewer_on.contains("av1-test = 'Y'"));
        let doc_on = viewer_on.parse::<DocumentMut>().unwrap();
        assert_eq!(doc_on["options"]["privacy-mode"].as_str(), Some("Y"));

        let viewer_off = patch_viewer_privacy_default(&viewer_on, false).unwrap();
        let doc_off = viewer_off.parse::<DocumentMut>().unwrap();
        assert_eq!(doc_off["options"]["privacy-mode"].as_str(), Some("N"));

        let peer_sample = r#"privacy_mode = false
keyboard_mode = 'map'

[options]
foo = 'bar'

[ui_flutter]
view_only = false
"#;
        let peer_on = patch_peer_privacy_mode(peer_sample, true).unwrap();
        assert!(peer_on.contains("privacy_mode = true"));
        assert!(peer_on.contains("keyboard_mode = 'map'"));
        assert!(peer_on.contains("[options]"));
        assert!(peer_on.contains("[ui_flutter]"));
        assert!(peer_on.contains("foo = 'bar'"));

        let peer_off = patch_peer_privacy_mode(&peer_on, false).unwrap();
        assert!(peer_off.contains("privacy_mode = false"));

        assert_eq!(peer_config_filename("123456789"), "123456789.toml");
        assert_eq!(
            peer_config_filename("100.64.0.10:21118"),
            format!("base64_{}.toml", BASE64.encode(b"100.64.0.10:21118"))
        );
    }
}
