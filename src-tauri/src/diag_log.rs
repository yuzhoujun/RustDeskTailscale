use crate::config;
use crate::models::{
    AppConfig, DetectedProxyClient, DiagPeerLinkInput, FirewallStatus, NetcheckReport,
    OpenSshStatus, PowerHealthStatus, RdpServerStatus, RuntimeInfo, RustDeskStatus,
    TailscaleStatus,
};
use chrono::Utc;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const MAX_MEMORY_ENTRIES: usize = 200;
const MAX_LOG_FILE_BYTES: u64 = 512 * 1024;
const KEEP_LOG_FILE_BYTES: usize = 256 * 1024;
const SEED_LINES_FROM_FILE: usize = 60;
const MAX_MESSAGE_CHARS: usize = 400;

#[derive(Debug, Clone)]
pub struct DiagLogEntry {
    pub timestamp: String,
    pub level: String,
    pub category: String,
    pub message: String,
}

impl DiagLogEntry {
    fn format_line(&self) -> String {
        format!(
            "[{}] [{}] [{}] {}",
            self.timestamp, self.level, self.category, self.message
        )
    }

    fn parse_line(line: &str) -> Option<Self> {
        let s = line.trim();
        if !s.starts_with('[') {
            return None;
        }
        let ts_end = s.find("] [")?;
        let timestamp = s[1..ts_end].to_string();
        let rest = &s[ts_end + 3..];
        let lvl_end = rest.find("] [")?;
        let level = rest[..lvl_end].to_string();
        let rest = &rest[lvl_end + 3..];
        let cat_end = rest.find("] ")?;
        let category = rest[..cat_end].to_string();
        let message = rest[cat_end + 2..].to_string();
        Some(Self {
            timestamp,
            level,
            category,
            message,
        })
    }
}

static LOG_BUFFER: OnceLock<Mutex<VecDeque<DiagLogEntry>>> = OnceLock::new();
static LOG_FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub fn log_file_path() -> PathBuf {
    config::app_config_dir().join("diag.log")
}

fn buffer() -> &'static Mutex<VecDeque<DiagLogEntry>> {
    LOG_BUFFER.get_or_init(|| {
        let mut deque = VecDeque::with_capacity(MAX_MEMORY_ENTRIES);
        let path = log_file_path();
        if let Ok(raw) = fs::read_to_string(path) {
            let lines: Vec<&str> = raw.lines().collect();
            let start = lines.len().saturating_sub(SEED_LINES_FROM_FILE);
            for line in &lines[start..] {
                if let Some(entry) = DiagLogEntry::parse_line(line) {
                    deque.push_back(entry);
                }
            }
        }
        Mutex::new(deque)
    })
}

fn file_lock() -> &'static Mutex<()> {
    LOG_FILE_LOCK.get_or_init(|| Mutex::new(()))
}

/// Mask inline secret assignments (`password=`, `passphrase=`, `secret=`, `token=`, `key=`)
/// case-insensitively up to the next whitespace, quote, comma, or semicolon.
pub fn scrub_secrets(input: &str) -> String {
    const KEYS: [&str; 5] = ["password=", "passphrase=", "secret=", "token=", "key="];
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let lower_bytes = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        let mut matched_len = None;
        for kw in KEYS {
            if i + kw.len() <= lower_bytes.len() && &lower_bytes[i..i + kw.len()] == kw.as_bytes() {
                // Ensure we are at a token boundary (start of string or non-alphanumeric char)
                let prev_ok = if i == 0 {
                    true
                } else {
                    let prev = lower_bytes[i - 1];
                    !prev.is_ascii_alphanumeric() && prev != b'_' && prev != b'-'
                };
                if prev_ok {
                    matched_len = Some(kw.len());
                    break;
                }
            }
        }

        if let Some(klen) = matched_len {
            out.push_str(&input[i..i + klen]);
            let mut j = i + klen;
            // Handle optional surrounding quote
            if j < bytes.len() && (bytes[j] == b'"' || bytes[j] == b'\'') {
                let quote = bytes[j];
                out.push(quote as char);
                j += 1;
                while j < bytes.len() && bytes[j] != quote {
                    j += 1;
                }
                out.push_str("[REDACTED]");
                if j < bytes.len() && bytes[j] == quote {
                    out.push(quote as char);
                    j += 1;
                }
                i = j;
                continue;
            }
            while j < bytes.len() {
                let b = bytes[j];
                if b.is_ascii_whitespace()
                    || b == b'"'
                    || b == b'\''
                    || b == b','
                    || b == b';'
                    || b == b'&'
                    || b == b')'
                {
                    break;
                }
                j += 1;
            }
            out.push_str("[REDACTED]");
            i = j;
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }

    out
}

fn clean_log_message(msg: &str) -> String {
    let single_line = msg
        .chars()
        .map(|c| if c == '\r' || c == '\n' || c == '\t' { ' ' } else { c })
        .collect::<String>();
    let scrubbed = scrub_secrets(single_line.trim());
    if scrubbed.chars().count() > MAX_MESSAGE_CHARS {
        let mut truncated: String = scrubbed.chars().take(MAX_MESSAGE_CHARS).collect();
        truncated.push_str("...");
        truncated
    } else {
        scrubbed
    }
}

fn append_to_file(line: &str) {
    let Ok(_guard) = file_lock().lock() else {
        return;
    };
    let path = log_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > MAX_LOG_FILE_BYTES {
            if let Ok(bytes) = fs::read(&path) {
                let cut = bytes.len().saturating_sub(KEEP_LOG_FILE_BYTES);
                let aligned = bytes[cut..]
                    .iter()
                    .position(|&b| b == b'\n')
                    .map(|p| cut + p + 1)
                    .unwrap_or(cut);
                let _ = fs::write(&path, &bytes[aligned..]);
            }
        }
    }

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{}", line);
    }
}

pub fn record(level: &str, category: &str, message: &str) {
    let entry = DiagLogEntry {
        timestamp: Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        level: level.to_ascii_uppercase(),
        category: category.trim().to_string(),
        message: clean_log_message(message),
    };
    let line = entry.format_line();
    if let Ok(mut deque) = buffer().lock() {
        if deque.len() >= MAX_MEMORY_ENTRIES {
            deque.pop_front();
        }
        deque.push_back(entry);
    }
    append_to_file(&line);
}

pub fn info(category: &str, message: impl AsRef<str>) {
    record("INFO", category, message.as_ref());
}

pub fn warn(category: &str, message: impl AsRef<str>) {
    record("WARN", category, message.as_ref());
}

pub fn error(category: &str, message: impl AsRef<str>) {
    record("ERROR", category, message.as_ref());
}

pub fn recent_entries(limit: usize) -> Vec<DiagLogEntry> {
    let Ok(deque) = buffer().lock() else {
        return Vec::new();
    };
    let len = deque.len();
    let start = len.saturating_sub(limit);
    deque.iter().skip(start).cloned().collect()
}

pub struct Sanitizer {
    host_map: HashMap<String, String>,
    next_peer_idx: usize,
    ts_v4_map: HashMap<String, String>,
    next_ts_v4_idx: u8,
    ts_v6_map: HashMap<String, String>,
    next_ts_v6_idx: usize,
    pub_v4_map: HashMap<String, String>,
    next_pub_v4_idx: usize,
    pub_v6_map: HashMap<String, String>,
    next_pub_v6_idx: usize,
    user_names: HashSet<String>,
    self_hosted_addrs: HashSet<String>,
}

impl Default for Sanitizer {
    fn default() -> Self {
        Self::new()
    }
}

impl Sanitizer {
    pub fn new() -> Self {
        let mut s = Self {
            host_map: HashMap::new(),
            next_peer_idx: 1,
            ts_v4_map: HashMap::new(),
            next_ts_v4_idx: 10,
            ts_v6_map: HashMap::new(),
            next_ts_v6_idx: 10,
            pub_v4_map: HashMap::new(),
            next_pub_v4_idx: 1,
            pub_v6_map: HashMap::new(),
            next_pub_v6_idx: 1,
            user_names: HashSet::new(),
            self_hosted_addrs: HashSet::new(),
        };

        for env_key in ["USERNAME", "USER", "LOGNAME"] {
            if let Ok(val) = std::env::var(env_key) {
                s.register_username(&val);
            }
        }
        if let Some(home) = dirs::home_dir() {
            if let Some(leaf) = home.file_name().and_then(|n| n.to_str()) {
                s.register_username(leaf);
            }
        }
        for env_key in ["COMPUTERNAME", "HOSTNAME"] {
            if let Ok(val) = std::env::var(env_key) {
                s.register_self_host(&val);
            }
        }
        s
    }

    pub fn register_self_host(&mut self, host: &str) {
        let trimmed = host.trim();
        if trimmed.len() < 2 {
            return;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower == "localhost" || lower == "self-node" {
            return;
        }
        self.host_map.insert(lower, "self-node".to_string());
    }

    pub fn register_peer_host(&mut self, host: &str) -> String {
        let trimmed = host.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        let lower = trimmed.to_ascii_lowercase();
        if let Some(existing) = self.host_map.get(&lower) {
            return existing.clone();
        }
        let label = format!("peer-{}", self.next_peer_idx);
        self.next_peer_idx += 1;
        self.host_map.insert(lower, label.clone());
        label
    }

    pub fn register_username(&mut self, user: &str) {
        let trimmed = user.trim();
        if trimmed.len() < 3 {
            return;
        }
        let lower = trimmed.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "root" | "admin" | "administrator" | "user" | "users" | "home" | "system" | "public"
        ) {
            return;
        }
        self.user_names.insert(lower);
    }

    pub fn register_self_hosted_addr(&mut self, addr: &str) {
        let trimmed = addr.trim();
        if trimmed.len() < 3 {
            return;
        }
        let lower = trimmed.to_ascii_lowercase();
        self.self_hosted_addrs.insert(lower.clone());
        if let Some((host, _)) = lower.rsplit_once(':') {
            if !host.is_empty() && !host.contains(':') {
                self.self_hosted_addrs.insert(host.to_string());
            }
        }
    }

    pub fn sanitize_host(&mut self, host: &str) -> String {
        let trimmed = host.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        let lower = trimmed.to_ascii_lowercase();
        if let Some(mapped) = self.host_map.get(&lower) {
            return mapped.clone();
        }
        self.register_peer_host(trimmed)
    }

    pub fn sanitize_ip(&mut self, ip: &str) -> String {
        let trimmed = ip.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        if let Ok(v4) = trimmed.parse::<Ipv4Addr>() {
            return self.map_ipv4(v4);
        }
        if let Ok(v6) = trimmed.parse::<Ipv6Addr>() {
            return self.map_ipv6(trimmed, v6);
        }
        self.sanitize_text(trimmed)
    }

    fn map_ipv4(&mut self, ip: Ipv4Addr) -> String {
        let key = ip.to_string();
        let o = ip.octets();
        // Keep loopback / unspecified / RFC 1918 private LAN addresses recognizable
        if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() {
            return key;
        }
        if o[0] == 100 && (64..=127).contains(&o[1]) {
            if let Some(existing) = self.ts_v4_map.get(&key) {
                return existing.clone();
            }
            let idx = self.next_ts_v4_idx;
            self.next_ts_v4_idx = self.next_ts_v4_idx.wrapping_add(1);
            let mapped = format!("100.64.0.{}", idx);
            self.ts_v4_map.insert(key, mapped.clone());
            return mapped;
        }
        if ip.is_private() {
            return key;
        }
        if let Some(existing) = self.pub_v4_map.get(&key) {
            return existing.clone();
        }
        let idx = self.next_pub_v4_idx;
        self.next_pub_v4_idx += 1;
        let mapped = format!("[PUBLIC_IP_{}]", idx);
        self.pub_v4_map.insert(key, mapped.clone());
        mapped
    }

    fn map_ipv6(&mut self, raw: &str, ip: Ipv6Addr) -> String {
        if ip.is_loopback() || ip.is_unspecified() {
            return raw.to_string();
        }
        let segs = ip.segments();
        // Link-local fe80::/10
        if (segs[0] & 0xffc0) == 0xfe80 {
            return raw.to_string();
        }
        let key = ip.to_string();
        if segs[0] == 0xfd7a && segs[1] == 0x115c && segs[2] == 0xa1e0 {
            if let Some(existing) = self.ts_v6_map.get(&key) {
                return existing.clone();
            }
            let idx = self.next_ts_v6_idx;
            self.next_ts_v6_idx += 1;
            let mapped = format!("fd7a:115c:a1e0::{}", idx);
            self.ts_v6_map.insert(key, mapped.clone());
            return mapped;
        }
        if let Some(existing) = self.pub_v6_map.get(&key) {
            return existing.clone();
        }
        let idx = self.next_pub_v6_idx;
        self.next_pub_v6_idx += 1;
        let mapped = format!("[IPV6_{}]", idx);
        self.pub_v6_map.insert(key, mapped.clone());
        mapped
    }

    pub fn sanitize_text(&mut self, input: &str) -> String {
        if input.is_empty() {
            return String::new();
        }
        let mut s = replace_profile_path_users(input);

        // Replace registered self-hosted addresses (longest first)
        let mut sh_list: Vec<String> = self.self_hosted_addrs.iter().cloned().collect();
        sh_list.sort_by_key(|a| std::cmp::Reverse(a.len()));
        for addr in sh_list {
            s = replace_ci_literal(&s, &addr, "[SELF_HOSTED_SERVER]");
        }

        // Replace registered hostnames (longest first, token-bounded)
        let mut hosts: Vec<(String, String)> = self
            .host_map
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        hosts.sort_by_key(|(k, _)| std::cmp::Reverse(k.len()));
        for (orig, replacement) in hosts {
            s = replace_ci_bounded(&s, &orig, &replacement);
        }

        // Replace *.ts.net tailnet domains
        s = replace_ts_net_domains(&s);

        // Single-pass IP scanner so placeholders are never double-replaced
        s = self.replace_ips_single_pass(&s);

        // Replace registered usernames (longest first, token-bounded)
        let mut users: Vec<String> = self.user_names.iter().cloned().collect();
        users.sort_by_key(|u| std::cmp::Reverse(u.len()));
        for user in users {
            s = replace_ci_bounded(&s, &user, "[USER]");
        }

        // Mask any inline user=... / username=... values not already in user_names
        s = replace_user_assignments(&s);

        scrub_secrets(&s)
    }

    fn replace_ips_single_pass(&mut self, input: &str) -> String {
        let bytes = input.as_bytes();
        let mut out = String::with_capacity(input.len());
        let mut i = 0;

        while i < bytes.len() {
            // Bracketed IPv6, e.g. [2001:db8::1]:41641
            if bytes[i] == b'[' {
                if let Some(rel_end) = input[i + 1..].find(']') {
                    let inner = &input[i + 1..i + 1 + rel_end];
                    if inner.contains(':') {
                        if let Ok(v6) = inner.parse::<Ipv6Addr>() {
                            let mapped = self.map_ipv6(inner, v6);
                            if mapped.starts_with('[') {
                                out.push_str(&mapped);
                            } else {
                                out.push('[');
                                out.push_str(&mapped);
                                out.push(']');
                            }
                            i += rel_end + 2;
                            continue;
                        }
                    }
                }
            }

            // Try IPv6 or IPv4 token starting at a valid boundary
            let prev_ok = i == 0 || !is_ip_neighbor_char(bytes[i - 1]);
            if prev_ok && (bytes[i].is_ascii_hexdigit() || bytes[i] == b':') {
                // Scan candidate token characters
                let mut end = i;
                let mut colon_count = 0usize;
                let mut dot_count = 0usize;
                while end < bytes.len()
                    && (bytes[end].is_ascii_hexdigit() || bytes[end] == b':' || bytes[end] == b'.')
                {
                    if bytes[end] == b':' {
                        colon_count += 1;
                    } else if bytes[end] == b'.' {
                        dot_count += 1;
                    }
                    end += 1;
                }

                // Avoid trailing punctuation belonging to prose (e.g. `198.51.100.10.` or `100.64.0.1:`)
                let mut trimmed_end = end;
                while trimmed_end > i
                    && (bytes[trimmed_end - 1] == b'.' || bytes[trimmed_end - 1] == b':')
                {
                    trimmed_end -= 1;
                }

                if trimmed_end > i {
                    let cand = &input[i..trimmed_end];
                    let next_ok =
                        trimmed_end == bytes.len() || !is_ip_neighbor_char(bytes[trimmed_end]);
                    // Handle IPv4 with optional :port attached (e.g. 198.51.100.10:41641)
                    if colon_count == 1 && dot_count == 3 {
                        if let Some((ip_part, port_part)) = cand.split_once(':') {
                            if port_part.chars().all(|c| c.is_ascii_digit()) {
                                if let Ok(v4) = ip_part.parse::<Ipv4Addr>() {
                                    out.push_str(&self.map_ipv4(v4));
                                    out.push(':');
                                    out.push_str(port_part);
                                    i = trimmed_end;
                                    continue;
                                }
                            }
                        }
                    } else if colon_count == 0 && dot_count == 3 && next_ok {
                        if let Ok(v4) = cand.parse::<Ipv4Addr>() {
                            out.push_str(&self.map_ipv4(v4));
                            i = trimmed_end;
                            continue;
                        }
                    } else if colon_count >= 2 && next_ok {
                        if let Ok(v6) = cand.parse::<Ipv6Addr>() {
                            out.push_str(&self.map_ipv6(cand, v6));
                            i = trimmed_end;
                            continue;
                        }
                    }
                }
            }

            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }

        out
    }
}

fn is_ip_neighbor_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn is_word_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn replace_ci_literal(input: &str, needle_lower: &str, replacement: &str) -> String {
    if needle_lower.is_empty() {
        return input.to_string();
    }
    let lower = input.to_ascii_lowercase();
    if !lower.contains(needle_lower) {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        if let Some(rel) = lower[i..].find(needle_lower) {
            out.push_str(&input[i..i + rel]);
            out.push_str(replacement);
            i += rel + needle_lower.len();
        } else {
            out.push_str(&input[i..]);
            break;
        }
    }
    out
}

fn replace_ci_bounded(input: &str, needle_lower: &str, replacement: &str) -> String {
    if needle_lower.is_empty() {
        return input.to_string();
    }
    let lower = input.to_ascii_lowercase();
    let lb = lower.as_bytes();
    let nb = needle_lower.as_bytes();
    if nb.len() > lb.len() {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        if i + nb.len() <= lb.len() && &lb[i..i + nb.len()] == nb {
            let prev_ok = i == 0 || !is_word_char(lb[i - 1]);
            let next_ok = i + nb.len() == lb.len() || !is_word_char(lb[i + nb.len()]);
            if prev_ok && next_ok {
                out.push_str(replacement);
                i += nb.len();
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn replace_profile_path_users(input: &str) -> String {
    const PREFIXES: [&str; 4] = ["c:\\users\\", "c:/users/", "/home/", "/users/"];
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let lb = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        let mut hit = None;
        for p in PREFIXES {
            if i + p.len() <= lb.len() && &lb[i..i + p.len()] == p.as_bytes() {
                // Ensure prefix starts cleanly
                let prev_ok = if p.starts_with('/') {
                    i == 0 || !bytes[i - 1].is_ascii_alphanumeric()
                } else {
                    i == 0 || !bytes[i - 1].is_ascii_alphanumeric()
                };
                if prev_ok {
                    hit = Some(p.len());
                    break;
                }
            }
        }
        if let Some(plen) = hit {
            out.push_str(&input[i..i + plen]);
            let start = i + plen;
            let mut end = start;
            while end < bytes.len()
                && bytes[end] != b'\\'
                && bytes[end] != b'/'
                && !bytes[end].is_ascii_whitespace()
                && bytes[end] != b'"'
                && bytes[end] != b'\''
                && bytes[end] != b':'
                && bytes[end] != b','
                && bytes[end] != b';'
            {
                end += 1;
            }
            if end > start {
                let seg = lower[start..end].to_string();
                if matches!(seg.as_str(), "public" | "default" | "shared" | "[user]") {
                    out.push_str(&input[start..end]);
                } else {
                    out.push_str("[USER]");
                }
                i = end;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn replace_user_assignments(input: &str) -> String {
    const KEYS: [&str; 2] = ["username=", "user="];
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let lb = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        let mut matched_len = None;
        for kw in KEYS {
            if i + kw.len() <= lb.len() && &lb[i..i + kw.len()] == kw.as_bytes() {
                let prev_ok = i == 0 || (!lb[i - 1].is_ascii_alphanumeric() && lb[i - 1] != b'_');
                if prev_ok {
                    matched_len = Some(kw.len());
                    break;
                }
            }
        }
        if let Some(klen) = matched_len {
            out.push_str(&input[i..i + klen]);
            let mut j = i + klen;
            while j < bytes.len()
                && !bytes[j].is_ascii_whitespace()
                && !matches!(bytes[j], b'"' | b'\'' | b',' | b';' | b')' | b'@')
            {
                j += 1;
            }
            if j > i + klen {
                out.push_str("[USER]");
                i = j;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn replace_ts_net_domains(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let suffix = ".ts.net";
    if !lower.contains(suffix) {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        if let Some(rel) = lower[i..].find(suffix) {
            let suffix_start = i + rel;
            let suffix_end = suffix_start + suffix.len();
            // Walk back across domain label characters (letters, digits, '-', '.')
            let mut dom_start = suffix_start;
            while dom_start > i {
                let b = bytes[dom_start - 1];
                if b.is_ascii_alphanumeric() || b == b'-' || b == b'.' {
                    dom_start -= 1;
                } else {
                    break;
                }
            }
            let next_ok = suffix_end == bytes.len()
                || !(bytes[suffix_end].is_ascii_alphanumeric() || bytes[suffix_end] == b'-');
            if dom_start < suffix_start && next_ok {
                out.push_str(&input[i..dom_start]);
                out.push_str("tail-redacted.ts.net");
                i = suffix_end;
                continue;
            }
            out.push_str(&input[i..suffix_end]);
            i = suffix_end;
        } else {
            out.push_str(&input[i..]);
            break;
        }
    }
    out
}

fn yn(v: bool) -> &'static str {
    if v {
        "yes"
    } else {
        "no"
    }
}

fn opt_bool_mark(v: Option<bool>) -> &'static str {
    match v {
        Some(true) => "open",
        Some(false) => "closed",
        None => "-",
    }
}

#[derive(Debug, Clone, Default)]
pub struct DiagEnvDetails {
    pub os_detail: String,
    pub session_type: Option<String>,
    pub desktop_env: Option<String>,
    pub display_present: Option<bool>,
    pub tun_adapters: Vec<String>,
    pub tailscale_iface_up: Option<bool>,
    pub system_proxy_enabled: Option<bool>,
    pub tailscale_event_7001: Option<String>,
}

const SAFE_VPN_KEYWORDS: [&str; 12] = [
    "tailscale",
    "meta",
    "mihomo",
    "clash",
    "sing",
    "wintun",
    "utun",
    "tun",
    "wireguard",
    "v2ray",
    "xray",
    "nekobox",
];

fn is_safe_vpn_adapter_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if lower.starts_with("wg") && lower.len() <= 8 {
        return true;
    }
    SAFE_VPN_KEYWORDS.iter().any(|kw| lower.contains(kw))
}

#[cfg(target_os = "windows")]
pub fn collect_env_details() -> DiagEnvDetails {
    use std::process::Command;
    let mut details = DiagEnvDetails {
        os_detail: "windows".to_string(),
        ..Default::default()
    };

    // Windows DisplayVersion & BuildNumber
    let mut reg_ver = Command::new("reg.exe");
    reg_ver.args([
        "query",
        r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
    ]);
    crate::tailscale::configure_hidden_command(&mut reg_ver);
    if let Ok(out) = reg_ver.output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut disp_ver = String::new();
            let mut build_num = String::new();
            for line in text.lines() {
                let t = line.trim();
                if let Some(rest) = t.strip_prefix("DisplayVersion") {
                    if let Some(v) = rest.split("REG_SZ").nth(1) {
                        disp_ver = v.trim().to_string();
                    }
                } else if let Some(rest) = t.strip_prefix("CurrentBuildNumber") {
                    if let Some(v) = rest.split("REG_SZ").nth(1) {
                        build_num = v.trim().to_string();
                    }
                }
            }
            if let Ok(bn) = build_num.parse::<u32>() {
                let edition = if bn >= 22000 { "Windows 11" } else { "Windows 10" };
                details.os_detail = if disp_ver.is_empty() {
                    format!("{} (build {})", edition, bn)
                } else {
                    format!("{} {} (build {})", edition, disp_ver, bn)
                };
            }
        }
    }

    // Active VPN / TUN / Tailscale interfaces (strictly allow-listed keywords only)
    let mut netsh = Command::new("netsh");
    netsh.args(["interface", "show", "interface"]);
    crate::tailscale::configure_hidden_command(&mut netsh);
    if let Ok(out) = netsh.output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut ts_up = false;
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with("---") {
                    continue;
                }
                let lower = trimmed.to_ascii_lowercase();
                if lower.contains("disconnected") || trimmed.contains("已断开") {
                    continue;
                }
                // Interface name is the last column separated by 2+ spaces
                if let Some(pos) = trimmed.rfind("  ") {
                    let iface_name = trimmed[pos..].trim();
                    if is_safe_vpn_adapter_name(iface_name) {
                        if iface_name.to_ascii_lowercase().contains("tailscale") {
                            ts_up = true;
                        }
                        if !details
                            .tun_adapters
                            .iter()
                            .any(|x| x.eq_ignore_ascii_case(iface_name))
                        {
                            details.tun_adapters.push(iface_name.to_string());
                        }
                    }
                }
            }
            details.tailscale_iface_up = Some(ts_up);
        }
    }

    // System proxy toggle (boolean only; never read or emit proxy server URLs)
    let mut reg_px = Command::new("reg.exe");
    reg_px.args([
        "query",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        "/v",
        "ProxyEnable",
    ]);
    crate::tailscale::configure_hidden_command(&mut reg_px);
    if let Ok(out) = reg_px.output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
            details.system_proxy_enabled = Some(text.contains("0x1"));
        }
    }

    details.tailscale_event_7001 = crate::platform::get_tailscale_boot_event_7001_summary();

    details
}

#[cfg(target_os = "linux")]
pub fn collect_env_details() -> DiagEnvDetails {
    let mut details = DiagEnvDetails {
        os_detail: "linux".to_string(),
        ..Default::default()
    };

    if let Ok(raw) = fs::read_to_string("/etc/os-release") {
        for line in raw.lines() {
            if let Some(rest) = line.strip_prefix("PRETTY_NAME=") {
                let cleaned = rest.trim().trim_matches('"').trim_matches('\'');
                if !cleaned.is_empty() {
                    details.os_detail = cleaned.to_string();
                }
                break;
            }
        }
    }

    let xrdp = std::env::var("XRDP_SESSION")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    let sess = std::env::var("XDG_SESSION_TYPE")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    details.session_type = match (sess, xrdp) {
        (Some(s), true) => Some(format!("{} (xrdp)", s)),
        (Some(s), false) => Some(s),
        (None, true) => Some("xrdp".to_string()),
        (None, false) => None,
    };

    details.desktop_env = std::env::var("XDG_CURRENT_DESKTOP")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    details.display_present = Some(
        std::env::var_os("DISPLAY").is_some() || std::env::var_os("WAYLAND_DISPLAY").is_some(),
    );

    if let Ok(rd) = fs::read_dir("/sys/class/net") {
        let mut ts_up = false;
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_safe_vpn_adapter_name(&name) {
                continue;
            }
            let state = fs::read_to_string(entry.path().join("operstate"))
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if state == "down" {
                continue;
            }
            if name.to_ascii_lowercase().contains("tailscale") {
                ts_up = true;
            }
            details.tun_adapters.push(name);
        }
        details.tun_adapters.sort();
        details.tailscale_iface_up = Some(ts_up);
    }

    let env_proxy_on = [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
    ]
    .iter()
    .any(|k| {
        std::env::var(k)
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
    });
    details.system_proxy_enabled = Some(env_proxy_on);

    details
}

#[cfg(target_os = "macos")]
pub fn collect_env_details() -> DiagEnvDetails {
    use std::process::Command;
    let mut details = DiagEnvDetails {
        os_detail: "macOS".to_string(),
        ..Default::default()
    };

    if let Ok(out) = Command::new("sw_vers").arg("-productVersion").output() {
        if out.status.success() {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !ver.is_empty() {
                details.os_detail = format!("macOS {}", ver);
            }
        }
    }

    if let Ok(out) = Command::new("ifconfig").arg("-l").output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            let utun_count = text
                .split_whitespace()
                .filter(|n| n.starts_with("utun"))
                .count();
            if utun_count > 0 {
                details.tun_adapters.push(format!("utun ({} active)", utun_count));
            }
        }
    }

    if let Ok(out) = Command::new("scutil").arg("--proxy").output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            let on = text.contains("HTTPEnable : 1")
                || text.contains("HTTPSEnable : 1")
                || text.contains("SOCKSEnable : 1");
            details.system_proxy_enabled = Some(on);
        }
    }

    details
}

#[allow(clippy::too_many_arguments)]
pub fn build_diagnostic_report(
    runtime: &RuntimeInfo,
    env_details: &DiagEnvDetails,
    cfg: &AppConfig,
    ts: &TailscaleStatus,
    rd: &RustDeskStatus,
    fw: &FirewallStatus,
    power: &PowerHealthStatus,
    netcheck: &NetcheckReport,
    proxies: &[DetectedProxyClient],
    openssh: &OpenSshStatus,
    rdp: &RdpServerStatus,
    peer_pings: &[DiagPeerLinkInput],
    logs: &[DiagLogEntry],
    sanitize: bool,
) -> String {
    let mut san = Sanitizer::new();
    if let Some(sh) = ts.self_hostname.as_deref() {
        san.register_self_host(sh);
    }
    for p in &ts.peers {
        san.register_peer_host(&p.hostname);
    }
    for pp in peer_pings {
        san.register_peer_host(&pp.hostname);
    }
    for alias in cfg.peer_aliases.values() {
        san.register_peer_host(alias);
    }
    for user in cfg.peer_ssh_users.values() {
        san.register_username(user);
    }
    for addr in [
        rd.server_config.rendezvous_server.as_deref(),
        rd.server_config.custom_rendezvous_server.as_deref(),
        rd.server_config.relay_server.as_deref(),
        rd.server_config.api_server.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        san.register_self_hosted_addr(addr);
    }

    let apply_text = |s: &mut Sanitizer, val: &str| -> String {
        if sanitize {
            s.sanitize_text(val)
        } else {
            scrub_secrets(val)
        }
    };
    let apply_ip = |s: &mut Sanitizer, val: &str| -> String {
        if sanitize {
            s.sanitize_ip(val)
        } else {
            val.to_string()
        }
    };
    let apply_host = |s: &mut Sanitizer, val: &str| -> String {
        if sanitize {
            s.sanitize_host(val)
        } else {
            val.to_string()
        }
    };

    let generated = Utc::now().format("%Y-%m-%d %H:%M:%S UTC").to_string();
    let mode_label = match runtime.mode {
        crate::models::RuntimeMode::Portable => "portable",
        crate::models::RuntimeMode::Installed => "installed",
    };
    let conn_mode = match cfg.connection_mode {
        crate::models::ConnectionMode::TailscaleDirect => "tailscaleDirect",
        crate::models::ConnectionMode::SelfHostedPublic => "selfHostedPublic",
    };

    let mut out = String::new();
    out.push_str("# RustDeskTailscale Diagnostic Report\n\n");
    out.push_str(&format!("- **Generated**: {}\n", generated));
    out.push_str(&format!("- **App Version**: v{}\n", runtime.version));
    let os_label = if env_details.os_detail.trim().is_empty() {
        runtime.os.as_str()
    } else {
        env_details.os_detail.trim()
    };
    out.push_str(&format!(
        "- **OS / Arch / Mode**: {} / {} ({})\n",
        os_label, runtime.arch, mode_label
    ));
    if env_details.session_type.is_some()
        || env_details.desktop_env.is_some()
        || env_details.display_present.is_some()
    {
        let sess = env_details.session_type.as_deref().unwrap_or("-");
        let de = env_details.desktop_env.as_deref().unwrap_or("-");
        let disp = env_details
            .display_present
            .map(yn)
            .unwrap_or("-");
        out.push_str(&format!(
            "- **Desktop Session**: {} / {}, display={}\n",
            sess, de, disp
        ));
    }
    out.push_str(&format!("- **Connection Mode**: `{}`\n", conn_mode));
    out.push_str(&format!(
        "- **Privacy Sanitization**: {}\n\n",
        if sanitize { "ON" } else { "OFF" }
    ));

    // 1. Local Environment
    let local_ip = ts
        .local_ip
        .as_deref()
        .map(|ip| apply_ip(&mut san, ip))
        .unwrap_or_else(|| "-".to_string());
    let fw_details = apply_text(&mut san, &fw.details).replace('|', "/");
    let power_note = power
        .warning
        .as_deref()
        .map(|w| apply_text(&mut san, w))
        .unwrap_or_else(|| "ok".to_string());
    let sh_key_state = if rd
        .server_config
        .key
        .as_deref()
        .map(|k| !k.trim().is_empty())
        .unwrap_or(false)
    {
        "<configured>"
    } else {
        "<none>"
    };
    let auth_url_state = if ts.auth_url.is_some() {
        "<configured>"
    } else {
        "<none>"
    };

    out.push_str("## 1. Local Environment\n\n");
    out.push_str("| Component | Status |\n| --- | --- |\n");
    let unattended_str = ts.unattended.map(yn).unwrap_or("-");
    let svc_start_str = ts.service_start_mode.as_deref().unwrap_or("-");
    let watchdog_str = ts.boot_watchdog_installed.map(yn).unwrap_or("-");
    let key_exp_str = ts.self_key_expiry.as_deref().unwrap_or("disabled");
    out.push_str(&format!(
        "| Tailscale | installed={}, ver={}, state=`{}`, running={}, logged_in={}, local_ip=`{}`, local_v6={}, exit_node={}, unattended={}, svc_start={}, boot_watchdog={}, key_expiry=`{}`, auth_url={} |\n",
        yn(ts.installed),
        ts.version.as_deref().unwrap_or("-"),
        ts.backend_state,
        yn(ts.running),
        yn(ts.logged_in),
        local_ip,
        yn(ts.self_ipv6.is_some()),
        yn(ts.exit_node_active),
        unattended_str,
        svc_start_str,
        watchdog_str,
        key_exp_str,
        auth_url_state
    ));
    if let Some(ev7001) = env_details.tailscale_event_7001.as_deref() {
        out.push_str(&format!(
            "| Tailscale Boot (7001) | {} |\n",
            apply_text(&mut san, ev7001).replace('|', "/")
        ));
    }
    if !ts.health.is_empty() {
        let health_text = ts
            .health
            .iter()
            .map(|h| apply_text(&mut san, h).replace('|', "/"))
            .collect::<Vec<_>>()
            .join("; ");
        out.push_str(&format!("| Tailscale Health | {} |\n", health_text));
    }
    out.push_str(&format!(
        "| RustDesk | installed={}, ver={}, service_running={}, direct_ip={}, port=`{}`, listening={}, self_hosted={}, key={}, verify=`{}`, has_pwd={}, privacy={}, impl=`{}`, vdd={} |\n",
        yn(rd.installed),
        rd.version.as_deref().unwrap_or("-"),
        yn(rd.service_running),
        yn(rd.direct_ip_enabled),
        rd.direct_access_port
            .map(|p| p.to_string())
            .unwrap_or_else(|| cfg.default_port.to_string()),
        yn(rd.port_listening),
        yn(rd.server_config.has_self_hosted),
        sh_key_state,
        rd.verification_method.as_deref().unwrap_or("-"),
        yn(rd.has_permanent_password),
        yn(rd.enable_privacy_mode),
        rd.privacy_mode_impl.as_deref().unwrap_or("-"),
        yn(rd.virtual_display_driver_installed)
    ));
    out.push_str(&format!(
        "| Firewall | supported={}, strict={}, ts_rule={}, rule_port=`{}`, broad_rules={}, details={} |\n",
        yn(fw.supported),
        yn(fw.strict_mode_active),
        yn(fw.tailscale_rule_present),
        fw.tailscale_rule_port
            .map(|p| p.to_string())
            .unwrap_or_else(|| "-".to_string()),
        fw.broad_rustdesk_rules_count,
        if fw_details.is_empty() { "-" } else { &fw_details }
    ));
    out.push_str(&format!(
        "| Power | checked={}, ac_sleep_min={}, ac_hib_min={}, note={} |\n",
        yn(power.checked),
        power
            .ac_sleep_minutes
            .map(|v| v.to_string())
            .unwrap_or_else(|| "-".to_string()),
        power
            .ac_hibernate_minutes
            .map(|v| v.to_string())
            .unwrap_or_else(|| "-".to_string()),
        power_note.replace('|', "/")
    ));
    let openssh_details = apply_text(&mut san, &openssh.details).replace('|', "/");
    out.push_str(&format!(
        "| OpenSSH | supported={}, installed={}, running={}, port=`{}`, details={} |\n",
        yn(openssh.supported),
        yn(openssh.installed),
        yn(openssh.running),
        if openssh.port == 0 {
            "-".to_string()
        } else {
            openssh.port.to_string()
        },
        if openssh_details.is_empty() {
            "-"
        } else {
            &openssh_details
        }
    ));
    let rdp_details = apply_text(&mut san, &rdp.details).replace('|', "/");
    out.push_str(&format!(
        "| RDP Server | supported={}, installed={}, running={}, port=`{}`, details={} |\n\n",
        yn(rdp.supported),
        yn(rdp.installed),
        yn(rdp.running),
        if rdp.port == 0 {
            "-".to_string()
        } else {
            rdp.port.to_string()
        },
        if rdp_details.is_empty() {
            "-"
        } else {
            &rdp_details
        }
    ));

    // 2. Tailscale NAT & Channel (netcheck)
    out.push_str("## 2. Tailscale NAT & Channel (`netcheck`)\n\n");
    if !netcheck.available {
        let err = netcheck
            .error
            .as_deref()
            .map(|e| apply_text(&mut san, e))
            .unwrap_or_else(|| "Unavailable".to_string());
        out.push_str(&format!("- **Available**: no\n- **Error**: {}\n\n", err));
    } else {
        let nat_desc = match netcheck.mapping_varies_by_dest_ip {
            Some(false) => "Cone / Easy (MappingVariesByDestIP=false)",
            Some(true) => "Symmetric / Hard (MappingVariesByDestIP=true)",
            None => "Unknown",
        };
        let pref_derp = match (&netcheck.preferred_derp_code, netcheck.preferred_derp_ms) {
            (Some(code), Some(ms)) => format!("{} ({:.1}ms)", code.to_uppercase(), ms),
            (Some(code), None) => code.to_uppercase(),
            _ => "-".to_string(),
        };
        out.push_str(&format!("- **UDP**: {}\n", yn(netcheck.udp)));
        out.push_str(&format!("- **IPv4**: {}\n", yn(netcheck.ipv4)));
        out.push_str(&format!("- **IPv6**: {}\n", yn(netcheck.ipv6)));
        out.push_str(&format!("- **NAT Type**: {}\n", nat_desc));
        out.push_str(&format!(
            "- **Port Mapping**: UPnP={}, PMP={}, PCP={}\n",
            yn(netcheck.upnp),
            yn(netcheck.pmp),
            yn(netcheck.pcp)
        ));
        out.push_str(&format!(
            "- **Captive Portal**: {}\n",
            yn(netcheck.captive_portal)
        ));
        let gv4 = match netcheck.global_v4.as_deref() {
            Some(v) => format!("present (`{}`)", apply_text(&mut san, v)),
            None => "none".to_string(),
        };
        let gv6 = match netcheck.global_v6.as_deref() {
            Some(v) => format!("present (`{}`)", apply_text(&mut san, v)),
            None => "none".to_string(),
        };
        let hp = match netcheck.hair_pinning {
            Some(true) => "yes",
            Some(false) => "no",
            None => "unknown",
        };
        out.push_str(&format!("- **GlobalV4**: {}\n", gv4));
        out.push_str(&format!("- **GlobalV6**: {}\n", gv6));
        out.push_str(&format!("- **HairPinning**: {}\n", hp));
        out.push_str(&format!("- **Preferred DERP**: {}\n", pref_derp));
        if !netcheck.top_derp_latencies.is_empty() {
            let list = netcheck
                .top_derp_latencies
                .iter()
                .map(|d| format!("{}={:.1}ms", d.code.to_uppercase(), d.latency_ms))
                .collect::<Vec<_>>()
                .join(", ");
            out.push_str(&format!("- **Top DERP Latencies**: {}\n", list));
        }
        if !netcheck.tip_codes.is_empty() {
            out.push_str(&format!(
                "- **Tip Codes**: `{}`\n",
                netcheck.tip_codes.join("`, `")
            ));
        }
        out.push('\n');
    }

    // 3. Local Proxy / TUN Clients
    out.push_str("## 3. Local Proxy / TUN Clients\n\n");
    let sys_px_str = match env_details.system_proxy_enabled {
        Some(true) => "on",
        Some(false) => "off",
        None => "unknown",
    };
    let ts_if_str = match env_details.tailscale_iface_up {
        Some(true) => "up",
        Some(false) => "down",
        None => "unknown",
    };
    let tun_str = if env_details.tun_adapters.is_empty() {
        "none detected".to_string()
    } else {
        env_details.tun_adapters.join(", ")
    };
    out.push_str(&format!("- **System Proxy**: {}\n", sys_px_str));
    out.push_str(&format!("- **Tailscale Interface**: {}\n", ts_if_str));
    out.push_str(&format!("- **VPN / TUN Adapters**: {}\n", tun_str));
    if proxies.is_empty() {
        out.push_str("- **Proxy Clients**: none detected\n\n");
    } else {
        for c in proxies {
            let matched = if c.matched_names.is_empty() {
                "-".to_string()
            } else {
                c.matched_names.join(", ")
            };
            out.push_str(&format!(
                "- **{}** (`{}`): matched `{}`\n",
                c.label, c.status, matched
            ));
        }
        out.push('\n');
    }

    // 4. Tailscale Peers & Link Summary
    out.push_str("## 4. Tailscale Peers & Link Summary\n\n");
    if ts.peers.is_empty() {
        out.push_str("No peers found.\n\n");
    } else {
        let ping_by_ip: HashMap<&str, &DiagPeerLinkInput> = peer_pings
            .iter()
            .map(|p| (p.tailscale_ip.trim(), p))
            .collect();
        out.push_str(
            "| Node | IP | OS | Online | Route | Home DERP | Live Ping | Ports (RD/RDP/SSH) |\n",
        );
        out.push_str("| --- | --- | --- | --- | --- | --- | --- | --- |\n");
        for p in &ts.peers {
            let node = apply_host(&mut san, &p.hostname);
            let ip = apply_ip(&mut san, &p.tailscale_ip);
            let relay = p.relay.as_deref().unwrap_or("-");
            let (mut ping_desc, ports_desc) = if let Some(pp) = ping_by_ip.get(p.tailscale_ip.trim()) {
                let ping_s = match (pp.ping_mode.as_deref(), pp.ping_endpoint.as_deref(), pp.ping_latency_ms) {
                    (Some(m), Some(ep), Some(ms)) => {
                        format!("{} {} {:.1}ms", m, apply_text(&mut san, ep), ms)
                    }
                    (Some(m), Some(ep), None) => format!("{} {}", m, apply_text(&mut san, ep)),
                    (Some(m), None, Some(ms)) => format!("{} {:.1}ms", m, ms),
                    (Some(m), None, None) => m.to_string(),
                    _ => "-".to_string(),
                };
                let ports_s = format!(
                    "{}/{}/{}",
                    opt_bool_mark(pp.rustdesk_open),
                    opt_bool_mark(pp.rdp_open),
                    opt_bool_mark(pp.ssh_open)
                );
                (ping_s, ports_s)
            } else {
                ("-".to_string(), "-/-/-".to_string())
            };
            if ping_desc == "-" {
                if let Some(cur) = p.cur_addr.as_deref().filter(|s| !s.trim().is_empty()) {
                    ping_desc = format!("active {}", apply_text(&mut san, cur));
                }
            }
            out.push_str(&format!(
                "| {} | `{}` | {} | {} | {} | {} | {} | {} |\n",
                node,
                ip,
                if p.os.is_empty() { "-" } else { &p.os },
                yn(p.online),
                p.connection_type,
                relay,
                ping_desc.replace('|', "/"),
                ports_desc
            ));
        }
        out.push('\n');
    }

    // 5. Recent Diagnostic Logs
    out.push_str("## 5. Recent Diagnostic Logs (`diag_log`)\n\n");
    let tail_start = logs.len().saturating_sub(80);
    let tail = &logs[tail_start..];
    out.push_str("```text\n");
    if tail.is_empty() {
        out.push_str("(no diagnostic log entries recorded yet)\n");
    } else {
        for entry in tail {
            let line = entry.format_line();
            let rendered = apply_text(&mut san, &line);
            out.push_str(&rendered);
            out.push('\n');
        }
    }
    out.push_str("```\n");

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{DerpLatencyEntry, PeerInfo, RuntimeMode, RustDeskServerConfig};

    #[test]
    fn secret_scrubber_masks_inline_assignments() {
        let raw = "connect failed password=my-secret-pw, token=\"abc123def\" key=secret-key-xyz; retrying host=demo-node";
        let scrubbed = scrub_secrets(raw);
        assert!(!scrubbed.contains("my-secret-pw"));
        assert!(!scrubbed.contains("abc123def"));
        assert!(!scrubbed.contains("secret-key-xyz"));
        assert!(scrubbed.contains("password=[REDACTED]"));
        assert!(scrubbed.contains("token=\"[REDACTED]\""));
        assert!(scrubbed.contains("key=[REDACTED]"));
        assert!(scrubbed.contains("host=demo-node"));
    }

    #[test]
    fn sanitizer_is_deterministic_and_avoids_double_replacement() {
        let mut san = Sanitizer::new();
        san.register_self_host("alpha-box");
        san.register_peer_host("demo-host");
        san.register_username("alice");

        let ip1 = san.sanitize_ip("100.99.88.77");
        let ip2 = san.sanitize_ip("100.99.88.77");
        assert_eq!(ip1, ip2);
        assert_eq!(ip1, "100.64.0.10");

        let input = "alpha-box -> demo-host (demo-host.tail123456.ts.net) 100.99.88.77 via [2001:db8::1]:41641 and 198.51.100.10 C:\\Users\\alice\\cfg /home/alice/.ssh user=alice v6=fd7a:115c:a1e0::99";
        let out = san.sanitize_text(input);

        assert!(!out.contains("alpha-box"));
        assert!(!out.contains("demo-host"));
        assert!(!out.contains("tail123456.ts.net"));
        assert!(!out.contains("100.99.88.77"));
        assert!(!out.contains("2001:db8::1"));
        assert!(!out.contains("198.51.100.10"));
        assert!(!out.contains("alice"));
        assert!(!out.contains("fd7a:115c:a1e0::99"));

        assert!(out.contains("self-node"));
        assert!(out.contains("peer-1"));
        assert!(out.contains("tail-redacted.ts.net"));
        assert!(out.contains("100.64.0.10"));
        assert!(out.contains("[IPV6_1]:41641"));
        assert!(out.contains("[PUBLIC_IP_1]"));
        assert!(out.contains("[USER]"));
        assert!(out.contains("fd7a:115c:a1e0::10"));
    }

    #[test]
    fn diagnostic_report_contains_sections_and_strips_pii_and_secrets() {
        let runtime = RuntimeInfo {
            mode: RuntimeMode::Installed,
            exe_dir: "C:\\Users\\alice\\App".to_string(),
            config_dir: "C:\\Users\\alice\\Config".to_string(),
            locales_dir: "C:\\Users\\alice\\Locales".to_string(),
            version: "0.6.4-beta.1".to_string(),
            os: "windows".to_string(),
            arch: "x86_64".to_string(),
            tray_supported: true,
        };
        let cfg = AppConfig::default();
        let ts = TailscaleStatus {
            installed: true,
            binary_path: None,
            version: Some("1.80.0".to_string()),
            running: true,
            logged_in: true,
            backend_state: "Running".to_string(),
            self_hostname: Some("alpha-box".to_string()),
            local_ip: Some("100.99.88.1".to_string()),
            self_ipv6: Some("fd7a:115c:a1e0::1".to_string()),
            auth_url: Some("https://login.tailscale.com/a/secret-token-123".to_string()),
            health: vec!["DERP warning for 198.51.100.10".to_string()],
            exit_node_active: false,
            unattended: Some(true),
            service_start_mode: Some("DelayedAuto".to_string()),
            boot_watchdog_installed: Some(true),
            self_key_expiry: Some("2027-06-01T00:00:00Z".to_string()),
            peers: vec![
                PeerInfo {
                    hostname: "demo-host".to_string(),
                    os: "linux".to_string(),
                    online: true,
                    tailscale_ip: "100.99.88.77".to_string(),
                    ipv6: Some("fd7a:115c:a1e0::42".to_string()),
                    dns_name: "demo-host.tail123456.ts.net".to_string(),
                    effective_port: 21118,
                    connection_type: "relay".to_string(),
                    cur_addr: None,
                    relay: Some("hkg".to_string()),
                },
                PeerInfo {
                    hostname: "demo-direct".to_string(),
                    os: "windows".to_string(),
                    online: true,
                    tailscale_ip: "100.99.88.78".to_string(),
                    ipv6: None,
                    dns_name: "demo-direct.tail123456.ts.net".to_string(),
                    effective_port: 21118,
                    connection_type: "direct".to_string(),
                    cur_addr: Some("[2001:db8::9]:41641".to_string()),
                    relay: Some("hkg".to_string()),
                },
            ],
            error: None,
        };
        let rd = RustDeskStatus {
            installed: true,
            version: Some("1.4.0".to_string()),
            service_running: true,
            direct_ip_enabled: true,
            direct_access_port: Some(21118),
            port_listening: true,
            server_config: RustDeskServerConfig {
                custom_rendezvous_server: Some("id.example.com".to_string()),
                key: Some("secret-key-xyz".to_string()),
                has_self_hosted: true,
                ..Default::default()
            },
            ..Default::default()
        };
        let fw = FirewallStatus {
            supported: true,
            tailscale_rule_present: true,
            tailscale_rule_port: Some(21118),
            strict_mode_active: true,
            broad_rustdesk_rules_count: 0,
            details: "Tailscale-only rule active for 100.99.88.77".to_string(),
        };
        let power = PowerHealthStatus {
            checked: true,
            ac_sleep_minutes: Some(0),
            ac_hibernate_minutes: Some(0),
            warning: None,
        };
        let netcheck = NetcheckReport {
            available: true,
            udp: true,
            ipv4: true,
            ipv6: false,
            mapping_varies_by_dest_ip: Some(true),
            upnp: false,
            pmp: false,
            pcp: false,
            preferred_derp_id: Some(20),
            preferred_derp_code: Some("hkg".to_string()),
            preferred_derp_ms: Some(45.4),
            global_v4: Some("198.51.100.10:41641".to_string()),
            global_v6: Some("[2001:db8::10]:41641".to_string()),
            hair_pinning: Some(true),
            top_derp_latencies: vec![
                DerpLatencyEntry {
                    id: 20,
                    code: "hkg".to_string(),
                    latency_ms: 45.4,
                },
                DerpLatencyEntry {
                    id: 7,
                    code: "tok".to_string(),
                    latency_ms: 72.1,
                },
            ],
            captive_portal: false,
            tip_codes: vec!["symmetric_nat".to_string()],
            error: None,
        };
        let logs = vec![DiagLogEntry {
            timestamp: "2026-12-27T12:00:00Z".to_string(),
            level: "WARN".to_string(),
            category: "ssh".to_string(),
            message: "connect demo-host 198.51.100.10 user=alice password=super-secret".to_string(),
        }];
        let pings = vec![DiagPeerLinkInput {
            hostname: "demo-host".to_string(),
            tailscale_ip: "100.99.88.77".to_string(),
            ping_mode: Some("relay".to_string()),
            ping_endpoint: Some("DERP(hkg)".to_string()),
            ping_latency_ms: Some(309.0),
            rustdesk_open: Some(true),
            rdp_open: Some(false),
            ssh_open: Some(true),
        }];

        let env_details = DiagEnvDetails {
            os_detail: "Windows 11 24H2 (build 26100)".to_string(),
            tun_adapters: vec!["Tailscale".to_string()],
            tailscale_iface_up: Some(true),
            system_proxy_enabled: Some(false),
            tailscale_event_7001: Some("none since last boot".to_string()),
            ..Default::default()
        };

        let md = build_diagnostic_report(
            &runtime,
            &env_details,
            &cfg,
            &ts,
            &rd,
            &fw,
            &power,
            &netcheck,
            &[],
            &OpenSshStatus::default(),
            &RdpServerStatus::default(),
            &pings,
            &logs,
            true,
        );

        assert!(md.contains("## 1. Local Environment"));
        assert!(md.contains("| Tailscale Health |"));
        assert!(md.contains("unattended="));
        assert!(md.contains("svc_start="));
        assert!(md.contains("boot_watchdog="));
        assert!(md.contains("| Tailscale Boot (7001) | none since last boot |"));
        assert!(md.contains("## 2. Tailscale NAT & Channel (`netcheck`)"));
        assert!(md.contains("- **GlobalV4**: present"));
        assert!(md.contains("- **GlobalV6**: present"));
        assert!(md.contains("- **HairPinning**: yes"));
        assert!(md.contains("## 3. Local Proxy / TUN Clients"));
        assert!(md.contains("- **System Proxy**: off"));
        assert!(md.contains("- **Tailscale Interface**: up"));
        assert!(md.contains("## 4. Tailscale Peers & Link Summary"));
        assert!(md.contains("| Home DERP |"));
        assert!(md.contains("active [IPV6_"));
        assert!(md.contains("## 5. Recent Diagnostic Logs (`diag_log`)"));
        assert!(md.contains("HKG=45.4ms, TOK=72.1ms"));
        assert!(md.contains("Symmetric / Hard"));

        assert!(!md.contains("demo-host"));
        assert!(!md.contains("demo-direct"));
        assert!(!md.contains("2001:db8::9"));
        assert!(!md.contains("2001:db8::10"));
        assert!(!md.contains("alpha-box"));
        assert!(!md.contains("alice"));
        assert!(!md.contains("100.99.88.77"));
        assert!(!md.contains("100.99.88.1"));
        assert!(!md.contains("198.51.100.10"));
        assert!(!md.contains("secret-key-xyz"));
        assert!(!md.contains("secret-token-123"));
        assert!(!md.contains("super-secret"));
        assert!(!md.contains("id.example.com"));
    }
}
