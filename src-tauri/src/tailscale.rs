use crate::models::{AppConfig, PeerInfo, TailscaleStatus};
use crate::platform;
use serde_json::Value;
use std::process::Command;

pub fn configure_hidden_command(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn is_ipv4(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    parts.iter().all(|p| p.parse::<u8>().is_ok())
}

pub fn parse_status_json(json_str: &str, cfg: &AppConfig) -> Result<TailscaleStatus, String> {
    let root: Value =
        serde_json::from_str(json_str).map_err(|e| format!("Invalid tailscale JSON: {}", e))?;

    let backend_state = root
        .get("BackendState")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();

    let logged_in = backend_state != "NeedsLogin"
        && backend_state != "NoState"
        && backend_state != "NeedsMachineAuth";
    let running = backend_state == "Running";

    let self_obj = root.get("Self").and_then(|v| v.as_object());
    let self_hostname = self_obj
        .and_then(|s| s.get("HostName"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let local_ip = self_obj
        .and_then(|s| s.get("TailscaleIPs"))
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .find(|s| is_ipv4(s))
                .map(|s| s.to_string())
        });

    let mut peers = Vec::new();
    if let Some(peer_map) = root.get("Peer").and_then(|v| v.as_object()) {
        for (_k, v) in peer_map {
            let Some(obj) = v.as_object() else {
                continue;
            };
            let hostname = obj
                .get("HostName")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let os = obj
                .get("OS")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let dns_name = obj
                .get("DNSName")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim_end_matches('.')
                .to_string();
            let online = obj
                .get("Online")
                .and_then(|x| x.as_bool())
                .unwrap_or(false);

            let ips: Vec<&str> = obj
                .get("TailscaleIPs")
                .and_then(|x| x.as_array())
                .map(|arr| arr.iter().filter_map(|i| i.as_str()).collect())
                .unwrap_or_default();

            let Some(ipv4) = ips.iter().find(|s| is_ipv4(s)).map(|s| (*s).to_string()) else {
                continue;
            };
            let ipv6 = ips
                .iter()
                .find(|s| s.contains(':'))
                .map(|s| (*s).to_string());

            let effective_port = cfg
                .peer_ports
                .get(&hostname)
                .copied()
                .unwrap_or(cfg.default_port);

            peers.push(PeerInfo {
                hostname,
                os,
                online,
                tailscale_ip: ipv4,
                ipv6,
                dns_name,
                effective_port,
            });
        }
    }

    peers.sort_by(|a, b| {
        b.online
            .cmp(&a.online)
            .then_with(|| a.hostname.to_lowercase().cmp(&b.hostname.to_lowercase()))
    });

    Ok(TailscaleStatus {
        installed: true,
        binary_path: None,
        running,
        logged_in,
        backend_state,
        self_hostname,
        local_ip,
        peers,
        error: None,
    })
}

pub fn get_status(cfg: &AppConfig) -> TailscaleStatus {
    let Some(bin) = platform::find_tailscale_binary() else {
        return TailscaleStatus {
            installed: false,
            backend_state: "NotInstalled".to_string(),
            ..Default::default()
        };
    };

    let mut cmd = Command::new(&bin);
    cmd.args(["status", "--json"]);
    configure_hidden_command(&mut cmd);

    match cmd.output() {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            match parse_status_json(&stdout, cfg) {
                Ok(mut st) => {
                    st.binary_path = Some(bin);
                    st
                }
                Err(e) => TailscaleStatus {
                    installed: true,
                    binary_path: Some(bin),
                    backend_state: "ParseError".to_string(),
                    error: Some(e),
                    ..Default::default()
                },
            }
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            // Even when tailscaled is stopped or logged out, status --json sometimes outputs JSON on stdout
            if let Ok(mut st) = parse_status_json(&stdout, cfg) {
                st.binary_path = Some(bin);
                if st.error.is_none() && !stderr.is_empty() {
                    st.error = Some(stderr);
                }
                return st;
            }
            let combined = if stderr.is_empty() { stdout } else { stderr };
            TailscaleStatus {
                installed: true,
                binary_path: Some(bin),
                running: false,
                logged_in: false,
                backend_state: if combined.contains("NeedsLogin") {
                    "NeedsLogin".to_string()
                } else {
                    "Stopped".to_string()
                },
                error: if combined.is_empty() {
                    None
                } else {
                    Some(combined)
                },
                ..Default::default()
            }
        }
        Err(e) => TailscaleStatus {
            installed: true,
            binary_path: Some(bin),
            backend_state: "Error".to_string(),
            error: Some(format!("Failed to execute tailscale CLI: {}", e)),
            ..Default::default()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tailscale_status_json_and_sorts_online_first() {
        let raw = r#"{
            "BackendState": "Running",
            "Self": {
                "HostName": "my-desktop",
                "TailscaleIPs": ["100.64.0.10", "fd7a:115c:a1e0::1"]
            },
            "Peer": {
                "node1": {
                    "HostName": "z-laptop",
                    "OS": "windows",
                    "Online": false,
                    "TailscaleIPs": ["100.64.0.20"],
                    "DNSName": "z-laptop.tailnet.ts.net."
                },
                "node2": {
                    "HostName": "a-ubuntu",
                    "OS": "linux",
                    "Online": true,
                    "TailscaleIPs": ["100.64.0.30", "fd7a:115c:a1e0::2"],
                    "DNSName": "a-ubuntu.tailnet.ts.net."
                }
            }
        }"#;
        let mut cfg = AppConfig::default();
        cfg.peer_ports.insert("a-ubuntu".to_string(), 22118);

        let st = parse_status_json(raw, &cfg).unwrap();
        assert!(st.running);
        assert!(st.logged_in);
        assert_eq!(st.local_ip.as_deref(), Some("100.64.0.10"));
        assert_eq!(st.peers.len(), 2);
        assert_eq!(st.peers[0].hostname, "a-ubuntu");
        assert!(st.peers[0].online);
        assert_eq!(st.peers[0].effective_port, 22118);
        assert_eq!(st.peers[1].hostname, "z-laptop");
        assert!(!st.peers[1].online);
        assert_eq!(st.peers[1].effective_port, 21118);
    }
}
