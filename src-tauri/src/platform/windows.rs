use crate::config;
use crate::models::{
    ActionResult, AppConfig, DownloadProgressEvent, FirewallStatus, OpenSshStatus,
    PowerHealthStatus, RdpServerStatus, RustDeskDeployOptions, RustDeskStatus, UserAccessPolicy,
};
use crate::rustdesk_toml;
use crate::tailscale::configure_hidden_command;
use crate::updater;
use chrono::Local;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;

const FW_RULE_TCP: &str = "RustDeskTailscale - Direct IP (Tailscale Only)";
const FW_RULE_UDP: &str = "RustDeskTailscale - Direct IP UDP (Tailscale Only)";

#[allow(dead_code)]
pub fn is_admin() -> bool {
    let mut cmd = Command::new("net");
    cmd.args(["session"]);
    configure_hidden_command(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

fn find_via_where(exe: &str) -> Option<String> {
    let mut cmd = Command::new("where.exe");
    cmd.arg(exe);
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && Path::new(line).exists())
        .map(|s| s.to_string())
}

fn find_tailscale_via_service() -> Option<String> {
    let mut cmd = Command::new("sc");
    cmd.args(["qc", "Tailscale"]);
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let daemon_path = parse_sc_qc_binary_path(&text)?;
    let dir = Path::new(&daemon_path).parent()?;
    let cli = dir.join("tailscale.exe");
    if cli.exists() {
        Some(cli.to_string_lossy().to_string())
    } else {
        None
    }
}

pub fn find_tailscale_binary() -> Option<String> {
    let candidates = [
        r"C:\Program Files\Tailscale\tailscale.exe",
        r"C:\Program Files (x86)\Tailscale\tailscale.exe",
    ];
    for p in candidates {
        if Path::new(p).exists() {
            return Some(p.to_string());
        }
    }
    if let Ok(prog_w64) = std::env::var("ProgramW6432") {
        let p = PathBuf::from(prog_w64).join("Tailscale").join("tailscale.exe");
        if p.exists() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    if let Some(p) = find_tailscale_via_service() {
        return Some(p);
    }
    find_via_where("tailscale.exe")
}

pub fn parse_sc_qc_binary_path(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(idx) = trimmed.find("BINARY_PATH_NAME") {
            let after_key = &trimmed[idx + "BINARY_PATH_NAME".len()..];
            let Some(colon) = after_key.find(':') else {
                continue;
            };
            let rhs = after_key[colon + 1..].trim();
            if rhs.starts_with('"') {
                if let Some(end_q) = rhs[1..].find('"') {
                    let candidate = rhs[1..1 + end_q].trim();
                    if !candidate.is_empty() {
                        return Some(candidate.to_string());
                    }
                }
            } else if let Some(exe_idx) = rhs.to_lowercase().find(".exe") {
                let candidate = rhs[..exe_idx + 4].trim();
                if !candidate.is_empty() {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    None
}

fn find_rustdesk_via_service() -> Option<String> {
    let mut cmd = Command::new("sc");
    cmd.args(["qc", "RustDesk"]);
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let p = parse_sc_qc_binary_path(&text)?;
    if Path::new(&p).exists() {
        Some(p)
    } else {
        None
    }
}

fn find_rustdesk_via_registry_or_process() -> Option<String> {
    let ps = r#"
$ErrorActionPreference = 'SilentlyContinue'
$proc = Get-Process | Where-Object { $_.ProcessName -like '*rustdesk*' -and $_.Path } | Select-Object -First 1
if ($proc -and (Test-Path $proc.Path)) { Write-Output $proc.Path; exit 0 }
$roots = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
foreach ($item in (Get-ItemProperty $roots | Where-Object { $_.DisplayName -like '*RustDesk*' })) {
  if ($item.InstallLocation) {
    $exe = Join-Path $item.InstallLocation 'RustDesk.exe'
    if (Test-Path $exe) { Write-Output $exe; exit 0 }
  }
  if ($item.DisplayIcon) {
    $iconPath = ($item.DisplayIcon -split ',')[0].Trim(' "')
    if ($iconPath -like '*.exe' -and (Test-Path $iconPath)) { Write-Output $iconPath; exit 0 }
  }
}
"#;
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps]);
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let p = String::from_utf8_lossy(&out.stdout).lines().next()?.trim().to_string();
    if !p.is_empty() && Path::new(&p).exists() {
        Some(p)
    } else {
        None
    }
}

pub fn find_rustdesk_binary() -> Option<String> {
    // 1. User-configured custom RustDesk.exe path
    let cfg = config::load_config();
    let custom = cfg.custom_rustdesk_path.trim();
    if !custom.is_empty() && Path::new(custom).exists() {
        return Some(custom.to_string());
    }

    // 2. Standard install directories
    let candidates = [
        r"C:\Program Files\RustDesk\RustDesk.exe",
        r"C:\Program Files (x86)\RustDesk\RustDesk.exe",
    ];
    for p in candidates {
        if Path::new(p).exists() {
            return Some(p.to_string());
        }
    }
    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app)
            .join("Programs")
            .join("RustDesk")
            .join("RustDesk.exe");
        if p.exists() {
            return Some(p.to_string_lossy().to_string());
        }
    }

    // 3. Windows Service BINARY_PATH_NAME (`sc qc RustDesk`)
    if let Some(p) = find_rustdesk_via_service() {
        return Some(p);
    }

    // 4 & 5. Running process or Uninstall registry
    if let Some(p) = find_rustdesk_via_registry_or_process() {
        return Some(p);
    }

    // 6. PATH fallback
    find_via_where("RustDesk.exe").or_else(|| find_via_where("rustdesk.exe"))
}

pub fn rustdesk_user_config_dir() -> Option<PathBuf> {
    user_rustdesk_toml_path().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn user_rustdesk_toml_path() -> Option<PathBuf> {
    dirs::config_dir()
        .map(|d| d.join("RustDesk").join("config").join("RustDesk2.toml"))
        .or_else(|| {
            std::env::var("APPDATA")
                .ok()
                .map(|a| PathBuf::from(a).join("RustDesk").join("config").join("RustDesk2.toml"))
        })
}

fn service_rustdesk_toml_path() -> PathBuf {
    PathBuf::from(
        r"C:\Windows\ServiceProfiles\LocalService\AppData\Roaming\RustDesk\config\RustDesk2.toml",
    )
}

fn user_rustdesk_identity_toml_path() -> Option<PathBuf> {
    dirs::config_dir()
        .map(|d| d.join("RustDesk").join("config").join("RustDesk.toml"))
        .or_else(|| {
            std::env::var("APPDATA")
                .ok()
                .map(|a| PathBuf::from(a).join("RustDesk").join("config").join("RustDesk.toml"))
        })
}

fn service_rustdesk_identity_toml_path() -> PathBuf {
    PathBuf::from(
        r"C:\Windows\ServiceProfiles\LocalService\AppData\Roaming\RustDesk\config\RustDesk.toml",
    )
}

fn is_rustdesk_service_running() -> bool {
    let mut cmd = Command::new("sc");
    cmd.args(["query", "RustDesk"]);
    configure_hidden_command(&mut cmd);
    let Ok(out) = cmd.output() else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout);
    text.contains("RUNNING")
}

fn is_tcp_port_listening(port: u16) -> bool {
    let mut cmd = Command::new("netstat");
    cmd.args(["-ano", "-p", "tcp"]);
    configure_hidden_command(&mut cmd);
    let Ok(out) = cmd.output() else {
        return false;
    };
    let needle = format!(":{}", port);
    String::from_utf8_lossy(&out.stdout).lines().any(|line| {
        let upper = line.to_uppercase();
        upper.contains("LISTENING") && line.split_whitespace().nth(1).map_or(false, |addr| addr.ends_with(&needle))
    })
}

pub fn get_configured_direct_port(fallback_port: u16) -> u16 {
    let svc_path = service_rustdesk_toml_path();
    if svc_path.exists() {
        if let Ok(raw) = fs::read_to_string(&svc_path) {
            return rustdesk_toml::inspect_toml(&raw)
                .direct_access_port
                .unwrap_or(fallback_port);
        }
    }
    if let Some(up) = user_rustdesk_toml_path() {
        if let Ok(raw) = fs::read_to_string(&up) {
            return rustdesk_toml::inspect_toml(&raw)
                .direct_access_port
                .unwrap_or(fallback_port);
        }
    }
    fallback_port
}

pub fn detect_rustdesk_version(binary_path: Option<&str>) -> Option<String> {
    let bin = binary_path?;
    let mut cmd = Command::new(bin);
    cmd.arg("--version");
    configure_hidden_command(&mut cmd);
    if let Ok(out) = cmd.output() {
        let raw = String::from_utf8_lossy(&out.stdout);
        let first = raw.lines().next().unwrap_or("");
        let clean = first
            .trim()
            .trim_start_matches('v')
            .split(|c: char| c == '-' || c == '+' || c.is_whitespace())
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if !clean.is_empty()
            && clean
                .chars()
                .next()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false)
        {
            return Some(clean);
        }
    }
    let esc = bin.replace('\'', "''");
    let ps = format!(
        "(Get-Item -LiteralPath '{}').VersionInfo.ProductVersion",
        esc
    );
    let mut ps_cmd = Command::new("powershell.exe");
    ps_cmd.args(["-NoProfile", "-Command", &ps]);
    configure_hidden_command(&mut ps_cmd);
    let out = ps_cmd.output().ok()?;
    let raw = String::from_utf8_lossy(&out.stdout);
    let clean = raw
        .trim()
        .trim_start_matches('v')
        .split(|c: char| c == '-' || c == '+' || c.is_whitespace())
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    if !clean.is_empty()
        && clean
            .chars()
            .next()
            .map(|c| c.is_ascii_digit())
            .unwrap_or(false)
    {
        Some(clean)
    } else {
        None
    }
}

pub fn find_virtual_display_inf(binary_path: Option<&str>) -> Option<PathBuf> {
    if let Some(bin) = binary_path {
        if let Some(parent) = Path::new(bin).parent() {
            let cand = parent.join("usbmmidd_v2").join("usbmmIdd.inf");
            if cand.exists() {
                return Some(cand);
            }
        }
    }
    let default_cand = PathBuf::from(r"C:\Program Files\RustDesk\usbmmidd_v2\usbmmIdd.inf");
    if default_cand.exists() {
        Some(default_cand)
    } else {
        None
    }
}

pub fn is_virtual_display_driver_installed() -> bool {
    let repo = Path::new(r"C:\Windows\System32\DriverStore\FileRepository");
    let Ok(entries) = fs::read_dir(repo) else {
        return false;
    };
    entries.flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .to_lowercase()
            .starts_with("usbmmidd.inf_")
    })
}

pub fn install_virtual_display_driver() -> ActionResult {
    let Some(inf_path) = find_virtual_display_inf(find_rustdesk_binary().as_deref()) else {
        return ActionResult::err(
            "RustDesk virtual display driver (usbmmidd_v2\\usbmmIdd.inf) not found. Install or update RustDesk first.",
            None,
        );
    };
    let inf_esc = inf_path.to_string_lossy().replace('\'', "''");
    let script = format!(
        r#"
$inf = '{inf}'
$out = & pnputil.exe /add-driver $inf /install 2>&1 | Out-String
$code = $LASTEXITCODE
if ($code -ne 0 -and $code -ne 259 -and $code -ne 3010) {{
    Write-Result $false "Failed to install virtual display driver (pnputil exit $code)." $out
    exit 1
}}
Write-Result $true 'RustDesk virtual display driver installed (WHQL signed).' $out
"#,
        inf = inf_esc
    );
    run_elevated_powershell(&script)
}

pub fn get_rustdesk_status(fallback_port: u16) -> RustDeskStatus {
    let binary_path = find_rustdesk_binary();
    let installed = binary_path.is_some();
    let service_running = if installed {
        is_rustdesk_service_running()
    } else {
        false
    };

    let user_path = user_rustdesk_toml_path();
    let svc_path = service_rustdesk_toml_path();

    let mut parsed = rustdesk_toml::ParsedRustDeskToml::default();
    let mut read_ok = false;

    if svc_path.exists() {
        if let Ok(raw) = fs::read_to_string(&svc_path) {
            parsed = rustdesk_toml::inspect_toml(&raw);
            read_ok = true;
        }
    }
    if !read_ok {
        if let Some(ref up) = user_path {
            if let Ok(raw) = fs::read_to_string(up) {
                parsed = rustdesk_toml::inspect_toml(&raw);
            }
        }
    }

    let check_port = parsed.direct_access_port.unwrap_or(fallback_port);
    let port_listening = if installed && parsed.direct_ip_enabled {
        is_tcp_port_listening(check_port)
    } else {
        false
    };

    let svc_id_path = service_rustdesk_identity_toml_path();
    let user_id_path = user_rustdesk_identity_toml_path();
    let has_permanent_password = if svc_id_path.exists() {
        fs::read_to_string(&svc_id_path)
            .map(|r| rustdesk_toml::has_permanent_password(&r))
            .unwrap_or(false)
    } else if let Some(ref uid) = user_id_path {
        fs::read_to_string(uid)
            .map(|r| rustdesk_toml::has_permanent_password(&r))
            .unwrap_or(false)
    } else {
        false
    };

    let version = detect_rustdesk_version(binary_path.as_deref());
    let virtual_display_inf_available = find_virtual_display_inf(binary_path.as_deref()).is_some();
    let virtual_display_driver_installed = is_virtual_display_driver_installed();
    RustDeskStatus {
        installed,
        binary_path,
        version,
        service_running,
        direct_ip_enabled: parsed.direct_ip_enabled,
        direct_access_port: parsed.direct_access_port,
        port_listening,
        user_config_path: user_path.map(|p| p.to_string_lossy().to_string()),
        service_config_path: Some(svc_path.to_string_lossy().to_string()),
        server_config: parsed.server_config,
        allow_remote_config_modification: parsed.allow_remote_config_modification,
        verification_method: parsed.verification_method,
        has_permanent_password,
        enable_privacy_mode: parsed.enable_privacy_mode,
        privacy_mode_impl: parsed.privacy_mode_impl,
        privacy_mode_configured: parsed.privacy_mode_configured,
        virtual_display_driver_installed,
        virtual_display_inf_available,
    }
}

pub fn get_firewall_status(port: u16) -> FirewallStatus {
    let ps = format!(
        r#"
$ErrorActionPreference = 'SilentlyContinue'
$rule = Get-NetFirewallRule -DisplayName '{rule}' | Select-Object -First 1
$present = $null -ne $rule -and "$($rule.Enabled)" -eq 'True'
$rulePort = $null
$strict = $false
if ($present) {{
    $pf = $rule | Get-NetFirewallPortFilter | Select-Object -First 1
    if ($pf) {{
        $lp = @($pf.LocalPort) | Select-Object -First 1
        if ("$lp" -match '^\d+$') {{ $rulePort = [int]"$lp" }}
    }}
    $af = $rule | Get-NetFirewallAddressFilter | Select-Object -First 1
    if ($af) {{
        $addrs = @($af.RemoteAddress)
        if ($addrs -contains '100.64.0.0/10' -or $addrs -contains '100.64.0.0/255.192.0.0') {{ $strict = $true }}
    }}
}}
$broadCount = 0
$appFilters = Get-NetFirewallApplicationFilter | Where-Object {{ $_.Program -like '*RustDesk.exe' }}
foreach ($f in $appFilters) {{
    $r = Get-NetFirewallRule -AssociatedNetFirewallApplicationFilter $f | Where-Object {{ $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and $_.DisplayName -notlike 'RustDeskTailscale*' }}
    foreach ($item in $r) {{
        $addr = ($item | Get-NetFirewallAddressFilter | Select-Object -First 1).RemoteAddress
        if (-not $addr -or $addr -contains 'Any' -or $addr -contains '*') {{ $broadCount++ }}
    }}
}}
[pscustomobject]@{{
    present = $present
    rulePort = $rulePort
    strict = $strict
    broadCount = $broadCount
    requestedPort = {port}
}} | ConvertTo-Json -Compress
"#,
        rule = FW_RULE_TCP,
        port = port
    );

    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps]);
    configure_hidden_command(&mut cmd);

    match cmd.output() {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                let present = v.get("present").and_then(|x| x.as_bool()).unwrap_or(false);
                let rule_port = v
                    .get("rulePort")
                    .and_then(|x| x.as_u64())
                    .map(|p| p as u16);
                let strict = v.get("strict").and_then(|x| x.as_bool()).unwrap_or(false);
                let broad = v.get("broadCount").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                let details = if present && strict {
                    format!(
                        "Tailscale-only rule active on port {} (broad RustDesk inbound rules: {}).",
                        rule_port.unwrap_or(port),
                        broad
                    )
                } else {
                    format!(
                        "Tailscale-only rule not configured (broad RustDesk inbound rules: {}).",
                        broad
                    )
                };
                return FirewallStatus {
                    supported: true,
                    tailscale_rule_present: present,
                    tailscale_rule_port: rule_port,
                    strict_mode_active: present && strict && rule_port == Some(port),
                    broad_rustdesk_rules_count: broad,
                    details,
                };
            }
            FirewallStatus {
                supported: true,
                details: "Could not parse firewall status.".to_string(),
                ..Default::default()
            }
        }
        _ => FirewallStatus {
            supported: true,
            details: "Firewall status check unavailable.".to_string(),
            ..Default::default()
        },
    }
}

fn parse_powercfg_ac_minutes_from_output(text: &str) -> Option<u32> {
    // First pass: English powercfg output contains "ac" on the Current AC Power Setting line.
    for line in text.lines() {
        let lower = line.to_lowercase();
        if lower.contains("ac") && lower.contains("0x") {
            if let Some(idx) = lower.rfind("0x") {
                let hex_part = lower[idx + 2..].trim();
                if !hex_part.is_empty()
                    && hex_part.len() <= 8
                    && hex_part.chars().all(|c| c.is_ascii_hexdigit())
                {
                    if let Ok(secs) = u32::from_str_radix(hex_part, 16) {
                        return Some(secs / 60);
                    }
                }
            }
        }
    }
    // Fallback pass for localized Windows (e.g. Chinese GBK output where "AC" is translated):
    // powercfg /q always lists Current AC Power Setting Index immediately before DC as the last two 0x lines.
    let mut hex_vals = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(idx) = trimmed.to_ascii_lowercase().rfind("0x") {
            let hex_part = trimmed[idx + 2..].trim();
            if !hex_part.is_empty()
                && hex_part.len() <= 8
                && hex_part.chars().all(|c| c.is_ascii_hexdigit())
            {
                if let Ok(secs) = u32::from_str_radix(hex_part, 16) {
                    hex_vals.push(secs);
                }
            }
        }
    }
    if hex_vals.len() >= 2 {
        return Some(hex_vals[hex_vals.len() - 2] / 60);
    }
    None
}

fn parse_powercfg_ac_minutes(guid_alias: &str) -> Option<u32> {
    let mut cmd = Command::new("powercfg");
    cmd.args(["/q", "SCHEME_CURRENT", "SUB_SLEEP", guid_alias]);
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    parse_powercfg_ac_minutes_from_output(&text)
}

pub fn get_power_health() -> PowerHealthStatus {
    let sleep_min = parse_powercfg_ac_minutes("STANDBYIDLE");
    let hibernate_min = parse_powercfg_ac_minutes("HIBERNATEIDLE");

    let mut warnings = Vec::new();
    if let Some(m) = sleep_min {
        if m > 0 {
            warnings.push(format!("AC Sleep: {}m", m));
        }
    }
    if let Some(m) = hibernate_min {
        if m > 0 {
            warnings.push(format!("AC Hibernate: {}m", m));
        }
    }

    PowerHealthStatus {
        checked: sleep_min.is_some() || hibernate_min.is_some(),
        ac_sleep_minutes: sleep_min,
        ac_hibernate_minutes: hibernate_min,
        warning: if warnings.is_empty() {
            None
        } else {
            Some(warnings.join(", "))
        },
    }
}

#[repr(C)]
#[allow(non_snake_case)]
struct SHELLEXECUTEINFOW {
    cbSize: u32,
    fMask: u32,
    hwnd: *mut std::ffi::c_void,
    lpVerb: *const u16,
    lpFile: *const u16,
    lpParameters: *const u16,
    lpDirectory: *const u16,
    nShow: i32,
    hInstApp: *mut std::ffi::c_void,
    lpIDList: *mut std::ffi::c_void,
    lpClass: *const u16,
    hkeyClass: *mut std::ffi::c_void,
    dwHotKey: u32,
    hIconOrMonitor: *mut std::ffi::c_void,
    hProcess: *mut std::ffi::c_void,
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteExW(p_exec_info: *mut SHELLEXECUTEINFOW) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn WaitForSingleObject(handle: *mut std::ffi::c_void, milliseconds: u32) -> u32;
    fn GetExitCodeProcess(handle: *mut std::ffi::c_void, exit_code: *mut u32) -> i32;
    fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    fn GetLastError() -> u32;
}

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *mut std::ffi::c_void, dw_co_init: u32) -> i32;
    fn CoUninitialize();
}

fn to_wide_null(s: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn launch_self_elevated_ps(ps_path: &Path) -> Result<i32, String> {
    if is_admin() {
        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &ps_path.to_string_lossy(),
        ]);
        configure_hidden_command(&mut cmd);
        return cmd
            .status()
            .map(|s| s.code().unwrap_or(1))
            .map_err(|e| e.to_string());
    }

    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let params = format!("--run-elevated-ps \"{}\"", ps_path.to_string_lossy());

    let verb_w = to_wide_null("runas");
    let file_w = to_wide_null(&exe_path.to_string_lossy());
    let params_w = to_wide_null(&params);

    const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0040;
    const SEE_MASK_NOASYNC: u32 = 0x0000_0100;
    const SW_HIDE: i32 = 0;
    const INFINITE: u32 = 0xFFFF_FFFF;
    const ERROR_CANCELLED: u32 = 1223;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;

    unsafe {
        let hr = CoInitializeEx(
            std::ptr::null_mut(),
            COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
        );
        let need_uninit = hr >= 0;

        let mut sei = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
            hwnd: std::ptr::null_mut(),
            lpVerb: verb_w.as_ptr(),
            lpFile: file_w.as_ptr(),
            lpParameters: params_w.as_ptr(),
            lpDirectory: std::ptr::null(),
            nShow: SW_HIDE,
            hInstApp: std::ptr::null_mut(),
            lpIDList: std::ptr::null_mut(),
            lpClass: std::ptr::null(),
            hkeyClass: std::ptr::null_mut(),
            dwHotKey: 0,
            hIconOrMonitor: std::ptr::null_mut(),
            hProcess: std::ptr::null_mut(),
        };

        let ok = ShellExecuteExW(&mut sei);
        if ok == 0 {
            let code = GetLastError();
            if need_uninit {
                CoUninitialize();
            }
            if code == ERROR_CANCELLED {
                return Ok(1223);
            }
            return Err(format!("ShellExecuteExW failed with error code {}", code));
        }

        let mut exit_code: u32 = 0;
        if !sei.hProcess.is_null() {
            WaitForSingleObject(sei.hProcess, INFINITE);
            GetExitCodeProcess(sei.hProcess, &mut exit_code);
            CloseHandle(sei.hProcess);
        }

        if need_uninit {
            CoUninitialize();
        }
        Ok(exit_code as i32)
    }
}

fn run_elevated_powershell(script_body: &str) -> ActionResult {
    let stamp = format!(
        "{}_{}",
        std::process::id(),
        Local::now().format("%Y%m%d%H%M%S%3f")
    );
    let temp_dir = std::env::temp_dir();
    let ps_path = temp_dir.join(format!("rdts_elev_{}.ps1", stamp));
    let res_path = temp_dir.join(format!("rdts_res_{}.json", stamp));

    let full_script = format!(
        r#"$ErrorActionPreference = 'Stop'
$resultPath = '{res_path}'
function Write-Result([bool]$ok, [string]$msg, [string]$details) {{
    [pscustomobject]@{{ success = $ok; message = $msg; details = $details }} |
        ConvertTo-Json -Compress |
        Set-Content -Path $resultPath -Encoding UTF8
}}
try {{
{body}
}} catch {{
    Write-Result $false $_.Exception.Message ($_ | Out-String)
    exit 1
}}
"#,
        res_path = res_path.to_string_lossy().replace('\'', "''"),
        body = script_body
    );

    if let Err(e) = fs::write(&ps_path, full_script.as_bytes()) {
        return ActionResult::err(
            "Failed to create temporary elevation script.",
            Some(e.to_string()),
        );
    }

    let exec_res = launch_self_elevated_ps(&ps_path);
    let result_json = fs::read_to_string(&res_path).ok();
    let _ = fs::remove_file(&ps_path);
    let _ = fs::remove_file(&res_path);

    match exec_res {
        Ok(1223) => ActionResult {
            success: false,
            message: "Administrator permission prompt (UAC) was cancelled.".to_string(),
            details: None,
            needs_elevation_cancelled: true,
        },
        Ok(code) => {
            if let Some(raw) = result_json {
                let clean = raw.trim_start_matches('\u{feff}').trim();
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(clean) {
                    let ok = v.get("success").and_then(|x| x.as_bool()).unwrap_or(false);
                    let msg = v
                        .get("message")
                        .and_then(|x| x.as_str())
                        .unwrap_or("Completed")
                        .to_string();
                    let det = v
                        .get("details")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.to_string());
                    return if ok {
                        ActionResult::ok(msg, det)
                    } else {
                        ActionResult::err(msg, det)
                    };
                }
            }
            if code == 0 {
                ActionResult::ok("Elevated task completed.", None)
            } else {
                ActionResult::err(
                    "Elevated task failed.",
                    Some(format!("Exit code: {}", code)),
                )
            }
        }
        Err(e) => ActionResult::err("Failed to launch elevated helper.", Some(e)),
    }
}

pub fn install_tailscale(app: Option<&AppHandle>) -> ActionResult {
    let dl_err = match updater::download_tailscale_win_installer(app) {
        Ok(msi_path) => {
            let fname = msi_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("tailscale-setup.msi")
                .to_string();
            updater::emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "install-ts".to_string(),
                    filename: fname.clone(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: Some(100.0),
                    speed_bps: 0.0,
                    stage: "verifying".to_string(),
                    message: None,
                },
            );
            let path_escaped = msi_path.to_string_lossy().replace('\'', "''");
            let script = format!(
                r#"
$file = '{p}'
$sig = Get-AuthenticodeSignature -FilePath $file
if ($sig.Status -ne 'Valid') {{
    Remove-Item -Path $file -Force -ErrorAction SilentlyContinue
    Write-Result $false "Tailscale installer signature check failed ($($sig.Status)). Aborted." $null
    exit 1
}}
$p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i',$file,'/qn','/norestart') -Wait -PassThru
Remove-Item -Path $file -Force -ErrorAction SilentlyContinue
if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) {{
    Write-Result $false "Tailscale MSI installer exited with code $($p.ExitCode)." $null
    exit 1
}}
Write-Result $true 'Official Tailscale installed (signature verified).' "Signer: $($sig.SignerCertificate.Subject)"
"#,
                p = path_escaped
            );
            updater::emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "install-ts".to_string(),
                    filename: fname.clone(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: Some(100.0),
                    speed_bps: 0.0,
                    stage: "installing".to_string(),
                    message: None,
                },
            );
            let res = run_elevated_powershell(&script);
            updater::emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "install-ts".to_string(),
                    filename: fname,
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: if res.success { Some(100.0) } else { None },
                    speed_bps: 0.0,
                    stage: if res.success { "done" } else { "error" }.to_string(),
                    message: if res.success { None } else { Some(res.message.clone()) },
                },
            );
            return res;
        }
        Err(e) => e,
    };

    let script = r#"
$winget = Get-Command winget.exe -ErrorAction SilentlyContinue
if (-not $winget) {
    Write-Result $false 'Direct download failed and winget is not available.' $null
    exit 1
}
$out = & winget.exe install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements 2>&1 | Out-String
if ($LASTEXITCODE -ne 0 -and $out -notmatch 'already installed') {
    Write-Result $false 'Tailscale installation via winget failed.' $out
    exit 1
}
Write-Result $true 'Official Tailscale installation completed via winget.' $out
"#;
    let mut res = run_elevated_powershell(script);
    if !res.success {
        res.details = Some(match res.details {
            Some(d) if !d.is_empty() => format!("Direct download: {} | winget: {}", dl_err, d),
            _ => format!("Direct download: {}", dl_err),
        });
    }
    updater::emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-ts".to_string(),
            filename: "Tailscale".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: if res.success { Some(100.0) } else { None },
            speed_bps: 0.0,
            stage: if res.success { "done" } else { "error" }.to_string(),
            message: if res.success { None } else { Some(res.message.clone()) },
        },
    );
    res
}

pub fn start_tailscale_login() -> ActionResult {
    let Some(bin) = find_tailscale_binary() else {
        return ActionResult::err(
            "Tailscale is not installed yet.",
            Some("Install Tailscale first in Step 1.".to_string()),
        );
    };

    // Start `tailscale up` detached/hidden so it opens the browser login flow without blocking the UI
    let mut cmd = Command::new(&bin);
    cmd.arg("up");
    configure_hidden_command(&mut cmd);
    match cmd.spawn() {
        Ok(_) => ActionResult::ok(
            "Tailscale login started. Complete authentication in your browser.",
            None,
        ),
        Err(e) => ActionResult::err("Failed to start `tailscale up`.", Some(e.to_string())),
    }
}

pub const TAILSCALE_BOOT_WATCHDOG_TASK: &str = "RustDeskTailscale-BootWatchdog";

pub(crate) fn parse_sc_start_mode(sc_qc: &str, delayed_reg: Option<&str>) -> String {
    let upper = sc_qc.to_ascii_uppercase();
    let is_delayed = delayed_reg
        .map(|s| s.to_ascii_lowercase().contains("0x1"))
        .unwrap_or(false);
    if upper.contains("AUTO_START") {
        if is_delayed || upper.contains("(DELAYED)") {
            "DelayedAuto".to_string()
        } else {
            "Auto".to_string()
        }
    } else if upper.contains("DEMAND_START") {
        "Manual".to_string()
    } else if upper.contains("DISABLED") {
        "Disabled".to_string()
    } else {
        "Unknown".to_string()
    }
}

pub fn get_tailscale_boot_status() -> (Option<String>, Option<bool>) {
    let mut qc_cmd = Command::new("sc.exe");
    qc_cmd.args(["qc", "Tailscale"]);
    configure_hidden_command(&mut qc_cmd);
    let start_mode = qc_cmd.output().ok().and_then(|out| {
        if !out.status.success() {
            return None;
        }
        let qc_text = String::from_utf8_lossy(&out.stdout).to_string();
        let mut reg_cmd = Command::new("reg.exe");
        reg_cmd.args([
            "query",
            r"HKLM\SYSTEM\CurrentControlSet\Services\Tailscale",
            "/v",
            "DelayedAutostart",
        ]);
        configure_hidden_command(&mut reg_cmd);
        let delayed_text = reg_cmd
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string());
        Some(parse_sc_start_mode(&qc_text, delayed_text.as_deref()))
    });

    let mut sch_cmd = Command::new("schtasks.exe");
    sch_cmd.args(["/Query", "/TN", TAILSCALE_BOOT_WATCHDOG_TASK]);
    configure_hidden_command(&mut sch_cmd);
    let watchdog = sch_cmd.output().ok().map(|o| o.status.success());

    (start_mode, watchdog)
}

pub fn get_tailscale_boot_event_7001_summary() -> Option<String> {
    let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
if (-not $boot) { exit 0 }
$evts = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 7001; StartTime = $boot } -MaxEvents 20 | Where-Object { $_.Message -match 'Tailscale' })
if ($evts.Count -eq 0) {
    Write-Output 'none since last boot'
    exit 0
}
$deps = New-Object System.Collections.Generic.HashSet[string]
foreach ($e in $evts) {
    if ($e.Properties -and $e.Properties.Count -ge 2) {
        $d = [string]$e.Properties[1].Value
        if ($d) { [void]$deps.Add($d) }
    }
}
$depList = ($deps -join ', ')
if ($depList) {
    Write-Output "$($evts.Count) event(s): $depList"
} else {
    Write-Output "$($evts.Count) event(s)"
}
"#;
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    configure_hidden_command(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub fn set_tailscale_unattended(
    enabled: bool,
    delayed_auto: bool,
    install_watchdog: bool,
) -> ActionResult {
    let Some(bin) = find_tailscale_binary() else {
        return ActionResult::err("Tailscale is not installed.", None);
    };
    let bin_escaped = bin.replace('\'', "''");
    let script = if enabled {
        let delayed_block = if delayed_auto {
            r#"
sc.exe config Tailscale start= delayed-auto 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
    $notes += "Warning: failed to set Tailscale service to delayed-auto (exit $LASTEXITCODE)."
} else {
    $notes += "Tailscale service set to DelayedAuto."
}
"#
        } else {
            ""
        };
        let watchdog_block = if install_watchdog {
            format!(
                r#"
try {{
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -WindowStyle Hidden -Command "if ((Get-Service Tailscale -ErrorAction SilentlyContinue).Status -ne ''Running'') {{ Start-Service Tailscale -ErrorAction SilentlyContinue }}"'
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $trigger.Delay = 'PT60S'
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName '{task}' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    $notes += "Boot watchdog task installed ({task})."
}} catch {{
    $notes += "Warning: failed to register boot watchdog task: $($_.Exception.Message)"
}}
"#,
                task = TAILSCALE_BOOT_WATCHDOG_TASK
            )
        } else {
            String::new()
        };
        format!(
            r#"
$notes = @()
$out = & '{bin}' set --unattended 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) {{
    Write-Result $false 'Failed to enable Tailscale unattended mode.' $out
    exit 1
}}
{delayed_block}
{watchdog_block}
$prefsRaw = & '{bin}' debug prefs 2>&1 | Out-String
$verified = $false
try {{
    $sIdx = $prefsRaw.IndexOf('{{')
    $eIdx = $prefsRaw.LastIndexOf('}}')
    if ($sIdx -ge 0 -and $eIdx -gt $sIdx) {{
        $prefs = $prefsRaw.Substring($sIdx, $eIdx - $sIdx + 1) | ConvertFrom-Json
        if ($prefs.ForceDaemon -eq $true) {{ $verified = $true }}
    }}
}} catch {{ }}
if (-not $verified) {{
    Write-Result $false 'Tailscale unattended mode failed read-back verification (ForceDaemon is still false). Check active Windows account/profile.' $prefsRaw
    exit 1
}}
$detail = ($notes -join "`n").Trim()
Write-Result $true 'Tailscale unattended mode enabled and verified (ForceDaemon=true).' $detail
"#,
            bin = bin_escaped,
            delayed_block = delayed_block,
            watchdog_block = watchdog_block
        )
    } else {
        format!(
            r#"
$out = & '{bin}' set --unattended=false 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) {{
    Write-Result $false 'Failed to disable Tailscale unattended mode.' $out
    exit 1
}}
Unregister-ScheduledTask -TaskName '{task}' -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
sc.exe config Tailscale start= auto 2>&1 | Out-Null
$prefsRaw = & '{bin}' debug prefs 2>&1 | Out-String
$stillOn = $false
try {{
    $sIdx = $prefsRaw.IndexOf('{{')
    $eIdx = $prefsRaw.LastIndexOf('}}')
    if ($sIdx -ge 0 -and $eIdx -gt $sIdx) {{
        $prefs = $prefsRaw.Substring($sIdx, $eIdx - $sIdx + 1) | ConvertFrom-Json
        if ($prefs.ForceDaemon -eq $true) {{ $stillOn = $true }}
    }}
}} catch {{ }}
if ($stillOn) {{
    Write-Result $false 'Tailscale unattended mode could not be cleared (ForceDaemon is still true).' $prefsRaw
    exit 1
}}
Write-Result $true 'Tailscale unattended mode disabled and watchdog task removed.' $out
"#,
            bin = bin_escaped,
            task = TAILSCALE_BOOT_WATCHDOG_TASK
        )
    };
    run_elevated_powershell(&script)
}

pub fn install_rustdesk(app: Option<&AppHandle>, cfg: &AppConfig) -> ActionResult {
    let dl_err = match updater::download_rustdesk_win_installer(app, cfg) {
        Ok(installer_path) => {
            let fname = installer_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("RustDesk.exe")
                .to_string();
            updater::emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "install-rd".to_string(),
                    filename: fname.clone(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: Some(100.0),
                    speed_bps: 0.0,
                    stage: "verifying".to_string(),
                    message: None,
                },
            );

            let ext = installer_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            let path_escaped = installer_path.to_string_lossy().replace('\'', "''");
            let log_escaped = std::env::temp_dir()
                .join("rustdesk-msi-install.log")
                .to_string_lossy()
                .replace('\'', "''");
            let install_cmd = if ext == "msi" {
                format!(
                    r#"$msiLog = '{log}'
Remove-Item -Path $msiLog -Force -ErrorAction SilentlyContinue
$p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$file`"", '/qn', '/norestart', '/L*v', "`"$msiLog`"") -Wait -PassThru
$exitCode = $p.ExitCode
if ($exitCode -ne 0 -and $exitCode -ne 3010) {{
    $logTail = ''
    if (Test-Path -LiteralPath $msiLog) {{
        $logTail = (Get-Content -LiteralPath $msiLog -ErrorAction SilentlyContinue | Select-String -Pattern 'Error |Return value 3|MainEngineThread is returning' | Select-Object -Last 8 | ForEach-Object {{ $_.Line }}) -join "`n"
    }}
    Remove-Item -Path $msiLog -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $file -Force -ErrorAction SilentlyContinue
    Start-Service -Name 'RustDesk' -ErrorAction SilentlyContinue
    Write-Result $false "RustDesk MSI installer exited with code $exitCode." $logTail
    exit 1
}}
Remove-Item -Path $msiLog -Force -ErrorAction SilentlyContinue"#,
                    log = log_escaped
                )
            } else {
                r#"$p = Start-Process -FilePath $file -ArgumentList @('--silent-install') -Wait -PassThru
Start-Sleep -Seconds 2
$exitCode = $p.ExitCode
if ($exitCode -ne 0 -and $exitCode -ne 3010) {
    Remove-Item -Path $file -Force -ErrorAction SilentlyContinue
    Start-Service -Name 'RustDesk' -ErrorAction SilentlyContinue
    Write-Result $false "RustDesk installer exited with code $exitCode." $null
    exit 1
}"#.to_string()
            };
            let script = format!(
                r#"
$file = '{p}'
$sig = Get-AuthenticodeSignature -FilePath $file
if ($sig.Status -ne 'Valid') {{
    Remove-Item -Path $file -Force -ErrorAction SilentlyContinue
    Write-Result $false "Installer digital signature check failed ($($sig.Status)). Aborted." $null
    exit 1
}}
Stop-Service -Name 'RustDesk' -Force -ErrorAction SilentlyContinue
Get-Process -Name 'RustDesk' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 10; $i++) {{
    if (-not (Get-Process -Name 'RustDesk' -ErrorAction SilentlyContinue)) {{ break }}
    Start-Sleep -Milliseconds 500
}}
{install_cmd}
Remove-Item -Path $file -Force -ErrorAction SilentlyContinue
Start-Service -Name 'RustDesk' -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1
Write-Result $true 'Official RustDesk installed (signature verified).' "Signer: $($sig.SignerCertificate.Subject)"
"#,
                p = path_escaped,
                install_cmd = install_cmd
            );

            updater::emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "install-rd".to_string(),
                    filename: fname.clone(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: Some(100.0),
                    speed_bps: 0.0,
                    stage: "installing".to_string(),
                    message: None,
                },
            );

            let res = run_elevated_powershell(&script);
            updater::emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "install-rd".to_string(),
                    filename: fname,
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: if res.success { Some(100.0) } else { None },
                    speed_bps: 0.0,
                    stage: if res.success { "done" } else { "error" }.to_string(),
                    message: if res.success { None } else { Some(res.message.clone()) },
                },
            );
            return res;
        }
        Err(e) => e,
    };

    let script = r#"
$winget = Get-Command winget.exe -ErrorAction SilentlyContinue
if (-not $winget) {
    Write-Result $false 'Direct download failed and winget is not available.' $null
    exit 1
}
$installedCheck = & winget.exe list --id RustDesk.RustDesk -e --accept-source-agreements 2>&1 | Out-String
if ($LASTEXITCODE -eq 0 -and $installedCheck -match 'RustDesk\.RustDesk') {
    $out = & winget.exe upgrade --id RustDesk.RustDesk -e --accept-source-agreements --accept-package-agreements 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0 -and $out -notmatch 'No applicable update|already installed') {
        $out = & winget.exe install --id RustDesk.RustDesk -e --accept-source-agreements --accept-package-agreements 2>&1 | Out-String
    }
} else {
    $out = & winget.exe install --id RustDesk.RustDesk -e --accept-source-agreements --accept-package-agreements 2>&1 | Out-String
}
if ($LASTEXITCODE -ne 0 -and $out -notmatch 'already installed|No applicable update') {
    Write-Result $false 'RustDesk installation via winget failed.' $out
    exit 1
}
Write-Result $true 'Official RustDesk installation completed via winget.' $out
"#;
    let mut res = run_elevated_powershell(script);
    if !res.success {
        res.details = Some(match res.details {
            Some(d) if !d.is_empty() => format!("Direct download: {} | winget: {}", dl_err, d),
            _ => format!("Direct download: {}", dl_err),
        });
    }
    updater::emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-rd".to_string(),
            filename: "RustDesk".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: if res.success { Some(100.0) } else { None },
            speed_bps: 0.0,
            stage: if res.success { "done" } else { "error" }.to_string(),
            message: if res.success { None } else { Some(res.message.clone()) },
        },
    );
    res
}

pub fn deploy_rustdesk_config(opts: &RustDeskDeployOptions) -> ActionResult {
    if opts.direct_port == 0 {
        return ActionResult::err("Port must be between 1 and 65535.", None);
    }

    if let Some(ref pwd) = opts.permanent_password {
        if !pwd.is_empty() {
            if let Err(e) = rustdesk_toml::validate_permanent_password(pwd) {
                return ActionResult::err(e, None);
            }
        }
    }

    let exe_path = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => return ActionResult::err("Failed to resolve executable path.", Some(e.to_string())),
    };

    let stamp = format!(
        "{}_{}",
        std::process::id(),
        Local::now().format("%Y%m%d%H%M%S%3f")
    );
    let opts_path = std::env::temp_dir().join(format!("rdts_opts_{}.json", stamp));
    let opts_json = match serde_json::to_string_pretty(opts) {
        Ok(j) => j,
        Err(e) => return ActionResult::err("Failed to serialize options.", Some(e.to_string())),
    };
    if let Err(e) = fs::write(&opts_path, opts_json.as_bytes()) {
        return ActionResult::err("Failed to write temporary options file.", Some(e.to_string()));
    }

    let user_toml = user_rustdesk_toml_path()
        .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Roaming\RustDesk\config\RustDesk2.toml"));
    let svc_toml = service_rustdesk_toml_path();

    let rd_bin = find_rustdesk_binary().unwrap_or_default();

    let script = format!(
        r#"
$exe = '{exe}'
$rdBin = '{rd_bin}'
$optsFile = '{opts_file}'
$userToml = '{user_toml}'
$svcToml = '{svc_toml}'
$tsStamp = Get-Date -Format 'yyyyMMdd-HHmmss'

$targets = @($userToml, $svcToml) | Select-Object -Unique
foreach ($target in $targets) {{
    $parent = Split-Path -Parent $target
    if (-not (Test-Path $parent)) {{ New-Item -ItemType Directory -Force $parent | Out-Null }}
    if (Test-Path $target) {{
        Copy-Item -Path $target -Destination "$target.bak_$tsStamp" -Force
    }}
    $p = Start-Process -FilePath $exe -ArgumentList @('--apply-toml', $target, $optsFile) -Wait -PassThru -NoNewWindow
    if ($p.ExitCode -ne 0) {{
        throw "Failed to patch $target (exit $($p.ExitCode))"
    }}
}}

$fwDetails = @()
$optsObj = Get-Content -Path $optsFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($optsObj.permanentPassword -and $optsObj.permanentPassword.Length -gt 0) {{
    if ($rdBin -and (Test-Path $rdBin)) {{
        $pwArg = $optsObj.permanentPassword
        $pwProc = Start-Process -FilePath $rdBin -ArgumentList @('--password', $pwArg) -Wait -PassThru -WindowStyle Hidden
        if ($pwProc.ExitCode -eq 0) {{
            $fwDetails += 'Permanent password updated.'
        }} else {{
            Write-Result $false "Failed to set RustDesk permanent password (exit $($pwProc.ExitCode)). Ensure password meets complexity rules." $null
            exit 1
        }}
    }} else {{
        Write-Result $false 'RustDesk binary not found; cannot set permanent password.' $null
        exit 1
    }}
}}

if ({apply_fw}) {{
    $tailscaleCidrs = @('100.64.0.0/10', 'fd7a:115c:a1e0::/48')
    Get-NetFirewallRule -DisplayName '{fw_tcp}', '{fw_udp}' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName '{fw_tcp}' -Direction Inbound -Action Allow -Protocol TCP -LocalPort {port} -RemoteAddress $tailscaleCidrs -Profile Any | Out-Null
    New-NetFirewallRule -DisplayName '{fw_udp}' -Direction Inbound -Action Allow -Protocol UDP -LocalPort {port} -RemoteAddress $tailscaleCidrs -Profile Any | Out-Null
    $fwDetails += "Created Tailscale-only firewall rules on port {port}."
}}

if ({disable_broad}) {{
    $disabledCount = 0
    $appFilters = Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object {{ $_.Program -like '*RustDesk.exe' }}
    foreach ($f in $appFilters) {{
        $rules = Get-NetFirewallRule -AssociatedNetFirewallApplicationFilter $f -ErrorAction SilentlyContinue |
            Where-Object {{ $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and $_.DisplayName -notlike 'RustDeskTailscale*' }}
        foreach ($r in $rules) {{
            $addr = ($r | Get-NetFirewallAddressFilter -ErrorAction SilentlyContinue | Select-Object -First 1).RemoteAddress
            if (-not $addr -or $addr -contains 'Any' -or $addr -contains '*') {{
                Disable-NetFirewallRule -Name $r.Name -ErrorAction SilentlyContinue
                $disabledCount++
            }}
        }}
    }}
    $fwDetails += "Disabled $disabledCount broad RustDesk inbound rule(s)."
}}

$vddInf = '{vdd_inf}'
if ($vddInf -and (Test-Path -LiteralPath $vddInf)) {{
    $vddOut = & pnputil.exe /add-driver $vddInf /install 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 259 -or $LASTEXITCODE -eq 3010) {{
        $fwDetails += 'Virtual display driver installed.'
    }}
}}

$svc = Get-Service -Name 'RustDesk' -ErrorAction SilentlyContinue
if ($svc) {{
    Restart-Service -Name 'RustDesk' -Force
    Start-Sleep -Milliseconds 600
    $fwDetails += 'Restarted RustDesk service.'
}} else {{
    $fwDetails += 'RustDesk service not found; skipped restart.'
}}

Write-Result $true 'RustDesk configuration deployed successfully.' ($fwDetails -join ' ')
"#,
        exe = exe_path.to_string_lossy().replace('\'', "''"),
        rd_bin = rd_bin.replace('\'', "''"),
        opts_file = opts_path.to_string_lossy().replace('\'', "''"),
        user_toml = user_toml.to_string_lossy().replace('\'', "''"),
        svc_toml = svc_toml.to_string_lossy().replace('\'', "''"),
        apply_fw = if opts.apply_tailscale_firewall { "$true" } else { "$false" },
        disable_broad = if opts.disable_broad_firewall_rules { "$true" } else { "$false" },
        fw_tcp = FW_RULE_TCP,
        fw_udp = FW_RULE_UDP,
        port = opts.direct_port,
        vdd_inf = if opts.enable_privacy_mode == Some(true)
            && opts.privacy_mode_impl.as_deref() == Some("privacy_mode_impl_virtual_display")
            && !is_virtual_display_driver_installed()
        {
            find_virtual_display_inf(if rd_bin.is_empty() { None } else { Some(&rd_bin) })
                .map(|p| p.to_string_lossy().replace('\'', "''"))
                .unwrap_or_default()
        } else {
            String::new()
        },
    );

    let res = run_elevated_powershell(&script);
    let _ = fs::remove_file(&opts_path);
    res
}

pub fn restart_rustdesk_service() -> ActionResult {
    let script = r#"
$svc = Get-Service -Name 'RustDesk' -ErrorAction SilentlyContinue
if (-not $svc) {
    Write-Result $false 'RustDesk Windows service is not installed.' $null
    exit 1
}
Restart-Service -Name 'RustDesk' -Force
Write-Result $true 'RustDesk service restarted.' $null
"#;
    run_elevated_powershell(script)
}

pub fn reset_stuck_privacy_screen() -> ActionResult {
    let script = r#"
Stop-Process -Name 'RuntimeBroker_rustdesk' -Force -ErrorAction SilentlyContinue
try {
    Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool BlockInput(bool fBlockIt);' -Name 'WinInputReset' -Namespace 'RdtsRescue' -ErrorAction SilentlyContinue
    [void][RdtsRescue.WinInputReset]::BlockInput($false)
} catch {}
$svc = Get-Service -Name 'RustDesk' -ErrorAction SilentlyContinue
if ($svc) {
    Restart-Service -Name 'RustDesk' -Force
}
Write-Result $true 'Stopped stuck privacy overlay and restarted RustDesk service.' $null
"#;
    run_elevated_powershell(script)
}

pub fn connect_rustdesk_target(target: &str) -> ActionResult {
    let Some(bin) = find_rustdesk_binary() else {
        return ActionResult::err(
            "RustDesk is not installed.",
            Some("Install RustDesk via Setup Wizard first.".to_string()),
        );
    };
    let mut cmd = Command::new(&bin);
    cmd.args(["--connect", target]);
    match cmd.spawn() {
        Ok(_) => ActionResult::ok(format!("Launched RustDesk to {}", target), None),
        Err(e) => ActionResult::err("Failed to launch RustDesk.", Some(e.to_string())),
    }
}

pub fn connect_rustdesk_file_transfer(target: &str) -> ActionResult {
    let Some(bin) = find_rustdesk_binary() else {
        return ActionResult::err(
            "RustDesk is not installed.",
            Some("Install RustDesk via Setup Wizard first.".to_string()),
        );
    };
    let mut cmd = Command::new(&bin);
    cmd.args(["--file-transfer", target]);
    match cmd.spawn() {
        Ok(_) => ActionResult::ok(format!("Launched RustDesk file transfer to {}", target), None),
        Err(e) => ActionResult::err(
            "Failed to launch RustDesk file transfer.",
            Some(e.to_string()),
        ),
    }
}

pub fn connect_rdp_target(
    ip: &str,
    port: u16,
    cred: Option<(&str, &str)>,
    quality: &str,
) -> ActionResult {
    let host = ip.trim();
    let target = format!("{}:{}", host, port);
    let user_opt = cred.map(|(u, _)| u).filter(|u| !u.trim().is_empty());
    if let Some((user, pass)) = cred {
        if !user.trim().is_empty() && !pass.is_empty() {
            let mut cmdkey = Command::new("cmdkey.exe");
            cmdkey.args([
                &format!("/generic:TERMSRV/{}", host),
                &format!("/user:{}", user.trim()),
                &format!("/pass:{}", pass),
            ]);
            configure_hidden_command(&mut cmdkey);
            let _ = cmdkey.output();
        }
    }
    let spawn_res = match super::write_temp_rdp_file(host, port, user_opt, quality) {
        Ok(rdp_path) => Command::new("mstsc.exe").arg(rdp_path).spawn(),
        Err(_) => Command::new("mstsc.exe")
            .arg(format!("/v:{}", target))
            .spawn(),
    };
    match spawn_res {
        Ok(_) => ActionResult::ok(format!("Launched RDP to {}", target), None),
        Err(e) => ActionResult::err("Failed to launch mstsc.exe.", Some(e.to_string())),
    }
}

pub fn get_openssh_status() -> OpenSshStatus {
    let mut cmd = Command::new("sc");
    cmd.args(["query", "sshd"]);
    configure_hidden_command(&mut cmd);
    let (installed, running) = match cmd.output() {
        Ok(o) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout);
            (true, text.contains("RUNNING"))
        }
        _ => (
            Path::new(r"C:\Windows\System32\OpenSSH\sshd.exe").exists(),
            false,
        ),
    };
    let details = if running {
        "OpenSSH Server (sshd) is running on port 22.".to_string()
    } else if installed {
        "OpenSSH Server is installed but stopped.".to_string()
    } else {
        "OpenSSH Server is not installed.".to_string()
    };
    OpenSshStatus {
        supported: true,
        installed,
        running,
        port: 22,
        details,
    }
}

pub fn install_openssh_server(tailscale_only_fw: bool) -> ActionResult {
    let script = format!(
        r#"
$cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' -ErrorAction SilentlyContinue
if ($cap -and $cap.State -ne 'Installed') {{
    Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null
}}
Set-Service -Name sshd -StartupType Automatic
Start-Service sshd
if ({ts_fw}) {{
    $tailscaleCidrs = @('100.64.0.0/10', 'fd7a:115c:a1e0::/48')
    Get-NetFirewallRule -DisplayName 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue | Disable-NetFirewallRule -ErrorAction SilentlyContinue
    Get-NetFirewallRule -DisplayName 'RustDeskTailscale - OpenSSH (Tailscale Only)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'RustDeskTailscale - OpenSSH (Tailscale Only)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -RemoteAddress $tailscaleCidrs -Profile Any | Out-Null
}}
Write-Result $true 'OpenSSH Server is enabled and running.' $null
"#,
        ts_fw = if tailscale_only_fw { "$true" } else { "$false" }
    );
    run_elevated_powershell(&script)
}

pub fn get_rdp_server_status() -> RdpServerStatus {
    let ps = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ts = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
$rdp = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp'
$svc = Get-Service -Name TermService
$ed = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
$port = if ($rdp -and $rdp.PortNumber) { [int]$rdp.PortNumber } else { 3389 }
$denied = if ($ts -and $null -ne $ts.fDenyTSConnections) { [int]$ts.fDenyTSConnections } else { 1 }
$isHome = ($ed -match '^Core')
$listening = (@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).Count -gt 0)
[pscustomobject]@{
    supported = (-not $isHome)
    installed = ($null -ne $svc)
    running = ($svc -and $svc.Status -eq 'Running' -and $denied -eq 0 -and $listening)
    listening = $listening
    port = $port
    edition = "$ed"
    denied = $denied
} | ConvertTo-Json -Compress
"#;
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps]);
    configure_hidden_command(&mut cmd);
    if let Ok(out) = cmd.output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                let supported = v.get("supported").and_then(|x| x.as_bool()).unwrap_or(true);
                let installed = v.get("installed").and_then(|x| x.as_bool()).unwrap_or(false);
                let running = v.get("running").and_then(|x| x.as_bool()).unwrap_or(false);
                let listening = v.get("listening").and_then(|x| x.as_bool()).unwrap_or(false);
                let denied = v.get("denied").and_then(|x| x.as_u64()).unwrap_or(1);
                let port = v.get("port").and_then(|x| x.as_u64()).unwrap_or(3389) as u16;
                let ed = v.get("edition").and_then(|x| x.as_str()).unwrap_or("");
                let details = if !supported {
                    format!("Windows {} does not support hosting native RDP.", ed)
                } else if running {
                    format!("Remote Desktop (TermService) is listening on port {}.", port)
                } else if denied == 0 && !listening {
                    format!("Remote Desktop is enabled, but port {} is not listening yet. Click Enable to restart TermService.", port)
                } else {
                    format!("Remote Desktop is disabled (port {}).", port)
                };
                return RdpServerStatus {
                    supported,
                    installed,
                    running,
                    port,
                    details,
                };
            }
        }
    }
    RdpServerStatus {
        supported: true,
        installed: false,
        running: false,
        port: 3389,
        details: "Could not inspect Windows Remote Desktop status.".to_string(),
    }
}

pub fn install_rdp_server(tailscale_only_fw: bool) -> ActionResult {
    let script = format!(
        r#"
$ed = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue).EditionID
if ($ed -match '^Core') {{
    Write-Result $false "Windows Home ($ed) does not support hosting native RDP." $null
    exit 1
}}
$rdp = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' -ErrorAction SilentlyContinue
$port = if ($rdp -and $rdp.PortNumber) {{ [int]$rdp.PortNumber }} else {{ 3389 }}
Set-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' -Name 'fDenyTSConnections' -Value 0
$wmi = Get-CimInstance -Namespace root\cimv2\TerminalServices -ClassName Win32_TerminalServiceSetting -ErrorAction SilentlyContinue
if ($wmi) {{
    Invoke-CimMethod -InputObject $wmi -MethodName SetAllowTSConnections -Arguments @{{ AllowTSConnections = 1; ModifyFirewallException = 0 }} -ErrorAction SilentlyContinue | Out-Null
}}
Set-Service -Name TermService -StartupType Automatic
try {{
    Restart-Service -Name TermService -Force -ErrorAction Stop
}} catch {{
    Start-Service -Name TermService -ErrorAction SilentlyContinue
}}
if ({ts_fw}) {{
    $tailscaleCidrs = @('100.64.0.0/10', 'fd7a:115c:a1e0::/48')
    Get-NetFirewallRule -DisplayGroup 'Remote Desktop' -ErrorAction SilentlyContinue | Disable-NetFirewallRule -ErrorAction SilentlyContinue
    Get-NetFirewallRule -DisplayName 'RemoteDesktop-UserMode-In-TCP', 'RemoteDesktop-UserMode-In-UDP' -ErrorAction SilentlyContinue | Disable-NetFirewallRule -ErrorAction SilentlyContinue
    Get-NetFirewallRule -DisplayName 'RustDeskTailscale - RDP (Tailscale Only)', 'RustDeskTailscale - RDP UDP (Tailscale Only)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'RustDeskTailscale - RDP (Tailscale Only)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -RemoteAddress $tailscaleCidrs -Profile Any | Out-Null
    New-NetFirewallRule -DisplayName 'RustDeskTailscale - RDP UDP (Tailscale Only)' -Direction Inbound -Action Allow -Protocol UDP -LocalPort $port -RemoteAddress $tailscaleCidrs -Profile Any | Out-Null
}}
$listening = $false
for ($i = 0; $i -lt 6; $i++) {{
    if (@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).Count -gt 0) {{
        $listening = $true
        break
    }}
    Start-Sleep -Milliseconds 500
}}
if ($listening) {{
    Write-Result $true "Remote Desktop enabled and listening on port $port." $null
}} else {{
    Write-Result $false "Remote Desktop configured, but port $port is not listening yet. Try restarting Windows or checking TermService." $null
}}
"#,
        ts_fw = if tailscale_only_fw { "$true" } else { "$false" }
    );
    run_elevated_powershell(&script)
}

pub fn open_rustdesk_app() -> ActionResult {
    let Some(bin) = find_rustdesk_binary() else {
        return ActionResult::err("RustDesk is not installed.", None);
    };
    match Command::new(&bin).spawn() {
        Ok(_) => ActionResult::ok("Opened RustDesk.", None),
        Err(e) => ActionResult::err("Failed to open RustDesk.", Some(e.to_string())),
    }
}

pub fn open_power_settings() -> ActionResult {
    let mut cmd = Command::new("cmd.exe");
    cmd.args(["/C", "start", "", "ms-settings:powersleep"]);
    configure_hidden_command(&mut cmd);
    match cmd.spawn() {
        Ok(_) => ActionResult::ok("Opened Windows Power & Sleep Settings.", None),
        Err(e) => ActionResult::err("Failed to open Power Settings.", Some(e.to_string())),
    }
}

pub fn open_folder(path: &Path) -> ActionResult {
    if let Err(e) = fs::create_dir_all(path) {
        return ActionResult::err("Failed to create directory.", Some(e.to_string()));
    }
    match Command::new("explorer.exe").arg(path).spawn() {
        Ok(_) => ActionResult::ok("Opened folder.", None),
        Err(e) => ActionResult::err("Failed to open Explorer.", Some(e.to_string())),
    }
}

pub fn is_system_tray_available() -> bool {
    true
}

pub fn current_os_username() -> String {
    let mut cmd = Command::new("whoami");
    configure_hidden_command(&mut cmd);
    if let Ok(out) = cmd.output() {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if let Some(name) = raw.rsplit('\\').next() {
                if !name.trim().is_empty() {
                    return name.trim().to_string();
                }
            }
        }
    }
    std::env::var("USERNAME")
        .unwrap_or_default()
        .trim()
        .to_string()
}

pub fn list_system_users() -> Vec<String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-Command",
        "Get-LocalUser | Where-Object { $_.Enabled } | Select-Object -ExpandProperty Name",
    ]);
    configure_hidden_command(&mut cmd);
    let mut users = Vec::new();
    if let Ok(out) = cmd.output() {
        if out.status.success() {
            for line in String::from_utf8_lossy(&out.stdout).lines() {
                let u = line.trim();
                if !u.is_empty() && !users.iter().any(|x: &String| x.eq_ignore_ascii_case(u)) {
                    users.push(u.to_string());
                }
            }
        }
    }
    users.sort();
    users
}

pub fn show_access_denied_dialog(user: &str) {
    let escaped = user.replace('\'', "''");
    let script = format!(
        "Add-Type -AssemblyName System.Windows.Forms; \
         [System.Windows.Forms.MessageBox]::Show(\
           'OS user \"{u}\" is not authorized to launch RustDeskTailscale. Ask an administrator to add this account to the whitelist.', \
           'RustDeskTailscale', 'OK', 'Error') | Out-Null",
        u = escaped
    );
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-STA", "-Command", &script]);
    configure_hidden_command(&mut cmd);
    let _ = cmd.status();
}

pub fn apply_user_access_policy(policy: &UserAccessPolicy) -> ActionResult {
    let policy_json = serde_json::to_string_pretty(policy).unwrap_or_else(|_| "{}".to_string());
    let policy_escaped = policy_json.replace('\'', "''");
    let exe_dir_str = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_string_lossy().to_string()))
        .unwrap_or_default()
        .replace('\'', "''");
    let users_ps = policy
        .allowed_users
        .iter()
        .map(|u| format!("'{}'", u.replace('\'', "''")))
        .collect::<Vec<_>>()
        .join(", ");
    let enabled_ps = if policy.enabled { "$true" } else { "$false" };
    let restrict_sc_ps = if policy.restrict_shortcuts { "$true" } else { "$false" };

    let script = format!(
        r#"$policyDir = 'C:\ProgramData\RustDeskTailscale'
$policyPath = Join-Path $policyDir 'allowed-users.json'
New-Item -ItemType Directory -Force -Path $policyDir | Out-Null
$policyJson = @'
{policy_json}
'@
[System.IO.File]::WriteAllText($policyPath, $policyJson, [System.Text.UTF8Encoding]::new($false))
icacls $policyDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "Users:(OI)(CI)RX" | Out-Null

$enabled = {enabled}
$restrictSc = {restrict_sc}
$allowed = @({users})
$exeDir = '{exe_dir}'
$isProgramFiles = $exeDir -and ($exeDir.ToLower().Contains('\program files'))

if ($isProgramFiles -and (Test-Path -LiteralPath $exeDir)) {{
    if ($enabled) {{
        $args = @($exeDir, '/inheritance:r', '/grant:r', 'SYSTEM:(OI)(CI)F', 'Administrators:(OI)(CI)F')
        foreach ($u in $allowed) {{ $args += "$($u):(OI)(CI)RX" }}
        & icacls @args | Out-Null
    }} else {{
        & icacls $exeDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' 'Users:(OI)(CI)RX' | Out-Null
    }}
}}

$shortcuts = @()
$shortcuts += Get-ChildItem -Path 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs' -Filter 'RustDeskTailscale*' -ErrorAction SilentlyContinue
$shortcuts += Get-ChildItem -Path 'C:\Users\Public\Desktop' -Filter 'RustDeskTailscale*.lnk' -ErrorAction SilentlyContinue
foreach ($sc in $shortcuts) {{
    if ($enabled -and $restrictSc) {{
        $args = @($sc.FullName, '/inheritance:r', '/grant:r', 'SYSTEM:F', 'Administrators:F')
        foreach ($u in $allowed) {{ $args += "$($u):R" }}
        & icacls @args | Out-Null
    }} else {{
        & icacls $sc.FullName /inheritance:r /grant:r 'SYSTEM:F' 'Administrators:F' 'Users:R' | Out-Null
    }}
}}
Write-Result $true $(if ($enabled) {{ 'User access restriction applied.' }} else {{ 'User access restriction disabled.' }}) $null"#,
        policy_json = policy_escaped,
        enabled = enabled_ps,
        restrict_sc = restrict_sc_ps,
        users = users_ps,
        exe_dir = exe_dir_str
    );

    run_elevated_powershell(&script)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sc_qc_binary_paths() {
        let quoted = "        BINARY_PATH_NAME   : \"D:\\Apps\\RustDesk\\RustDesk.exe\" --service\n";
        assert_eq!(
            parse_sc_qc_binary_path(quoted).as_deref(),
            Some("D:\\Apps\\RustDesk\\RustDesk.exe")
        );
        let unquoted = "        BINARY_PATH_NAME   : C:\\RustDesk\\rustdesk.exe --service\n";
        assert_eq!(
            parse_sc_qc_binary_path(unquoted).as_deref(),
            Some("C:\\RustDesk\\rustdesk.exe")
        );
    }

    #[cfg(target_pointer_width = "64")]
    #[test]
    fn shellexecuteinfow_has_expected_x64_size() {
        assert_eq!(std::mem::size_of::<SHELLEXECUTEINFOW>(), 112);
    }

    #[test]
    fn parses_powercfg_ac_minutes_english_and_localized() {
        let en = "\
Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)
  Subgroup GUID: 238c9fa8-0aad-41ed-83f4-97be242c8f20  (Sleep)
    Power Setting GUID: 29f6c1db-86da-48c5-9fdb-f2b67b1f44da  (Sleep after)
      Minimum Possible Setting: 0x00000000
      Maximum Possible Setting: 0xffffffff
      Possible Settings increment: 0x00000001
    Current AC Power Setting Index: 0x00000708
    Current DC Power Setting Index: 0x00000258
";
        assert_eq!(parse_powercfg_ac_minutes_from_output(en), Some(30));

        // Localized / garbled non-UTF-8 output without the token "AC"
        let zh_like = "\
???? GUID: 381b4222-f694-41f0-9685-ff5bb260df2e
  ??? GUID: 238c9fa8-0aad-41ed-83f4-97be242c8f20
      ??????: 0x00000000
      ??????: 0xffffffff
      ??????: 0x00000001
    ?????????: 0x00000384
    ?????????: 0x0000012c
";
        assert_eq!(parse_powercfg_ac_minutes_from_output(zh_like), Some(15));

        let zh_zero = "\
      ??????: 0x00000000
      ??????: 0xffffffff
      ??????: 0x00000001
    ?????????: 0x00000000
    ?????????: 0x00000384
";
        assert_eq!(parse_powercfg_ac_minutes_from_output(zh_zero), Some(0));
    }

    #[test]
    fn parses_sc_start_modes_accurately() {
        let auto = "        START_TYPE         : 2   AUTO_START\n";
        assert_eq!(parse_sc_start_mode(auto, None), "Auto");
        assert_eq!(parse_sc_start_mode(auto, Some("    DelayedAutostart    REG_DWORD    0x1")), "DelayedAuto");
        assert_eq!(parse_sc_start_mode(auto, Some("    DelayedAutostart    REG_DWORD    0x0")), "Auto");
        let delayed = "        START_TYPE         : 2   AUTO_START  (DELAYED)\n";
        assert_eq!(parse_sc_start_mode(delayed, None), "DelayedAuto");
        let manual = "        START_TYPE         : 3   DEMAND_START\n";
        assert_eq!(parse_sc_start_mode(manual, None), "Manual");
        let disabled = "        START_TYPE         : 4   DISABLED\n";
        assert_eq!(parse_sc_start_mode(disabled, None), "Disabled");
        assert_eq!(parse_sc_start_mode("unexpected", None), "Unknown");
    }
}
