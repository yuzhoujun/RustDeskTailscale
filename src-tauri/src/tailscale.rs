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

    let version = root
        .get("Version")
        .and_then(|v| v.as_str())
        .map(clean_cli_version)
        .filter(|s| !s.is_empty());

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

    let self_ipv6 = self_obj
        .and_then(|s| s.get("TailscaleIPs"))
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .find(|s| s.contains(':'))
                .map(|s| s.to_string())
        });

    let health: Vec<String> = root
        .get("Health")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    let exit_node_active = root
        .get("ExitNodeStatus")
        .map(|v| !v.is_null())
        .unwrap_or(false);

    let self_key_expiry = self_obj
        .and_then(|s| s.get("KeyExpiry"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with("0001-01-01"))
        .map(|s| s.to_string());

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
        version,
        running,
        logged_in,
        backend_state,
        self_hostname,
        local_ip,
        self_ipv6,
        auth_url,
        health,
        exit_node_active,
        self_key_expiry,
        unattended: None,
        service_start_mode: None,
        boot_watchdog_installed: None,
        peers,
        error: None,
    })
}

fn clean_cli_version(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches('v');
    trimmed
        .split(|c: char| c == '-' || c == '+' || c.is_whitespace())
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

pub fn detect_tailscale_version(bin: &str) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.arg("version");
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let first = stdout.lines().next().unwrap_or("");
    let ver = clean_cli_version(first);
    if ver.is_empty() || !ver.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
        None
    } else {
        Some(ver)
    }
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
                    if st.version.is_none() {
                        st.version = detect_tailscale_version(bin);
                    }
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

pub(crate) fn parse_debug_prefs_force_daemon(raw: &str) -> Option<bool> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end < start {
        return None;
    }
    let val: Value = serde_json::from_str(&raw[start..=end]).ok()?;
    val.get("ForceDaemon").and_then(|v| v.as_bool())
}

#[cfg(target_os = "windows")]
pub fn detect_tailscale_unattended(bin: &str) -> Option<bool> {
    let mut cmd = Command::new(bin);
    cmd.args(["debug", "prefs"]);
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    parse_debug_prefs_force_daemon(&combined)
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
    let mut res = if !first.running
        && first.backend_state != "NeedsLogin"
        && first.backend_state != "Starting"
    {
        std::thread::sleep(std::time::Duration::from_millis(250));
        query_status_once(&bin, cfg)
    } else {
        first
    };
    if res.version.is_none() {
        res.version = detect_tailscale_version(&bin);
    }
    #[cfg(target_os = "windows")]
    if res.installed {
        res.unattended = detect_tailscale_unattended(&bin);
        let (start_mode, watchdog) = platform::get_tailscale_boot_status();
        res.service_start_mode = start_mode;
        res.boot_watchdog_installed = watchdog;
    }
    res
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

pub(crate) fn derp_region_code(id: u32) -> &'static str {
    match id {
        1 => "nyc",
        2 => "sfo",
        3 => "sin",
        4 => "fra",
        5 => "syd",
        6 => "blr",
        7 => "tok",
        8 => "lhr",
        9 => "dfw",
        10 => "sea",
        11 => "sao",
        12 => "ord",
        13 => "den",
        14 => "ams",
        15 => "jnb",
        16 => "mia",
        17 => "lax",
        18 => "par",
        19 => "mad",
        20 => "hkg",
        21 => "tor",
        22 => "waw",
        23 => "hnl",
        25 => "dbi",
        26 => "nue",
        27 => "hls",
        28 => "sin2",
        _ => "derp",
    }
}

pub fn is_tailscale_ip(ip: &str) -> bool {
    let trimmed = ip.trim();
    if trimmed.to_ascii_lowercase().starts_with("fd7a:115c:a1e0:") {
        return true;
    }
    let mut parts = trimmed.split('.');
    let (Some(a), Some(b), Some(_), Some(_), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return false;
    };
    matches!((a.parse::<u8>(), b.parse::<u8>()), (Ok(100), Ok(64..=127)))
}

pub fn warm_peer_tunnel_async(ip: String) {
    if !is_tailscale_ip(&ip) {
        return;
    }
    std::thread::spawn(move || {
        let Some(bin) = platform::find_tailscale_binary() else {
            return;
        };
        let mut cmd = Command::new(bin);
        cmd.args(["ping", "--c", "1", "--timeout", "1s", &ip]);
        configure_hidden_command(&mut cmd);
        let _ = cmd.output();
    });
}

pub fn parse_netcheck_json(
    raw: &str,
    proxy_running: bool,
) -> Result<crate::models::NetcheckReport, String> {
    let start = raw
        .find('{')
        .ok_or_else(|| "No JSON object in tailscale netcheck output.".to_string())?;
    let end = raw
        .rfind('}')
        .ok_or_else(|| "Incomplete JSON object in tailscale netcheck output.".to_string())?;
    let val: Value = serde_json::from_str(&raw[start..=end])
        .map_err(|e| format!("Failed to parse netcheck JSON: {}", e))?;

    let udp = val.get("UDP").and_then(|v| v.as_bool()).unwrap_or(false);
    let ipv4 = val.get("IPv4").and_then(|v| v.as_bool()).unwrap_or(false);
    let ipv6 = val.get("IPv6").and_then(|v| v.as_bool()).unwrap_or(false);
    let mapping_varies_by_dest_ip = val
        .get("MappingVariesByDestIP")
        .and_then(|v| v.as_bool());
    let upnp = val.get("UPnP").and_then(|v| v.as_bool()).unwrap_or(false);
    let pmp = val.get("PMP").and_then(|v| v.as_bool()).unwrap_or(false);
    let pcp = val.get("PCP").and_then(|v| v.as_bool()).unwrap_or(false);
    let captive_portal = val
        .get("CaptivePortal")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let preferred_derp_id = val
        .get("PreferredDERP")
        .and_then(|v| v.as_u64())
        .filter(|&n| n > 0)
        .map(|n| n as u32);
    let preferred_derp_code = preferred_derp_id.map(|id| derp_region_code(id).to_string());
    let preferred_derp_ms = preferred_derp_id.and_then(|id| {
        let key = id.to_string();
        val.get("RegionLatency")
            .and_then(|m| m.get(&key))
            .and_then(|ns| ns.as_f64())
            .map(|ns| (ns / 100_000.0).round() / 10.0)
    });

    let global_v4 = val
        .get("GlobalV4")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let global_v6 = val
        .get("GlobalV6")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let hair_pinning = val.get("HairPinning").and_then(|v| v.as_bool());

    let mut top_derp_latencies: Vec<crate::models::DerpLatencyEntry> = val
        .get("RegionLatency")
        .and_then(|m| m.as_object())
        .map(|map| {
            let mut entries: Vec<crate::models::DerpLatencyEntry> = map
                .iter()
                .filter_map(|(k, v)| {
                    let id = k.parse::<u32>().ok()?;
                    let ns = v.as_f64()?;
                    let ms = (ns / 100_000.0).round() / 10.0;
                    if ms > 0.0 {
                        Some(crate::models::DerpLatencyEntry {
                            id,
                            code: derp_region_code(id).to_string(),
                            latency_ms: ms,
                        })
                    } else {
                        None
                    }
                })
                .collect();
            entries.sort_by(|a, b| {
                a.latency_ms
                    .partial_cmp(&b.latency_ms)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            entries.truncate(6);
            entries
        })
        .unwrap_or_default();
    if top_derp_latencies.is_empty() {
        top_derp_latencies = Vec::new();
    }

    let mut tip_codes = Vec::new();
    if !udp {
        tip_codes.push("udp_blocked".to_string());
    }
    if captive_portal {
        tip_codes.push("captive_portal".to_string());
    }
    if mapping_varies_by_dest_ip == Some(true) {
        tip_codes.push("symmetric_nat".to_string());
    }
    if !ipv6 {
        tip_codes.push("enable_ipv6".to_string());
    }
    let cone_with_v6 = ipv6 && mapping_varies_by_dest_ip == Some(false);
    if !upnp && !pmp && !pcp {
        if proxy_running {
            tip_codes.push("upnp_masked_by_proxy".to_string());
        } else if !cone_with_v6 {
            tip_codes.push("enable_upnp".to_string());
        }
    }
    if tip_codes.is_empty()
        || (udp && cone_with_v6 && tip_codes.len() == 1 && tip_codes[0] == "upnp_masked_by_proxy")
    {
        tip_codes.insert(0, "p2p_optimal".to_string());
    }

    Ok(crate::models::NetcheckReport {
        available: true,
        udp,
        ipv4,
        ipv6,
        mapping_varies_by_dest_ip,
        upnp,
        pmp,
        pcp,
        preferred_derp_id,
        preferred_derp_code,
        preferred_derp_ms,
        global_v4,
        global_v6,
        hair_pinning,
        top_derp_latencies,
        captive_portal,
        tip_codes,
        error: None,
    })
}

pub fn run_netcheck(proxy_running: bool) -> crate::models::NetcheckReport {
    let empty = |err: String| crate::models::NetcheckReport {
        available: false,
        udp: false,
        ipv4: false,
        ipv6: false,
        mapping_varies_by_dest_ip: None,
        upnp: false,
        pmp: false,
        pcp: false,
        preferred_derp_id: None,
        preferred_derp_code: None,
        preferred_derp_ms: None,
        global_v4: None,
        global_v6: None,
        hair_pinning: None,
        top_derp_latencies: Vec::new(),
        captive_portal: false,
        tip_codes: Vec::new(),
        error: Some(err),
    };
    let Some(bin) = platform::find_tailscale_binary() else {
        return empty("Tailscale CLI is not installed.".to_string());
    };
    let mut cmd = Command::new(&bin);
    cmd.args(["netcheck", "--format=json"]);
    configure_hidden_command(&mut cmd);
    match cmd.output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            if stdout.contains('{') {
                parse_netcheck_json(&stdout, proxy_running).unwrap_or_else(empty)
            } else {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                empty(if stderr.is_empty() {
                    "Tailscale netcheck returned no JSON output.".to_string()
                } else {
                    stderr
                })
            }
        }
        Err(e) => empty(format!("Failed to run tailscale netcheck: {}", e)),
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
            "Health": ["Tailscale could not connect to the relay server"],
            "ExitNodeStatus": { "ID": "node-exit" },
            "Self": {
                "HostName": "my-desktop",
                "KeyExpiry": "2027-06-01T00:00:00Z",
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
        assert_eq!(st.self_ipv6.as_deref(), Some("fd7a:115c:a1e0::1"));
        assert_eq!(st.health.len(), 1);
        assert!(st.exit_node_active);
        assert_eq!(st.self_key_expiry.as_deref(), Some("2027-06-01T00:00:00Z"));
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

    #[test]
    fn parses_tailscale_netcheck_json() {
        let raw = r#"
Warning: sample stderr notice
{
  "UDP": true,
  "IPv6": true,
  "IPv4": true,
  "MappingVariesByDestIP": false,
  "UPnP": false,
  "PMP": false,
  "PCP": false,
  "PreferredDERP": 20,
  "GlobalV4": "198.51.100.10:41641",
  "GlobalV6": "[2001:db8::10]:41641",
  "HairPinning": true,
  "RegionLatency": { "20": 118947700 },
  "CaptivePortal": false
}
"#;
        let rep = parse_netcheck_json(raw, true).unwrap();
        assert!(rep.available);
        assert!(rep.udp);
        assert!(rep.ipv4);
        assert!(rep.ipv6);
        assert_eq!(rep.mapping_varies_by_dest_ip, Some(false));
        assert_eq!(rep.preferred_derp_id, Some(20));
        assert_eq!(rep.preferred_derp_code.as_deref(), Some("hkg"));
        assert_eq!(rep.preferred_derp_ms, Some(118.9));
        assert_eq!(rep.global_v4.as_deref(), Some("198.51.100.10:41641"));
        assert_eq!(rep.global_v6.as_deref(), Some("[2001:db8::10]:41641"));
        assert_eq!(rep.hair_pinning, Some(true));
        assert_eq!(rep.top_derp_latencies.len(), 1);
        assert_eq!(rep.top_derp_latencies[0].code, "hkg");
        assert!((rep.top_derp_latencies[0].latency_ms - 118.9).abs() < 0.01);
        assert!(rep.tip_codes.contains(&"p2p_optimal".to_string()));
        assert!(rep.tip_codes.contains(&"upnp_masked_by_proxy".to_string()));

        let raw_v4_only = r#"{
          "UDP": true,
          "IPv6": false,
          "IPv4": true,
          "MappingVariesByDestIP": false,
          "UPnP": false,
          "PMP": false,
          "PCP": false,
          "CaptivePortal": false
        }"#;
        let rep2 = parse_netcheck_json(raw_v4_only, false).unwrap();
        assert!(rep2.tip_codes.contains(&"enable_ipv6".to_string()));
        assert!(rep2.tip_codes.contains(&"enable_upnp".to_string()));
    }

    #[test]
    fn parses_debug_prefs_force_daemon() {
        let on = r#"{ "ControlURL": "https://controlplane.tailscale.com", "ForceDaemon": true }"#;
        assert_eq!(parse_debug_prefs_force_daemon(on), Some(true));
        let off = r#"{ "ForceDaemon": false }"#;
        assert_eq!(parse_debug_prefs_force_daemon(off), Some(false));
        let missing = r#"{ "CorpDNS": true }"#;
        assert_eq!(parse_debug_prefs_force_daemon(missing), None);
        assert_eq!(parse_debug_prefs_force_daemon("not json"), None);
    }
}
