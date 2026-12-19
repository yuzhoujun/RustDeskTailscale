use crate::models::{AppConfig, PeerInfo, PingResult, TailscaleStatus};
use crate::platform;
use serde_json::Value;
use std::process::Command;

#[allow(unused_variables)]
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

    let auth_url = root
        .get("AuthURL")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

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
            let cur_addr = obj
                .get("CurAddr")
                .and_then(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());
            let relay = obj
                .get("Relay")
                .and_then(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());

            let connection_type = if !online {
                "offline".to_string()
            } else if cur_addr.is_some() {
                "direct".to_string()
            } else if relay.is_some() {
                "relay".to_string()
            } else {
                "unknown".to_string()
            };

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
                connection_type,
                cur_addr,
                relay,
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
        auth_url,
        peers,
        error: None,
    })
}

fn query_status_once(bin: &str, cfg: &AppConfig) -> TailscaleStatus {
    let mut cmd = Command::new(bin);
    cmd.args(["status", "--json"]);
    configure_hidden_command(&mut cmd);

    match cmd.output() {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            match parse_status_json(&stdout, cfg) {
                Ok(mut st) => {
                    st.binary_path = Some(bin.to_string());
                    st
                }
                Err(e) => TailscaleStatus {
                    installed: true,
                    binary_path: Some(bin.to_string()),
                    backend_state: "ParseError".to_string(),
                    error: Some(e),
                    ..Default::default()
                },
            }
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if let Ok(mut st) = parse_status_json(&stdout, cfg) {
                st.binary_path = Some(bin.to_string());
                if st.error.is_none() && !stderr.is_empty() {
                    st.error = Some(stderr);
                }
                return st;
            }
            let combined = if stderr.is_empty() { stdout } else { stderr };
            TailscaleStatus {
                installed: true,
                binary_path: Some(bin.to_string()),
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
            binary_path: Some(bin.to_string()),
            backend_state: "Error".to_string(),
            error: Some(format!("Failed to execute tailscale CLI: {}", e)),
            ..Default::default()
        },
    }
}

pub fn get_status(cfg: &AppConfig) -> TailscaleStatus {
    let Some(bin) = platform::find_tailscale_binary() else {
        return TailscaleStatus {
            installed: false,
            backend_state: "NotInstalled".to_string(),
            ..Default::default()
        };
    };

    let first = query_status_once(&bin, cfg);
    if !first.running
        && first.backend_state != "NeedsLogin"
        && first.backend_state != "Starting"
    {
        std::thread::sleep(std::time::Duration::from_millis(250));
        return query_status_once(&bin, cfg);
    }
    first
}

pub fn parse_ping_output(ip: &str, raw: &str) -> PingResult {
    let mut reachable = false;
    let mut direct_endpoint: Option<String> = None;
    let mut best_direct_ms: Option<f64> = None;
    let mut relay_endpoint: Option<String> = None;
    let mut best_relay_ms: Option<f64> = None;

    for line in raw.lines() {
        let trimmed = line.trim();
        if !trimmed.contains("pong from") {
            continue;
        }
        reachable = true;
        if let Some(via_idx) = trimmed.find("via ") {
            let after_via = &trimmed[via_idx + 4..];
            if let Some(in_idx) = after_via.find(" in ") {
                let ep = after_via[..in_idx].trim().trim_end_matches(',');
                let time_part = after_via[in_idx + 4..].trim();
                let ms_val = if let Some(num) = time_part.strip_suffix("ms") {
                    num.trim().parse::<f64>().ok()
                } else if let Some(num) = time_part.strip_suffix('s') {
                    num.trim().parse::<f64>().ok().map(|s| s * 1000.0)
                } else {
                    None
                };

                if ep.eq_ignore_ascii_case("TSMP") || ep.eq_ignore_ascii_case("ICMP") {
                    continue;
                }
                if ep.starts_with("DERP(") {
                    relay_endpoint = Some(ep.to_string());
                    if let Some(ms) = ms_val {
                        best_relay_ms = Some(best_relay_ms.map_or(ms, |p| p.min(ms)));
                    }
                } else {
                    direct_endpoint = Some(ep.to_string());
                    if let Some(ms) = ms_val {
                        best_direct_ms = Some(best_direct_ms.map_or(ms, |p| p.min(ms)));
                    }
                }
            }
        }
    }

    let (mode, endpoint, latency_ms) = if direct_endpoint.is_some() {
        ("direct".to_string(), direct_endpoint, best_direct_ms)
    } else if relay_endpoint.is_some() {
        ("relay".to_string(), relay_endpoint, best_relay_ms)
    } else {
        ("unreachable".to_string(), None, None)
    };

    PingResult {
        ip: ip.to_string(),
        reachable,
        mode,
        endpoint,
        latency_ms,
        raw_output: raw.trim().to_string(),
    }
}

pub fn ping_peer(ip: &str) -> PingResult {
    let Some(bin) = platform::find_tailscale_binary() else {
        return PingResult {
            ip: ip.to_string(),
            reachable: false,
            mode: "unreachable".to_string(),
            endpoint: None,
            latency_ms: None,
            raw_output: "Tailscale CLI is not installed.".to_string(),
        };
    };

    // Wake up idle WireGuard/DERP tunnel first via TSMP ping so Disco can immediately punch P2P
    let mut tsmp_cmd = Command::new(&bin);
    tsmp_cmd.args(["ping", "--tsmp", "--c", "1", "--timeout", "2s", ip]);
    configure_hidden_command(&mut tsmp_cmd);
    let tsmp_ok = tsmp_cmd
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).contains("pong from"))
        .unwrap_or(false);

    let mut cmd = Command::new(&bin);
    if tsmp_ok {
        cmd.args(["ping", "--c", "5", "--timeout", "3s", ip]);
    } else {
        cmd.args(["ping", "--c", "2", "--timeout", "2s", ip]);
    }
    configure_hidden_command(&mut cmd);

    match cmd.output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).to_string();
            let combined = if stderr.trim().is_empty() {
                stdout
            } else {
                format!("{}\n{}", stdout, stderr)
            };
            parse_ping_output(ip, &combined)
        }
        Err(e) => PingResult {
            ip: ip.to_string(),
            reachable: false,
            mode: "unreachable".to_string(),
            endpoint: None,
            latency_ms: None,
            raw_output: format!("Failed to run tailscale ping: {}", e),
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
            "AuthURL": "https://login.tailscale.com/a/abc123",
            "Self": {
                "HostName": "my-desktop",
                "TailscaleIPs": ["100.64.0.10", "fd7a:115c:a1e0::1"]
            },
            "Peer": {
                "node1": {
                    "HostName": "z-laptop",
                    "OS": "windows",
                    "Online": false,
                    "CurAddr": "",
                    "Relay": "hkg",
                    "TailscaleIPs": ["100.64.0.20"],
                    "DNSName": "z-laptop.tailnet.ts.net."
                },
                "node2": {
                    "HostName": "a-ubuntu",
                    "OS": "linux",
                    "Online": true,
                    "CurAddr": "203.0.113.5:41641",
                    "Relay": "hkg",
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
        assert_eq!(
            st.auth_url.as_deref(),
            Some("https://login.tailscale.com/a/abc123")
        );
        assert_eq!(st.peers.len(), 2);
        assert_eq!(st.peers[0].hostname, "a-ubuntu");
        assert!(st.peers[0].online);
        assert_eq!(st.peers[0].connection_type, "direct");
        assert_eq!(st.peers[0].effective_port, 22118);
        assert_eq!(st.peers[1].hostname, "z-laptop");
        assert!(!st.peers[1].online);
        assert_eq!(st.peers[1].connection_type, "offline");
        assert_eq!(st.peers[1].effective_port, 21118);
    }

    #[test]
    fn parses_ping_output_direct_and_relay() {
        let direct = "pong from a-ubuntu (100.64.0.30) via 203.0.113.5:41641 in 12.4ms\n";
        let res = parse_ping_output("100.64.0.30", direct);
        assert!(res.reachable);
        assert_eq!(res.mode, "direct");
        assert_eq!(res.endpoint.as_deref(), Some("203.0.113.5:41641"));
        assert!((res.latency_ms.unwrap() - 12.4).abs() < 0.01);

        let relay = "pong from z-laptop (100.64.0.20) via DERP(hkg) in 88ms\n";
        let res2 = parse_ping_output("100.64.0.20", relay);
        assert!(res2.reachable);
        assert_eq!(res2.mode, "relay");
        assert_eq!(res2.endpoint.as_deref(), Some("DERP(hkg)"));

        let upgraded = "pong from tuf (100.64.0.20) via DERP(hkg) in 241ms\npong from tuf (100.64.0.20) via [240c:db8::1]:41641 in 3ms\n";
        let res3 = parse_ping_output("100.64.0.20", upgraded);
        assert!(res3.reachable);
        assert_eq!(res3.mode, "direct");
        assert_eq!(res3.endpoint.as_deref(), Some("[240c:db8::1]:41641"));
        assert!((res3.latency_ms.unwrap() - 3.0).abs() < 0.01);

        let tsmp_only = "pong from tuf (100.64.0.20, 55476) via TSMP in 175ms\n";
        let res4 = parse_ping_output("100.64.0.20", tsmp_only);
        assert_ne!(res4.mode, "direct");
        assert_eq!(res4.endpoint, None);

        let icmp_mixed = "pong from tuf (100.64.0.20) via ICMP in 12ms\npong from tuf (100.64.0.20) via DERP(hkg) in 250ms\n";
        let res5 = parse_ping_output("100.64.0.20", icmp_mixed);
        assert!(res5.reachable);
        assert_eq!(res5.mode, "relay");
        assert_eq!(res5.endpoint.as_deref(), Some("DERP(hkg)"));
    }
}
