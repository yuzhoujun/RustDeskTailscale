use crate::models::ClashBypassSnippets;
use crate::tailscale::configure_hidden_command;
use std::process::Command;

pub fn detect_proxy_apps() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        let known = [
            "clash-verge.exe",
            "Clash Verge.exe",
            "mihomo.exe",
            "mihomo-party.exe",
            "verge-mihomo.exe",
            "Clash Nyanpasu.exe",
            "clash-meta.exe",
            "Clash for Windows.exe",
            "flclash.exe",
            "sing-box.exe",
            "v2rayN.exe",
        ];
        let mut cmd = Command::new("tasklist");
        cmd.args(["/FO", "CSV", "/NH"]);
        configure_hidden_command(&mut cmd);
        let Ok(out) = cmd.output() else {
            return Vec::new();
        };
        let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
        let mut found = Vec::new();
        for proc_name in known {
            let needle = format!("\"{}\"", proc_name.to_lowercase());
            if text.contains(&needle) {
                found.push(proc_name.to_string());
            }
        }
        found
    }

    #[cfg(not(target_os = "windows"))]
    {
        let known = ["mihomo", "clash-verge", "sing-box"];
        let Ok(out) = Command::new("ps").args(["-eo", "comm"]).output() else {
            return Vec::new();
        };
        let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
        known
            .iter()
            .filter(|name| text.contains(*name))
            .map(|s| (*s).to_string())
            .collect()
    }
}

fn bypass_rules_list(direct_port: u16) -> Vec<String> {
    vec![
        "AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT".to_string(),
        "AND,((NETWORK,UDP),(DST-PORT,3478)),DIRECT".to_string(),
        "AND,((NETWORK,UDP),(DST-PORT,41641)),DIRECT".to_string(),
        "PROCESS-NAME,tailscale-ipn.exe,DIRECT".to_string(),
        "PROCESS-NAME,RustDesk.exe,DIRECT".to_string(),
        "PROCESS-NAME,rustdesk.exe,DIRECT".to_string(),
        "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve".to_string(),
        "IP-CIDR6,fd7a:115c:a1e0::/48,DIRECT,no-resolve".to_string(),
        "DOMAIN-SUFFIX,ts.net,DIRECT".to_string(),
        "DOMAIN-SUFFIX,tailscale.com,DIRECT".to_string(),
        "DOMAIN-SUFFIX,tailscale.io,DIRECT".to_string(),
        format!("DST-PORT,{},DIRECT", direct_port),
    ]
}

pub fn generate_clash_bypass_snippets(direct_port: u16) -> ClashBypassSnippets {
    let detected_proxies = detect_proxy_apps();
    let rules = bypass_rules_list(direct_port);

    let yaml_rules = rules
        .iter()
        .map(|r| format!("  - '{}'", r))
        .collect::<Vec<_>>()
        .join("\n");

    let yaml_snippet = format!(
        r#"# All-in-one Clash / Mihomo bypass rules (Tailscale UDP traversal + RustDesk Direct IP)
tun:
  route-exclude-address:
    - 100.64.0.0/10
    - fd7a:115c:a1e0::/48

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
        r#"// Clash Verge / Mihomo Party Global Script (All-in-One)
// Replace the entire default script (do NOT keep a second empty main() below)
function main(config, profileName) {{
  return applyTailscaleBypass(config);
}}

{helper_body}
"#,
        helper_body = helper_body
    );

    let js_merge_snippet = format!(
        r#"// Merge into an existing Clash Verge / Mihomo Party Global Script:
// 1) Paste `applyTailscaleBypass` at the bottom of your existing script.
// 2) Add `config = applyTailscaleBypass(config);` right before `return config;` inside your existing `main(config, profileName)`.

{helper_body}
"#,
        helper_body = helper_body
    );

    let v2rayn_snippet = format!(
        r#"# v2rayN -> Settings -> Routing Settings -> Custom Rules (Action: DIRECT)

[IP / CIDR] (Match Direct):
100.64.0.0/10
fd7a:115c:a1e0::/48

[Domain] (Match Direct):
domain:ts.net
domain:tailscale.com
domain:tailscale.io

[Process] (When TUN / sing-box core is enabled):
tailscaled.exe
tailscale-ipn.exe
RustDesk.exe
rustdesk.exe

[Port] (Optional direct port):
{port}
"#,
        port = direct_port
    );

    let singbox_snippet = format!(
        r#"{{
  "inbounds": [
    {{
      "type": "tun",
      "route_exclude_address": [
        "100.64.0.0/10",
        "fd7a:115c:a1e0::/48"
      ]
    }}
  ],
  "route": {{
    "rules": [
      {{
        "process_name": ["tailscaled.exe", "tailscale-ipn.exe", "RustDesk.exe", "rustdesk.exe"],
        "outbound": "direct"
      }},
      {{
        "network": "udp",
        "port": [3478, 41641],
        "outbound": "direct"
      }},
      {{
        "ip_cidr": ["100.64.0.0/10", "fd7a:115c:a1e0::/48"],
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
        port = direct_port
    );

    ClashBypassSnippets {
        detected_proxies,
        yaml_snippet,
        js_override_snippet,
        js_merge_snippet,
        v2rayn_snippet,
        singbox_snippet,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_clash_bypass_rules() {
        let snippets = generate_clash_bypass_snippets(22118);
        assert!(snippets
            .yaml_snippet
            .contains("AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT"));
        assert!(snippets.yaml_snippet.contains("100.64.0.0/10"));
        assert!(snippets.yaml_snippet.contains("DST-PORT,22118,DIRECT"));
        assert!(snippets
            .js_override_snippet
            .contains("function main(config, profileName)"));
        assert!(snippets.js_override_snippet.contains("tailscale.com"));
        assert!(snippets
            .js_merge_snippet
            .contains("function applyTailscaleBypass(config)"));
        assert!(snippets.v2rayn_snippet.contains("tailscaled.exe"));
        assert!(snippets.singbox_snippet.contains("route_exclude_address"));
    }
}
