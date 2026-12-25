use crate::models::{ClashBypassSnippets, DetectedProxyClient, PeerProbeResult};
use crate::tailscale::configure_hidden_command;
use std::collections::BTreeMap;
use std::process::Command;
use std::time::Duration;

struct ClientAcc {
    id: &'static str,
    label: &'static str,
    running: bool,
    installed: bool,
    matched_names: Vec<String>,
}

fn push_unique(vec: &mut Vec<String>, val: String) {
    if !vec.iter().any(|x| x.eq_ignore_ascii_case(&val)) {
        vec.push(val);
    }
}

#[allow(dead_code)]
pub(crate) fn parse_reg_display_names(raw: &str) -> Vec<String> {
    let mut names = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("DisplayName") {
            continue;
        }
        let after_key = trimmed["DisplayName".len()..].trim_start();
        let val = if let Some(rest) = after_key.strip_prefix("REG_EXPAND_SZ") {
            rest.trim()
        } else if let Some(rest) = after_key.strip_prefix("REG_SZ") {
            rest.trim()
        } else {
            continue;
        };
        if !val.is_empty() {
            names.push(val.to_string());
        }
    }
    names
}

pub fn detect_proxy_clients() -> Vec<DetectedProxyClient> {
    let mut map: BTreeMap<&'static str, ClientAcc> = BTreeMap::new();
    let mut register = |id: &'static str, label: &'static str, name: String, is_running: bool| {
        let entry = map.entry(id).or_insert_with(|| ClientAcc {
            id,
            label,
            running: false,
            installed: false,
            matched_names: Vec::new(),
        });
        if is_running {
            entry.running = true;
        } else {
            entry.installed = true;
        }
        push_unique(&mut entry.matched_names, name);
    };

    #[cfg(target_os = "windows")]
    {
        let running_rules: &[(&str, &str, &str)] = &[
            ("clash-verge.exe", "clash_verge", "Clash Verge / Mihomo"),
            ("Clash Verge.exe", "clash_verge", "Clash Verge / Mihomo"),
            ("verge-mihomo.exe", "clash_verge", "Clash Verge / Mihomo"),
            ("mihomo-party.exe", "clash_verge", "Clash Verge / Mihomo"),
            ("Clash Nyanpasu.exe", "clash_verge", "Clash Verge / Mihomo"),
            ("flclash.exe", "clash_verge", "Clash Verge / Mihomo"),
            ("mihomo.exe", "clash_yaml", "Clash / Mihomo YAML"),
            ("clash-meta.exe", "clash_yaml", "Clash / Mihomo YAML"),
            ("Clash for Windows.exe", "clash_yaml", "Clash / Mihomo YAML"),
            ("v2rayN.exe", "v2rayn", "v2rayN"),
            ("sing-box.exe", "singbox", "sing-box"),
        ];

        let (tasklist_out, reg_outputs) = std::thread::scope(|s| {
            let t_handle = s.spawn(|| {
                let mut cmd = Command::new("tasklist");
                cmd.args(["/FO", "CSV", "/NH"]);
                configure_hidden_command(&mut cmd);
                cmd.output().ok().map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase())
            });
            let roots = [
                r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                r"HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
                r"HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            ];
            let r_handles: Vec<_> = roots
                .into_iter()
                .map(|root| {
                    s.spawn(move || {
                        let mut rcmd = Command::new("reg.exe");
                        rcmd.args(["query", root, "/s", "/v", "DisplayName"]);
                        configure_hidden_command(&mut rcmd);
                        rcmd.output()
                            .ok()
                            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                            .unwrap_or_default()
                    })
                })
                .collect();
            let t_res = t_handle.join().unwrap_or(None);
            let r_res: Vec<String> = r_handles
                .into_iter()
                .map(|h| h.join().unwrap_or_default())
                .collect();
            (t_res, r_res)
        });

        if let Some(text) = tasklist_out {
            for (proc_name, id, label) in running_rules {
                let needle = format!("\"{}\"", proc_name.to_lowercase());
                if text.contains(&needle) {
                    register(id, label, (*proc_name).to_string(), true);
                }
            }
        }

        // Also check Windows Uninstall registry for installed (not currently running) proxy clients
        for raw in reg_outputs {
            for name in parse_reg_display_names(&raw) {
                let lower = name.to_lowercase();
                if lower.contains("clash")
                    || lower.contains("mihomo")
                    || lower.contains("v2rayn")
                    || lower.contains("sing-box")
                    || lower.contains("flclash")
                {
                    if lower.contains("verge")
                        || lower.contains("party")
                        || lower.contains("nyanpasu")
                        || lower.contains("flclash")
                    {
                        register("clash_verge", "Clash Verge / Mihomo", name, false);
                    } else if lower.contains("clash") || lower.contains("mihomo") {
                        register("clash_yaml", "Clash / Mihomo YAML", name, false);
                    } else if lower.contains("v2rayn") {
                        register("v2rayn", "v2rayN", name, false);
                    } else if lower.contains("sing-box") {
                        register("singbox", "sing-box", name, false);
                    }
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let running_rules: &[(&str, &str, &str)] = &[
            ("clash-verge", "clash_verge", "Clash Verge / Mihomo"),
            ("mihomo-party", "clash_verge", "Clash Verge / Mihomo"),
            ("mihomo", "clash_yaml", "Clash / Mihomo YAML"),
            ("sing-box", "singbox", "sing-box"),
            ("v2ray", "v2rayn", "v2rayN"),
        ];
        if let Ok(out) = Command::new("ps").args(["-eo", "comm"]).output() {
            let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
            for (proc_name, id, label) in running_rules {
                if text.contains(proc_name) {
                    register(id, label, (*proc_name).to_string(), true);
                }
            }
        }
    }

    let mut list: Vec<DetectedProxyClient> = map
        .into_values()
        .map(|acc| DetectedProxyClient {
            id: acc.id.to_string(),
            label: acc.label.to_string(),
            matched_names: acc.matched_names,
            status: if acc.running {
                "running".to_string()
            } else {
                "installed".to_string()
            },
        })
        .collect();

    list.sort_by(|a, b| {
        let rank = |s: &str| if s == "running" { 0 } else { 1 };
        rank(&a.status)
            .cmp(&rank(&b.status))
            .then_with(|| a.label.cmp(&b.label))
    });
    list
}

fn bypass_process_names() -> Vec<&'static str> {
    #[cfg(target_os = "windows")]
    {
        vec![
            "tailscaled.exe",
            "tailscale.exe",
            "tailscale-ipn.exe",
            "RustDesk.exe",
            "rustdesk.exe",
            "RustDeskTailscale.exe",
            "mstsc.exe",
            "ssh.exe",
        ]
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![
            "tailscaled",
            "tailscale",
            "rustdesk",
            "rustdesk-tailscale",
            "xfreerdp",
            "xfreerdp3",
            "ssh",
        ]
    }
}

fn sanitize_custom_host_ips(custom_hosts: &[String]) -> Vec<std::net::IpAddr> {
    let mut out = Vec::new();
    for raw in custom_hosts {
        if let Ok(ip) = raw.trim().parse::<std::net::IpAddr>() {
            if !out.contains(&ip) {
                out.push(ip);
            }
        }
    }
    out
}

fn bypass_rules_list(direct_port: u16, custom_ips: &[std::net::IpAddr]) -> Vec<String> {
    let procs = bypass_process_names();
    let mut rules = Vec::new();
    #[cfg(target_os = "windows")]
    {
        rules.push("AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT".to_string());
    }
    #[cfg(not(target_os = "windows"))]
    {
        rules.push("AND,((PROCESS-NAME,tailscaled),(NETWORK,UDP)),DIRECT".to_string());
    }
    rules.push("AND,((NETWORK,UDP),(DST-PORT,3478)),DIRECT".to_string());
    rules.push("AND,((NETWORK,UDP),(DST-PORT,41641)),DIRECT".to_string());
    for proc_name in procs.iter().skip(1) {
        rules.push(format!("PROCESS-NAME,{},DIRECT", proc_name));
    }
    rules.push("IP-CIDR,100.64.0.0/10,DIRECT,no-resolve".to_string());
    rules.push("IP-CIDR6,fd7a:115c:a1e0::/48,DIRECT,no-resolve".to_string());
    rules.push("DOMAIN-SUFFIX,ts.net,DIRECT".to_string());
    rules.push("DOMAIN-SUFFIX,tailscale.com,DIRECT".to_string());
    rules.push("DOMAIN-SUFFIX,tailscale.io,DIRECT".to_string());
    rules.push(format!("DST-PORT,{},DIRECT", direct_port));
    for ip in custom_ips {
        match ip {
            std::net::IpAddr::V4(v4) => {
                rules.push(format!("IP-CIDR,{}/32,DIRECT,no-resolve", v4));
            }
            std::net::IpAddr::V6(v6) => {
                rules.push(format!("IP-CIDR6,{}/128,DIRECT,no-resolve", v6));
            }
        }
    }
    rules
}

pub fn generate_clash_bypass_snippets(
    direct_port: u16,
    custom_hosts: &[String],
) -> ClashBypassSnippets {
    let detected_clients = detect_proxy_clients();
    let detected_proxies: Vec<String> = detected_clients
        .iter()
        .filter(|c| c.status == "running")
        .flat_map(|c| c.matched_names.clone())
        .collect();
    let custom_ips = sanitize_custom_host_ips(custom_hosts);
    let rules = bypass_rules_list(direct_port, &custom_ips);
    let procs = bypass_process_names();

    let yaml_rules = rules
        .iter()
        .map(|r| format!("  - '{}'", r))
        .collect::<Vec<_>>()
        .join("\n");

    let yaml_snippet = format!(
        r#"tun:
  route-exclude-address:
    - 100.64.0.0/10
    - fd7a:115c:a1e0::/48
    - 10.0.0.0/8
    - 172.16.0.0/12
    - 192.168.0.0/16

rules:
{yaml_rules}
"#,
        yaml_rules = yaml_rules
    );

    let js_rules = rules
        .iter()
        .map(|r| format!("    \"{}\"", r))
        .collect::<Vec<_>>()
        .join(",\n");

    let helper_body = format!(
        r#"function applyTailscaleBypass(config) {{
  config.tun = config.tun || {{}};
  const excludes = new Set(config.tun["route-exclude-address"] || []);
  excludes.add("100.64.0.0/10");
  excludes.add("fd7a:115c:a1e0::/48");
  excludes.add("10.0.0.0/8");
  excludes.add("172.16.0.0/12");
  excludes.add("192.168.0.0/16");
  config.tun["route-exclude-address"] = Array.from(excludes);

  const bypassRules = [
{js_rules}
  ];
  const existing = new Set(config.rules || []);
  const toPrepend = bypassRules.filter((r) => !existing.has(r));
  config.rules = [...toPrepend, ...(config.rules || [])];
  return config;
}}"#,
        js_rules = js_rules
    );

    let js_override_snippet = format!(
        r#"// Replace the entire default script in Clash Verge / Mihomo Party
function main(config, profileName) {{
  return applyTailscaleBypass(config);
}}

{helper_body}
"#,
        helper_body = helper_body
    );

    let js_merge_snippet = format!(
        r#"// Call `config = applyTailscaleBypass(config);` right before `return config;` in your existing main()
{helper_body}
"#,
        helper_body = helper_body
    );

    let custom_cidrs_v2ray = if custom_ips.is_empty() {
        String::new()
    } else {
        let mut lines = String::new();
        for ip in &custom_ips {
            match ip {
                std::net::IpAddr::V4(v4) => lines.push_str(&format!("\n{}/32", v4)),
                std::net::IpAddr::V6(v6) => lines.push_str(&format!("\n{}/128", v6)),
            }
        }
        lines
    };

    let v2ray_procs = procs.join("\n");
    let v2rayn_snippet = format!(
        r#"[IP / CIDR] (DIRECT):
100.64.0.0/10
fd7a:115c:a1e0::/48
10.0.0.0/8
172.16.0.0/12
192.168.0.0/16{custom_cidrs}

[Domain] (DIRECT):
domain:ts.net
domain:tailscale.com
domain:tailscale.io

[Process] (TUN / sing-box core):
{v2ray_procs}

[Port] (Optional):
{port}
"#,
        custom_cidrs = custom_cidrs_v2ray,
        v2ray_procs = v2ray_procs,
        port = direct_port
    );

    let mut singbox_cidrs = vec![
        "\"100.64.0.0/10\"".to_string(),
        "\"fd7a:115c:a1e0::/48\"".to_string(),
    ];
    for ip in &custom_ips {
        match ip {
            std::net::IpAddr::V4(v4) => singbox_cidrs.push(format!("\"{}/32\"", v4)),
            std::net::IpAddr::V6(v6) => singbox_cidrs.push(format!("\"{}/128\"", v6)),
        }
    }
    let singbox_procs = procs
        .iter()
        .map(|p| format!("\"{}\"", p))
        .collect::<Vec<_>>()
        .join(", ");

    let singbox_snippet = format!(
        r#"{{
  "inbounds": [
    {{
      "type": "tun",
      "route_exclude_address": [
        "100.64.0.0/10",
        "fd7a:115c:a1e0::/48",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16"
      ]
    }}
  ],
  "route": {{
    "rules": [
      {{
        "process_name": [{singbox_procs}],
        "outbound": "direct"
      }},
      {{
        "network": "udp",
        "port": [3478, 41641],
        "outbound": "direct"
      }},
      {{
        "ip_cidr": [{singbox_cidrs}],
        "outbound": "direct"
      }},
      {{
        "domain_suffix": ["ts.net", "tailscale.com", "tailscale.io"],
        "outbound": "direct"
      }},
      {{
        "port": [{port}],
        "outbound": "direct"
      }}
    ]
  }}
}}
"#,
        singbox_procs = singbox_procs,
        singbox_cidrs = singbox_cidrs.join(", "),
        port = direct_port
    );

    ClashBypassSnippets {
        detected_proxies,
        detected_clients,
        yaml_snippet,
        js_override_snippet,
        js_merge_snippet,
        v2rayn_snippet,
        singbox_snippet,
    }
}

pub fn infer_os_from_ssh_banner(banner: &str) -> Option<String> {
    let first_line = banner.lines().next().unwrap_or("").trim();
    if !first_line.starts_with("SSH-") {
        return None;
    }
    let low = first_line.to_ascii_lowercase();
    if low.contains("windows") {
        return Some("windows".to_string());
    }
    if [
        "ubuntu", "debian", "raspbian", "centos", "rhel", "red hat", "fedora", "alpine", "arch",
        "suse", "gentoo", "kali", "linux", "dropbear",
    ]
    .iter()
    .any(|kw| low.contains(kw))
    {
        return Some("linux".to_string());
    }
    if ["apple", "macos", "darwin"]
        .iter()
        .any(|kw| low.contains(kw))
    {
        return Some("macos".to_string());
    }
    None
}

pub async fn tcp_port_probe(ip: &str, port: u16) -> crate::models::TcpEndpointProbeResult {
    use tokio::io::AsyncReadExt;

    if port == 0 || ip.trim().is_empty() {
        return crate::models::TcpEndpointProbeResult {
            open: false,
            latency_ms: None,
            os_hint: None,
        };
    }
    let addr = if ip.contains(':') && !ip.starts_with('[') {
        format!("[{}]:{}", ip.trim(), port)
    } else {
        format!("{}:{}", ip.trim(), port)
    };
    let started = std::time::Instant::now();
    let conn = tokio::time::timeout(
        Duration::from_millis(1500),
        tokio::net::TcpStream::connect(&addr),
    )
    .await;
    if let Ok(Ok(mut stream)) = conn {
        let ms = started.elapsed().as_millis().max(1) as u64;
        let mut buf = [0u8; 128];
        let os_hint = tokio::time::timeout(Duration::from_millis(180), stream.read(&mut buf))
            .await
            .ok()
            .and_then(|r| r.ok())
            .filter(|&n| n > 0)
            .and_then(|n| {
                let raw = String::from_utf8_lossy(&buf[..n]);
                infer_os_from_ssh_banner(&raw)
            });
        crate::models::TcpEndpointProbeResult {
            open: true,
            latency_ms: Some(ms),
            os_hint,
        }
    } else {
        crate::models::TcpEndpointProbeResult {
            open: false,
            latency_ms: None,
            os_hint: None,
        }
    }
}

pub async fn tcp_port_open(ip: &str, port: u16) -> bool {
    tcp_port_probe(ip, port).await.open
}

pub async fn probe_peer_channels(
    ip: &str,
    rustdesk_port: u16,
    rdp_port: u16,
    ssh_port: u16,
) -> PeerProbeResult {
    let (rustdesk_open, rdp_open, ssh_open) = tokio::join!(
        tcp_port_open(ip, rustdesk_port),
        tcp_port_open(ip, rdp_port),
        tcp_port_open(ip, ssh_port),
    );
    PeerProbeResult {
        ip: ip.to_string(),
        rustdesk_open,
        rdp_open,
        ssh_open,
    }
}

pub async fn probe_tcp_endpoints(
    endpoints: Vec<crate::models::TcpEndpointTarget>,
) -> std::collections::HashMap<String, bool> {
    probe_tcp_endpoints_detailed(endpoints)
        .await
        .into_iter()
        .map(|(k, v)| (k, v.open))
        .collect()
}

pub async fn probe_tcp_endpoints_detailed(
    endpoints: Vec<crate::models::TcpEndpointTarget>,
) -> std::collections::HashMap<String, crate::models::TcpEndpointProbeResult> {
    use std::collections::{HashMap, HashSet};
    let mut seen = HashSet::<(String, u16)>::new();
    let mut join_set = tokio::task::JoinSet::new();
    for ep in endpoints {
        let host = ep.host.trim().to_string();
        if host.is_empty() || ep.port == 0 {
            continue;
        }
        if !seen.insert((host.clone(), ep.port)) {
            continue;
        }
        let port = ep.port;
        join_set.spawn(async move {
            let res = tcp_port_probe(&host, port).await;
            (format!("{}:{}", host, port), res)
        });
    }
    let mut out = HashMap::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok((key, probe)) = res {
            out.insert(key, probe);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_clash_bypass_rules() {
        let custom = vec!["198.51.100.10".to_string(), "invalid-host".to_string()];
        let snippets = generate_clash_bypass_snippets(22118, &custom);
        assert!(snippets.yaml_snippet.contains("100.64.0.0/10"));
        assert!(snippets.yaml_snippet.contains("192.168.0.0/16"));
        assert!(snippets.yaml_snippet.contains("DST-PORT,22118,DIRECT"));
        assert!(snippets
            .yaml_snippet
            .contains("IP-CIDR,198.51.100.10/32,DIRECT,no-resolve"));
        assert!(!snippets.yaml_snippet.contains("invalid-host"));
        assert!(snippets
            .js_override_snippet
            .contains("function main(config, profileName)"));
        assert!(snippets.js_override_snippet.contains("tailscale.com"));
        assert!(snippets
            .js_merge_snippet
            .contains("function applyTailscaleBypass(config)"));
        assert!(snippets.v2rayn_snippet.contains("198.51.100.10/32"));
        assert!(snippets.singbox_snippet.contains("route_exclude_address"));
        assert!(snippets.singbox_snippet.contains("198.51.100.10/32"));
        #[cfg(target_os = "windows")]
        {
            assert!(snippets
                .yaml_snippet
                .contains("AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT"));
            assert!(snippets
                .yaml_snippet
                .contains("PROCESS-NAME,tailscale.exe,DIRECT"));
            assert!(snippets.yaml_snippet.contains("PROCESS-NAME,mstsc.exe,DIRECT"));
            assert!(snippets.yaml_snippet.contains("PROCESS-NAME,ssh.exe,DIRECT"));
        }
    }

    #[test]
    fn app_config_peer_aliases_defaults_and_deserializes() {
        let def = crate::models::AppConfig::default();
        assert!(def.peer_aliases.is_empty());
        let parsed: crate::models::AppConfig =
            serde_json::from_str(r#"{"defaultPort":21118}"#).unwrap();
        assert!(parsed.peer_aliases.is_empty());
        let mut with_alias = def;
        with_alias
            .peer_aliases
            .insert("demo-host".to_string(), "Lab Node".to_string());
        let json = serde_json::to_string(&with_alias).unwrap();
        let roundtrip: crate::models::AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(
            roundtrip.peer_aliases.get("demo-host").map(String::as_str),
            Some("Lab Node")
        );
    }

    #[test]
    fn parses_reg_display_names() {
        let raw = r#"
HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\ClashVerge
    DisplayName    REG_SZ    Clash Verge

HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\v2rayN
    DisplayName    REG_EXPAND_SZ    v2rayN 7.x
    DisplayNameEmpty    REG_SZ    Ignore Me

End of search: 2 match(es) found.
"#;
        let names = parse_reg_display_names(raw);
        assert_eq!(names, vec!["Clash Verge", "v2rayN 7.x"]);
    }

    #[test]
    fn app_config_peer_transfer_defaults_roundtrip() {
        let def = crate::models::AppConfig::default();
        assert!(def.peer_transfer_defaults.is_empty());
        let parsed: crate::models::AppConfig =
            serde_json::from_str(r#"{"defaultPort":21118}"#).unwrap();
        assert!(parsed.peer_transfer_defaults.is_empty());
        let mut with_pref = def;
        with_pref.peer_transfer_defaults.insert(
            "demo-host".to_string(),
            crate::models::TransferDefaultPref {
                protocol: "sftp".to_string(),
                host: "100.64.0.10".to_string(),
                port: 22,
                saved_session_id: Some("sess-1".to_string()),
                username: Some("demo".to_string()),
            },
        );
        let json = serde_json::to_string(&with_pref).unwrap();
        let roundtrip: crate::models::AppConfig = serde_json::from_str(&json).unwrap();
        let pref = roundtrip.peer_transfer_defaults.get("demo-host").unwrap();
        assert_eq!(pref.protocol, "sftp");
        assert_eq!(pref.host, "100.64.0.10");
        assert_eq!(pref.port, 22);
        assert_eq!(pref.saved_session_id.as_deref(), Some("sess-1"));
        assert_eq!(pref.username.as_deref(), Some("demo"));
    }

    #[tokio::test]
    async fn tcp_port_probe_measures_local_listener() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let res = tcp_port_probe("127.0.0.1", port).await;
        assert!(res.open);
        assert!(res.latency_ms.is_some());
    }

    #[test]
    fn app_config_sftp_download_prefs_roundtrip() {
        let def = crate::models::AppConfig::default();
        assert!(def.sftp_download_dir.is_empty());
        assert!(!def.sftp_download_no_prompt);
        assert!(def.sftp_session_download_prefs.is_empty());
        let parsed: crate::models::AppConfig =
            serde_json::from_str(r#"{"defaultPort":21118}"#).unwrap();
        assert!(parsed.sftp_download_dir.is_empty());
        assert!(!parsed.sftp_download_no_prompt);
        assert!(parsed.sftp_session_download_prefs.is_empty());
        let mut with_dl = def;
        with_dl.sftp_download_dir = "/tmp/downloads".to_string();
        with_dl.sftp_download_no_prompt = true;
        with_dl.sftp_session_download_prefs.insert(
            "demo-sess-1".to_string(),
            crate::models::SftpSessionDownloadPref {
                download_dir: "/tmp/session-dl".to_string(),
                no_prompt: true,
            },
        );
        let json = serde_json::to_string(&with_dl).unwrap();
        let roundtrip: crate::models::AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(roundtrip.sftp_download_dir, "/tmp/downloads");
        assert!(roundtrip.sftp_download_no_prompt);
        let sp = roundtrip
            .sftp_session_download_prefs
            .get("demo-sess-1")
            .unwrap();
        assert_eq!(sp.download_dir, "/tmp/session-dl");
        assert!(sp.no_prompt);
    }

    #[test]
    fn app_config_ssh_keepalive_defaults_and_roundtrip() {
        let def = crate::models::AppConfig::default();
        assert!(def.ssh_keepalive_enabled);
        assert_eq!(def.ssh_keepalive_interval_sec, 30);
        let parsed: crate::models::AppConfig =
            serde_json::from_str(r#"{"defaultPort":21118}"#).unwrap();
        assert!(parsed.ssh_keepalive_enabled);
        assert_eq!(parsed.ssh_keepalive_interval_sec, 30);
        let mut custom = def;
        custom.ssh_keepalive_enabled = false;
        custom.ssh_keepalive_interval_sec = 60;
        let json = serde_json::to_string(&custom).unwrap();
        let roundtrip: crate::models::AppConfig = serde_json::from_str(&json).unwrap();
        assert!(!roundtrip.ssh_keepalive_enabled);
        assert_eq!(roundtrip.ssh_keepalive_interval_sec, 60);
    }

    #[test]
    fn infers_os_from_ssh_banners() {
        assert_eq!(
            infer_os_from_ssh_banner("SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.10\r\n"),
            Some("linux".to_string())
        );
        assert_eq!(
            infer_os_from_ssh_banner("SSH-2.0-OpenSSH_for_Windows_9.5\r\n"),
            Some("windows".to_string())
        );
        assert_eq!(
            infer_os_from_ssh_banner("SSH-2.0-OpenSSH_9.6\r\n"),
            None
        );
        assert_eq!(
            infer_os_from_ssh_banner("HTTP/1.1 200 OK\r\n"),
            None
        );
    }
}
