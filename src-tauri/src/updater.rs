use crate::config::{detect_runtime_mode, exe_dir};
use crate::models::{
    ActionResult, AppConfig, CompanionComponentUpdate, CompanionUpdateCheckResult,
    DownloadProgressEvent, RuntimeMode, UpdateCheckResult,
};
#[cfg(not(target_os = "windows"))]
use crate::platform;
use reqwest::blocking::Client;
use semver::Version;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const APP_REPO: &str = "yuzhoujun/RustDeskTailscale";
const ATOMGIT_REPO: &str = "yuzhoujun111/RustDeskTailscale";
const RUSTDESK_REPO: &str = "rustdesk/rustdesk";
const DEFAULT_MIRROR_PREFIXES: [&str; 2] = ["https://ghfast.top/", "https://gh-proxy.org/"];
const MIRRORS_JSON_URLS: [&str; 2] = [
    "https://raw.gitcode.com/yuzhoujun111/RustDeskTailscale/raw/main/docs/mirrors.json",
    "https://yuzhoujun.github.io/RustDeskTailscale/mirrors.json",
];

static DYNAMIC_MIRRORS: OnceLock<Vec<String>> = OnceLock::new();

fn is_github_url(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.starts_with("https://github.com/")
        || trimmed.starts_with("https://objects.githubusercontent.com/")
        || trimmed.starts_with("https://raw.githubusercontent.com/")
}

fn get_dynamic_mirror_prefixes() -> Vec<String> {
    DYNAMIC_MIRRORS
        .get_or_init(|| {
            if let Ok(client) = http_client(3) {
                for url in MIRRORS_JSON_URLS {
                    if let Ok(resp) = client.get(url).send() {
                        if resp.status().is_success() {
                            if let Ok(json) = resp.json::<Value>() {
                                if let Some(arr) = json.get("mirrors").and_then(|v| v.as_array()) {
                                    let mut out = Vec::new();
                                    for item in arr {
                                        if let Some(prefix) =
                                            item.get("prefix").and_then(|v| v.as_str())
                                        {
                                            let p = prefix.trim();
                                            if p.starts_with("https://") && p.len() <= 80 {
                                                let normalized = if p.ends_with('/') {
                                                    p.to_string()
                                                } else {
                                                    format!("{}/", p)
                                                };
                                                if !out.contains(&normalized) {
                                                    out.push(normalized);
                                                }
                                            }
                                        }
                                    }
                                    if !out.is_empty() {
                                        return out;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            DEFAULT_MIRROR_PREFIXES
                .iter()
                .map(|s| s.to_string())
                .collect()
        })
        .clone()
}

#[derive(Debug, Clone)]
pub struct AtomRelease {
    pub tag: String,
    pub notes: String,
    pub link: String,
}

pub fn apply_mirror(url: &str, preset: &str, custom_prefix: &str) -> String {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://github.com/")
        || trimmed.starts_with("https://objects.githubusercontent.com/")
        || trimmed.starts_with("https://raw.githubusercontent.com/"))
    {
        return trimmed.to_string();
    }

    match preset {
        "ghfast" => format!("https://ghfast.top/{}", trimmed),
        "gh_proxy" => format!("https://gh-proxy.org/{}", trimmed),
        "custom" => {
            let prefix = custom_prefix.trim();
            if prefix.is_empty() {
                trimmed.to_string()
            } else if prefix.ends_with('/') {
                format!("{}{}", prefix, trimmed)
            } else {
                format!("{}/{}", prefix, trimmed)
            }
        }
        _ => trimmed.to_string(),
    }
}

pub fn resolve_best_mirror_url(url: &str, cfg: &AppConfig) -> String {
    let trimmed = url.trim();
    if !is_github_url(trimmed) {
        return trimmed.to_string();
    }

    if cfg.mirror_preset != "auto" && cfg.mirror_preset != "atomgit" {
        return apply_mirror(trimmed, &cfg.mirror_preset, &cfg.custom_mirror_prefix);
    }

    let mut candidates = vec![apply_mirror(trimmed, "github_direct", "")];
    for prefix in get_dynamic_mirror_prefixes().into_iter().take(4) {
        let cand = format!("{}{}", prefix, trimmed);
        if !candidates.contains(&cand) {
            candidates.push(cand);
        }
    }
    if !cfg.custom_mirror_prefix.trim().is_empty() {
        let custom = apply_mirror(trimmed, "custom", &cfg.custom_mirror_prefix);
        if !candidates.contains(&custom) {
            candidates.push(custom);
        }
    }

    let (tx, rx) = std::sync::mpsc::channel::<String>();
    for cand in candidates {
        let tx_c = tx.clone();
        std::thread::spawn(move || {
            if let Ok(client) = Client::builder()
                .timeout(Duration::from_secs(3))
                .user_agent("RustDeskTailscale")
                .build()
            {
                if let Ok(resp) = client.head(&cand).send() {
                    if resp.status().is_success() || resp.status().is_redirection() {
                        let _ = tx_c.send(cand);
                    }
                }
            }
        });
    }
    drop(tx);

    rx.recv_timeout(Duration::from_secs(4))
        .unwrap_or_else(|_| apply_mirror(trimmed, "ghfast", ""))
}

pub fn emit_progress(app: Option<&AppHandle>, ev: DownloadProgressEvent) {
    if let Some(handle) = app {
        let _ = handle.emit("download-progress", ev);
    }
}

fn http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(format!("RustDeskTailscale/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))
}

fn strip_html_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn extract_tag_text(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{}", tag);
    let close = format!("</{}>", tag);
    let start_pos = block.find(&open)?;
    let after_open = block[start_pos..].find('>')? + start_pos + 1;
    let end_pos = block[after_open..].find(&close)? + after_open;
    Some(block[after_open..end_pos].trim().to_string())
}

fn extract_link_href(block: &str) -> Option<String> {
    let pos = block.find("<link")?;
    let end = block[pos..].find('>')? + pos;
    let slice = &block[pos..end];
    let href_idx = slice.find("href=\"")? + 6;
    let href_end = slice[href_idx..].find('"')? + href_idx;
    Some(slice[href_idx..href_end].to_string())
}

pub fn parse_atom_releases_sorted(xml: &str, include_prerelease: bool) -> Vec<(Version, AtomRelease)> {
    let mut rest = xml;
    let mut candidates: Vec<(Version, AtomRelease)> = Vec::new();
    let mut seen_tags = std::collections::HashSet::new();
    while let Some(entry_start) = rest.find("<entry>") {
        let after_start = &rest[entry_start + 7..];
        let Some(entry_end) = after_start.find("</entry>") else {
            break;
        };
        let entry = &after_start[..entry_end];
        rest = &after_start[entry_end + 8..];

        let link = extract_link_href(entry).unwrap_or_default();
        let id_text = extract_tag_text(entry, "id").unwrap_or_default();
        let title = extract_tag_text(entry, "title").unwrap_or_default();

        let tag = link
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .or_else(|| id_text.rsplit('/').next())
            .unwrap_or(&title)
            .trim()
            .to_string();

        if tag.is_empty() || !seen_tags.insert(tag.clone()) {
            continue;
        }
        let ver_str = tag.trim_start_matches('v');
        let is_pre = ver_str.contains('-');
        if is_pre && !include_prerelease {
            continue;
        }

        let content_raw = extract_tag_text(entry, "content").unwrap_or_default();
        let decoded = content_raw
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&amp;", "&")
            .replace("&quot;", "\"");
        let notes = strip_html_tags(&decoded);
        let candidate = AtomRelease { tag: tag.clone(), notes, link };

        if let Some(parsed) = parse_semver(&tag) {
            candidates.push((parsed, candidate));
        }
    }
    // Sort strictly by SemVer descending so numeric prerelease segments compare as integers
    // (e.g. 0.6.0-beta.10 > 0.6.0-beta.9 > 0.6.0-beta.1, 0.6.0-alpha.10 > 0.6.0-alpha.9).
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates
}

pub fn parse_atom_releases(xml: &str, include_prerelease: bool) -> Option<AtomRelease> {
    if let Some((_, first)) = parse_atom_releases_sorted(xml, include_prerelease)
        .into_iter()
        .next()
    {
        return Some(first);
    }
    let mut rest = xml;
    while let Some(entry_start) = rest.find("<entry>") {
        let after_start = &rest[entry_start + 7..];
        let Some(entry_end) = after_start.find("</entry>") else {
            break;
        };
        let entry = &after_start[..entry_end];
        rest = &after_start[entry_end + 8..];

        let link = extract_link_href(entry).unwrap_or_default();
        let id_text = extract_tag_text(entry, "id").unwrap_or_default();
        let title = extract_tag_text(entry, "title").unwrap_or_default();

        let tag = link
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .or_else(|| id_text.rsplit('/').next())
            .unwrap_or(&title)
            .trim()
            .to_string();

        if tag.is_empty() {
            continue;
        }
        let ver_str = tag.trim_start_matches('v');
        if ver_str.contains('-') && !include_prerelease {
            continue;
        }
        let content_raw = extract_tag_text(entry, "content").unwrap_or_default();
        let decoded = content_raw
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&amp;", "&")
            .replace("&quot;", "\"");
        let notes = strip_html_tags(&decoded);
        return Some(AtomRelease { tag, notes, link });
    }
    None
}

pub fn parse_sha256sums(content: &str, filename: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(file_part) = parts.next() else {
            continue;
        };
        let clean_name = file_part.trim_start_matches('*');
        if clean_name == filename && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(hash.to_lowercase());
        }
    }
    None
}

pub fn verify_file_sha256(path: &Path, expected_hex: &str) -> Result<(), String> {
    let mut file =
        fs::File::open(path).map_err(|e| format!("Failed to open {} for SHA256 check: {}", path.display(), e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read file for SHA256: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual = format!("{:x}", hasher.finalize());
    if actual != expected_hex.to_lowercase() {
        return Err(format!(
            "SHA256 mismatch: expected {}, got {}",
            expected_hex, actual
        ));
    }
    Ok(())
}

fn strip_platform_tag_suffix(ver: &str) -> &str {
    const SUFFIXES: &[&str] = &[
        "-win-linux",
        "-linux-win",
        "-win-mac",
        "-mac-win",
        "-linux-mac",
        "-mac-linux",
        "-windows",
        "-macos",
        "-win",
        "-linux",
        "-mac",
    ];
    for suf in SUFFIXES {
        if ver.len() > suf.len() && ver[ver.len() - suf.len()..].eq_ignore_ascii_case(suf) {
            let prefix = &ver[..ver.len() - suf.len()];
            // Only strip when prefix is still a prerelease version (e.g. 0.6.0-alpha.4).
            if prefix.contains('-') {
                return prefix;
            }
        }
    }
    ver
}

fn parse_semver(tag: &str) -> Option<Version> {
    let stripped = strip_platform_tag_suffix(tag.trim().trim_start_matches('v'));
    Version::parse(stripped).ok()
}

fn expected_app_asset_name(ver_clean: &str) -> String {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    match os {
        "windows" => {
            if detect_runtime_mode() == RuntimeMode::Portable {
                format!("RustDeskTailscale-{}-win-x64-portable.zip", ver_clean)
            } else {
                format!("RustDeskTailscale-{}-win-x64-setup.exe", ver_clean)
            }
        }
        "linux" => {
            if std::env::var_os("APPIMAGE").is_some() {
                format!("RustDeskTailscale-{}-linux-x86_64.AppImage", ver_clean)
            } else {
                format!("RustDeskTailscale-{}-linux-amd64.deb", ver_clean)
            }
        }
        "macos" => {
            if arch == "aarch64" {
                format!("RustDeskTailscale-{}-macos-arm64.dmg", ver_clean)
            } else {
                format!("RustDeskTailscale-{}-macos-x64.dmg", ver_clean)
            }
        }
        _ => format!("RustDeskTailscale-{}-win-x64-setup.exe", ver_clean),
    }
}

fn parse_github_api_releases(
    list: &[Value],
    current_str: &str,
    current_ver: &Version,
    include_prerelease: bool,
    expected_asset_fn: impl Fn(&str) -> String,
) -> Option<UpdateCheckResult> {
    let releases_page = format!("https://github.com/{}/releases", APP_REPO);
    let mut best: Option<(Version, UpdateCheckResult)> = None;
    for rel in list {
        let draft = rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false);
        let pre = rel
            .get("prerelease")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if draft || (pre && !include_prerelease) {
            continue;
        }
        let tag = rel
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let Some(latest_ver) = parse_semver(&tag) else {
            continue;
        };
        let ver_clean = tag.trim_start_matches('v').to_string();
        let expected_name = expected_asset_fn(&ver_clean);

        let mut asset_name = None;
        let mut asset_url = None;
        let mut sha_url = None;

        let empty_assets = rel
            .get("assets")
            .and_then(|v| v.as_array())
            .map(|a| a.is_empty())
            .unwrap_or(true);
        if empty_assets {
            continue;
        }

        if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
            for a in assets {
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let url = a
                    .get("browser_download_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if name == "SHA256SUMS.txt" {
                    sha_url = Some(url.to_string());
                }
                if name == expected_name {
                    asset_name = Some(name.to_string());
                    asset_url = Some(url.to_string());
                }
            }
        }

        // Skip partial-platform prereleases that don't include an asset for the current OS.
        if pre && asset_name.is_none() {
            continue;
        }

        let replace = match &best {
            None => true,
            Some((best_ver, _)) => latest_ver > *best_ver,
        };
        if replace {
            let notes = rel
                .get("body")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let html_url = rel
                .get("html_url")
                .and_then(|v| v.as_str())
                .unwrap_or(&releases_page)
                .to_string();

            best = Some((
                latest_ver.clone(),
                UpdateCheckResult {
                    current_version: current_str.to_string(),
                    latest_version: strip_platform_tag_suffix(&ver_clean).to_string(),
                    has_update: latest_ver > *current_ver,
                    is_prerelease: pre,
                    source: "github-api".to_string(),
                    asset_name,
                    asset_url,
                    sha256sums_url: sha_url,
                    release_notes: notes,
                    release_page_url: html_url,
                    error: None,
                },
            ));
        }
    }
    best.map(|(_, r)| r)
}

fn check_github_api_update(
    client: &Client,
    current_str: &str,
    current_ver: &Version,
    include_prerelease: bool,
) -> Option<UpdateCheckResult> {
    let api_url = format!("https://api.github.com/repos/{}/releases?per_page=30", APP_REPO);
    let resp = client.get(&api_url).send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let Value::Array(list) = resp.json::<Value>().ok()? else {
        return None;
    };
    parse_github_api_releases(
        &list,
        current_str,
        current_ver,
        include_prerelease,
        expected_app_asset_name,
    )
}

fn parse_atomgit_releases(
    list: &[Value],
    current_str: &str,
    current_ver: &Version,
    expected_asset_fn: impl Fn(&str) -> String,
) -> Option<UpdateCheckResult> {
    let releases_page = format!("https://gitcode.com/{}/releases", ATOMGIT_REPO);
    let mut best: Option<(Version, UpdateCheckResult)> = None;

    for rel in list {
        let draft = rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false);
        let pre = rel
            .get("prerelease")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if draft || pre {
            continue;
        }
        let tag = rel
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if tag.contains('-') {
            continue;
        }
        let Some(latest_ver) = parse_semver(&tag) else {
            continue;
        };
        let ver_clean = tag.trim_start_matches('v').to_string();
        let expected_name = expected_asset_fn(&ver_clean);

        let mut asset_name = None;
        let mut asset_url = None;
        let mut sha_url = None;
        let mut has_attach = false;

        if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
            for a in assets {
                let kind = a.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if kind == "source" {
                    continue;
                }
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let url = a
                    .get("browser_download_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if name.is_empty() || url.is_empty() {
                    continue;
                }
                has_attach = true;
                if name == "SHA256SUMS.txt" {
                    sha_url = Some(url.to_string());
                }
                if name == expected_name {
                    asset_name = Some(name.to_string());
                    asset_url = Some(url.to_string());
                }
            }
        }
        if !has_attach {
            continue;
        }

        let replace = match &best {
            None => true,
            Some((best_ver, _)) => latest_ver > *best_ver,
        };
        if replace {
            let notes = rel
                .get("body")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let candidate = UpdateCheckResult {
                current_version: current_str.to_string(),
                latest_version: ver_clean,
                has_update: latest_ver > *current_ver,
                is_prerelease: false,
                source: "atomgit".to_string(),
                asset_name,
                asset_url,
                sha256sums_url: sha_url,
                release_notes: notes,
                release_page_url: releases_page.clone(),
                error: None,
            };
            best = Some((latest_ver, candidate));
        }
    }

    best.map(|(_, r)| r)
}

fn check_atomgit_update(
    client: &Client,
    current_str: &str,
    current_ver: &Version,
) -> Option<UpdateCheckResult> {
    let api_url = format!(
        "https://api.gitcode.com/api/v5/repos/{}/releases?per_page=30",
        ATOMGIT_REPO
    );
    let resp = client.get(&api_url).send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let Value::Array(list) = resp.json::<Value>().ok()? else {
        return None;
    };
    parse_atomgit_releases(&list, current_str, current_ver, expected_app_asset_name)
}

pub fn build_mirror_candidates(url: &str, cfg: &AppConfig) -> Vec<String> {
    let trimmed = url.trim();
    if !is_github_url(trimmed) {
        return vec![trimmed.to_string()];
    }
    let mut list = Vec::new();
    let mut push_unique = |cand: String| {
        if !cand.is_empty() && !list.contains(&cand) {
            list.push(cand);
        }
    };
    push_unique(resolve_best_mirror_url(trimmed, cfg));
    if !cfg.custom_mirror_prefix.trim().is_empty() {
        push_unique(apply_mirror(trimmed, "custom", &cfg.custom_mirror_prefix));
    }
    for prefix in get_dynamic_mirror_prefixes() {
        push_unique(format!("{}{}", prefix, trimmed));
    }
    for preset in ["ghfast", "gh_proxy"] {
        push_unique(apply_mirror(trimmed, preset, ""));
    }
    push_unique(trimmed.to_string());
    list
}

fn select_best_atom_release(
    candidates: &[(Version, AtomRelease)],
    current_str: &str,
    current_ver: &Version,
    src_label: &str,
    releases_page: &str,
    expected_asset_fn: impl Fn(&str) -> String,
    asset_exists_fn: impl Fn(&str) -> bool,
) -> Option<UpdateCheckResult> {
    if candidates.is_empty() {
        return None;
    }

    for (latest_ver, atom) in candidates {
        let ver_clean = atom.tag.trim_start_matches('v').to_string();
        let expected_name = expected_asset_fn(&ver_clean);
        let base_dl = format!(
            "https://github.com/{}/releases/download/{}",
            APP_REPO, atom.tag
        );
        let raw_asset_url = format!("{}/{}", base_dl, expected_name);
        let page_url = if atom.link.is_empty() {
            releases_page.to_string()
        } else {
            atom.link.clone()
        };

        if latest_ver > current_ver {
            // Skip tags whose asset returns HTTP 404 (e.g. still building or partial-platform release).
            if !asset_exists_fn(&raw_asset_url) {
                continue;
            }
            return Some(UpdateCheckResult {
                current_version: current_str.to_string(),
                latest_version: strip_platform_tag_suffix(&ver_clean).to_string(),
                has_update: true,
                is_prerelease: atom.tag.contains('-'),
                source: src_label.to_string(),
                asset_name: Some(expected_name),
                asset_url: Some(raw_asset_url),
                sha256sums_url: Some(format!("{}/SHA256SUMS.txt", base_dl)),
                release_notes: atom.notes.clone(),
                release_page_url: page_url,
                error: None,
            });
        }

        if latest_ver == current_ver {
            return Some(UpdateCheckResult {
                current_version: current_str.to_string(),
                latest_version: current_str.to_string(),
                has_update: false,
                is_prerelease: current_str.contains('-'),
                source: src_label.to_string(),
                asset_name: Some(expected_name),
                asset_url: Some(raw_asset_url),
                sha256sums_url: Some(format!("{}/SHA256SUMS.txt", base_dl)),
                release_notes: atom.notes.clone(),
                release_page_url: page_url,
                error: None,
            });
        }

        // candidates are strictly sorted descending by SemVer, so once < current_ver no newer release exists.
        return Some(UpdateCheckResult {
            current_version: current_str.to_string(),
            latest_version: current_str.to_string(),
            has_update: false,
            is_prerelease: current_str.contains('-'),
            source: src_label.to_string(),
            asset_name: None,
            asset_url: None,
            sha256sums_url: None,
            release_notes: String::new(),
            release_page_url: releases_page.to_string(),
            error: None,
        });
    }

    // All newer candidates returned 404 (not built yet): never report a mismatched newer version as "up to date".
    Some(UpdateCheckResult {
        current_version: current_str.to_string(),
        latest_version: current_str.to_string(),
        has_update: false,
        is_prerelease: current_str.contains('-'),
        source: src_label.to_string(),
        asset_name: None,
        asset_url: None,
        sha256sums_url: None,
        release_notes: String::new(),
        release_page_url: releases_page.to_string(),
        error: None,
    })
}

fn check_github_atom_update(
    client: &Client,
    cfg: &AppConfig,
    current_str: &str,
    current_ver: &Version,
) -> Option<UpdateCheckResult> {
    let releases_page = format!("https://github.com/{}/releases", APP_REPO);
    let atom_direct = format!("https://github.com/{}/releases.atom", APP_REPO);
    let mut attempts = vec![("github-atom".to_string(), atom_direct.clone())];

    if cfg.mirror_preset == "auto" || cfg.mirror_preset == "atomgit" {
        if let Some(first_prefix) = get_dynamic_mirror_prefixes().into_iter().next() {
            attempts.push(("mirror-atom".to_string(), format!("{}{}", first_prefix, atom_direct)));
        }
    } else {
        let atom_mirror = apply_mirror(&atom_direct, &cfg.mirror_preset, &cfg.custom_mirror_prefix);
        if atom_mirror != atom_direct {
            attempts.push(("mirror-atom".to_string(), atom_mirror));
        }
    }

    let head_client = http_client(4).ok();

    for (src_label, url) in attempts {
        if let Ok(resp) = client.get(&url).send() {
            if resp.status().is_success() {
                if let Ok(xml) = resp.text() {
                    let candidates = parse_atom_releases_sorted(&xml, cfg.include_prerelease);
                    if let Some(result) = select_best_atom_release(
                        &candidates,
                        current_str,
                        current_ver,
                        &src_label,
                        &releases_page,
                        expected_app_asset_name,
                        |asset_url| {
                            if let Some(hc) = &head_client {
                                if let Ok(head_resp) = hc.head(asset_url).send() {
                                    return head_resp.status().as_u16() != 404;
                                }
                            }
                            true
                        },
                    ) {
                        return Some(result);
                    }
                }
            }
        }
    }
    None
}

pub fn normalize_semver_triple(raw: &str) -> Option<(String, Version)> {
    let trimmed = raw
        .trim()
        .trim_start_matches('v')
        .split(|c: char| c == '-' || c == '+' || c.is_whitespace())
        .next()?
        .trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut parts = trimmed.split('.').filter(|s| !s.is_empty());
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let ver = Version::new(major, minor, patch);
    Some((ver.to_string(), ver))
}

pub fn parse_tailscale_pkgs_latest(body: &str) -> Option<String> {
    let val: Value = serde_json::from_str(body).ok()?;
    let raw = val
        .get("Version")
        .and_then(|v| v.as_str())
        .or_else(|| val.get("TarballsVersion").and_then(|v| v.as_str()))?;
    normalize_semver_triple(raw).map(|(s, _)| s)
}

fn build_companion_component(
    name: &str,
    installed: bool,
    current_raw: Option<&str>,
    latest_res: Result<String, String>,
    release_page_url: &str,
) -> CompanionComponentUpdate {
    let cur_norm = current_raw.and_then(normalize_semver_triple);
    let cur_str = cur_norm.as_ref().map(|(s, _)| s.clone());
    match latest_res {
        Ok(latest_raw) => {
            let latest_norm = normalize_semver_triple(&latest_raw);
            let latest_str = latest_norm.as_ref().map(|(s, _)| s.clone());
            let has_update = match (&cur_norm, &latest_norm) {
                (Some((_, cur_v)), Some((_, lat_v))) if installed => lat_v > cur_v,
                _ => false,
            };
            CompanionComponentUpdate {
                name: name.to_string(),
                installed,
                current_version: cur_str,
                latest_version: latest_str,
                has_update,
                release_page_url: release_page_url.to_string(),
                error: None,
            }
        }
        Err(e) => CompanionComponentUpdate {
            name: name.to_string(),
            installed,
            current_version: cur_str,
            latest_version: None,
            has_update: false,
            release_page_url: release_page_url.to_string(),
            error: Some(e),
        },
    }
}

fn fetch_latest_rustdesk_version(client: &Client, cfg: &AppConfig) -> Result<String, String> {
    let api_url = format!("https://api.github.com/repos/{}/releases/latest", RUSTDESK_REPO);
    if let Ok(resp) = client.get(&api_url).send() {
        if resp.status().is_success() {
            if let Ok(rel) = resp.json::<Value>() {
                let pre = rel.get("prerelease").and_then(|v| v.as_bool()).unwrap_or(false);
                let draft = rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false);
                if !pre && !draft {
                    if let Some(tag) = rel.get("tag_name").and_then(|v| v.as_str()) {
                        if let Some((ver, _)) = normalize_semver_triple(tag) {
                            return Ok(ver);
                        }
                    }
                }
            }
        }
    }

    let atom_raw = format!("https://github.com/{}/releases.atom", RUSTDESK_REPO);
    for atom_url in build_mirror_candidates(&atom_raw, cfg) {
        if let Ok(resp) = client.get(&atom_url).send() {
            if resp.status().is_success() {
                if let Ok(xml) = resp.text() {
                    if let Some(atom) = parse_atom_releases(&xml, false) {
                        if let Some((ver, _)) = normalize_semver_triple(&atom.tag) {
                            return Ok(ver);
                        }
                    }
                }
            }
        }
    }
    Err("Failed to fetch latest RustDesk release version.".to_string())
}

pub fn check_companion_updates(
    cfg: &AppConfig,
    ts_installed: bool,
    ts_local: Option<&str>,
    rd_installed: bool,
    rd_local: Option<&str>,
) -> CompanionUpdateCheckResult {
    let client = match http_client(10) {
        Ok(c) => c,
        Err(e) => {
            return CompanionUpdateCheckResult {
                tailscale: build_companion_component(
                    "Tailscale",
                    ts_installed,
                    ts_local,
                    Err(e.clone()),
                    "https://tailscale.com/changelog",
                ),
                rustdesk: build_companion_component(
                    "RustDesk",
                    rd_installed,
                    rd_local,
                    Err(e),
                    "https://github.com/rustdesk/rustdesk/releases/latest",
                ),
            };
        }
    };

    let ts_latest = match client
        .get("https://pkgs.tailscale.com/stable/?mode=json")
        .send()
    {
        Ok(resp) if resp.status().is_success() => match resp.text() {
            Ok(body) => parse_tailscale_pkgs_latest(&body)
                .ok_or_else(|| "Failed to parse Tailscale version metadata.".to_string()),
            Err(e) => Err(e.to_string()),
        },
        Ok(resp) => Err(format!("Tailscale metadata HTTP {}", resp.status().as_u16())),
        Err(e) => Err(e.to_string()),
    };

    let rd_latest = fetch_latest_rustdesk_version(&client, cfg);

    CompanionUpdateCheckResult {
        tailscale: build_companion_component(
            "Tailscale",
            ts_installed,
            ts_local,
            ts_latest,
            "https://tailscale.com/changelog",
        ),
        rustdesk: build_companion_component(
            "RustDesk",
            rd_installed,
            rd_local,
            rd_latest,
            "https://github.com/rustdesk/rustdesk/releases/latest",
        ),
    }
}

pub fn check_app_update(cfg: &AppConfig) -> UpdateCheckResult {
    let current_str = env!("CARGO_PKG_VERSION").to_string();
    let current_ver = parse_semver(&current_str).unwrap_or_else(|| Version::new(0, 2, 0));
    let releases_page = if cfg.mirror_preset == "atomgit" {
        format!("https://gitcode.com/{}/releases", ATOMGIT_REPO)
    } else {
        format!("https://github.com/{}/releases", APP_REPO)
    };

    let client = match http_client(12) {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheckResult {
                current_version: current_str.clone(),
                latest_version: current_str,
                has_update: false,
                is_prerelease: false,
                source: "error".to_string(),
                asset_name: None,
                asset_url: None,
                sha256sums_url: None,
                release_notes: String::new(),
                release_page_url: releases_page,
                error: Some(e),
            };
        }
    };

    // When prereleases are enabled, always prefer GitHub/mirror sources first (AtomGit only mirrors stable).
    if cfg.include_prerelease {
        if let Some(res) = check_github_api_update(&client, &current_str, &current_ver, true) {
            return res;
        }
        if let Some(res) = check_github_atom_update(&client, cfg, &current_str, &current_ver) {
            return res;
        }
        if let Some(res) = check_atomgit_update(&client, &current_str, &current_ver) {
            return res;
        }
    } else if cfg.mirror_preset == "atomgit" {
        if let Some(res) = check_atomgit_update(&client, &current_str, &current_ver) {
            return res;
        }
        if let Some(res) = check_github_api_update(&client, &current_str, &current_ver, false) {
            return res;
        }
        if let Some(res) = check_github_atom_update(&client, cfg, &current_str, &current_ver) {
            return res;
        }
    } else if cfg.mirror_preset == "auto" {
        let (tx, rx) = std::sync::mpsc::channel::<Option<UpdateCheckResult>>();
        let cur_s1 = current_str.clone();
        let cur_v1 = current_ver.clone();
        let tx1 = tx.clone();
        std::thread::spawn(move || {
            let res = http_client(6)
                .ok()
                .and_then(|c| check_github_api_update(&c, &cur_s1, &cur_v1, false));
            let _ = tx1.send(res);
        });
        let cur_s2 = current_str.clone();
        let cur_v2 = current_ver.clone();
        let tx2 = tx.clone();
        std::thread::spawn(move || {
            let res = http_client(6)
                .ok()
                .and_then(|c| check_atomgit_update(&c, &cur_s2, &cur_v2));
            let _ = tx2.send(res);
        });
        drop(tx);

        for _ in 0..2 {
            if let Ok(Some(res)) = rx.recv_timeout(Duration::from_secs(7)) {
                return res;
            }
        }
        if let Some(res) = check_github_atom_update(&client, cfg, &current_str, &current_ver) {
            return res;
        }
    } else {
        if let Some(res) = check_github_api_update(&client, &current_str, &current_ver, false) {
            return res;
        }
        if let Some(res) = check_github_atom_update(&client, cfg, &current_str, &current_ver) {
            return res;
        }
        if let Some(res) = check_atomgit_update(&client, &current_str, &current_ver) {
            return res;
        }
    }

    UpdateCheckResult {
        current_version: current_str.clone(),
        latest_version: current_str,
        has_update: false,
        is_prerelease: false,
        source: "offline".to_string(),
        asset_name: None,
        asset_url: None,
        sha256sums_url: None,
        release_notes: String::new(),
        release_page_url: releases_page,
        error: Some("Unable to reach GitHub Releases, AtomGit, or selected mirror.".to_string()),
    }
}

fn download_to_file_with_progress(
    app: Option<&AppHandle>,
    task_id: &str,
    filename: &str,
    client: &Client,
    url: &str,
    dest: &Path,
) -> Result<(), String> {
    emit_progress(
        app,
        DownloadProgressEvent {
            task_id: task_id.to_string(),
            filename: filename.to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: None,
            speed_bps: 0.0,
            stage: "downloading".to_string(),
            message: Some(url.to_string()),
        },
    );

    let mut resp = client
        .get(url)
        .send()
        .map_err(|e| format!("Download failed ({}): {}", url, e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let hint = if status.as_u16() == 404 {
            " (Release assets may still be building on GitHub Actions or not synced on the mirror yet)"
        } else {
            ""
        };
        return Err(format!("HTTP {} downloading {}{}", status, url, hint));
    }

    let total_bytes = resp.content_length();
    let mut out =
        fs::File::create(dest).map_err(|e| format!("Failed to create {}: {}", dest.display(), e))?;
    let mut buf = [0u8; 65536];
    let mut downloaded: u64 = 0;
    let start = Instant::now();
    let mut last_emit = Instant::now();

    loop {
        let n = resp
            .read(&mut buf)
            .map_err(|e| format!("Read stream error: {}", e))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n])
            .map_err(|e| format!("Write file error: {}", e))?;
        downloaded += n as u64;

        if last_emit.elapsed() >= Duration::from_millis(120) {
            let secs = start.elapsed().as_secs_f64().max(0.05);
            let speed_bps = downloaded as f64 / secs;
            let percent = total_bytes.map(|t| ((downloaded as f64 / t as f64) * 100.0).min(100.0));
            emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: task_id.to_string(),
                    filename: filename.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent,
                    speed_bps,
                    stage: "downloading".to_string(),
                    message: None,
                },
            );
            last_emit = Instant::now();
        }
    }

    let secs = start.elapsed().as_secs_f64().max(0.05);
    emit_progress(
        app,
        DownloadProgressEvent {
            task_id: task_id.to_string(),
            filename: filename.to_string(),
            downloaded_bytes: downloaded,
            total_bytes: total_bytes.or(Some(downloaded)),
            percent: Some(100.0),
            speed_bps: downloaded as f64 / secs,
            stage: "downloading".to_string(),
            message: None,
        },
    );
    Ok(())
}

pub fn download_and_apply_update(
    app: Option<&AppHandle>,
    asset_url: &str,
    asset_name: &str,
    sha256sums_url: Option<&str>,
    cfg: &AppConfig,
) -> ActionResult {
    let client = match http_client(180) {
        Ok(c) => c,
        Err(e) => return ActionResult::err("Failed to initialize downloader.", Some(e)),
    };

    let candidates = build_mirror_candidates(asset_url, cfg);
    let temp_dir = std::env::temp_dir().join("RustDeskTailscaleUpdate");
    let _ = fs::create_dir_all(&temp_dir);
    let dest_path = temp_dir.join(asset_name);

    let mut last_err = String::new();
    let mut downloaded_ok = false;
    for dl_url in candidates {
        match download_to_file_with_progress(app, "app-update", asset_name, &client, &dl_url, &dest_path) {
            Ok(()) => {
                downloaded_ok = true;
                break;
            }
            Err(e) => {
                let _ = fs::remove_file(&dest_path);
                last_err = e;
            }
        }
    }

    if !downloaded_ok {
        emit_progress(
            app,
            DownloadProgressEvent {
                task_id: "app-update".to_string(),
                filename: asset_name.to_string(),
                downloaded_bytes: 0,
                total_bytes: None,
                percent: None,
                speed_bps: 0.0,
                stage: "error".to_string(),
                message: Some(last_err.clone()),
            },
        );
        return ActionResult::err("Failed to download update package.", Some(last_err));
    }

    emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "app-update".to_string(),
            filename: asset_name.to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: Some(100.0),
            speed_bps: 0.0,
            stage: "verifying".to_string(),
            message: None,
        },
    );

    if let Some(sha_url) = sha256sums_url {
        let mirror_sha = resolve_best_mirror_url(sha_url, cfg);
        if let Ok(resp) = client.get(&mirror_sha).send() {
            if resp.status().is_success() {
                if let Ok(txt) = resp.text() {
                    if let Some(expected) = parse_sha256sums(&txt, asset_name) {
                        if let Err(e) = verify_file_sha256(&dest_path, &expected) {
                            let _ = fs::remove_file(&dest_path);
                            emit_progress(
                                app,
                                DownloadProgressEvent {
                                    task_id: "app-update".to_string(),
                                    filename: asset_name.to_string(),
                                    downloaded_bytes: 0,
                                    total_bytes: None,
                                    percent: None,
                                    speed_bps: 0.0,
                                    stage: "error".to_string(),
                                    message: Some(e.clone()),
                                },
                            );
                            return ActionResult::err("Update package checksum verification failed.", Some(e));
                        }
                    }
                }
            }
        }
    }

    emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "app-update".to_string(),
            filename: asset_name.to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: Some(100.0),
            speed_bps: 0.0,
            stage: "installing".to_string(),
            message: None,
        },
    );

    #[cfg(target_os = "windows")]
    {
        if detect_runtime_mode() == RuntimeMode::Portable && asset_name.ends_with(".zip") {
            let current_exe = match std::env::current_exe() {
                Ok(p) => p,
                Err(e) => return ActionResult::err("Cannot resolve executable path.", Some(e.to_string())),
            };
            let target_dir = exe_dir();
            let ps_script = temp_dir.join("apply_portable_update.ps1");
            let pid = std::process::id();
            let script_body = format!(
                r#"$ErrorActionPreference = 'Stop'
$pidToWait = {pid}
for ($i = 0; $i -lt 60; $i++) {{
    if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) {{ break }}
    Start-Sleep -Milliseconds 300
}}
$extractDir = '{extract}'
if (Test-Path $extractDir) {{ Remove-Item -Recurse -Force $extractDir }}
Expand-Archive -Path '{zip}' -DestinationPath $extractDir -Force
$newExe = Get-ChildItem -Path $extractDir -Filter '*.exe' | Select-Object -First 1
if (-not $newExe) {{ throw 'No executable found in portable archive.' }}
Copy-Item -Path $newExe.FullName -Destination '{exe}' -Force
$newLocales = Join-Path $extractDir 'locales'
if (Test-Path $newLocales) {{
    New-Item -ItemType Directory -Force '{locales}' | Out-Null
    Copy-Item -Path (Join-Path $newLocales '*.json') -Destination '{locales}' -Force
}}
Start-Process -FilePath '{exe}'
"#,
                pid = pid,
                extract = temp_dir.join("extracted").to_string_lossy().replace('\'', "''"),
                zip = dest_path.to_string_lossy().replace('\'', "''"),
                exe = current_exe.to_string_lossy().replace('\'', "''"),
                locales = target_dir.join("locales").to_string_lossy().replace('\'', "''"),
            );
            if let Err(e) = fs::write(&ps_script, script_body) {
                return ActionResult::err("Failed to write portable updater script.", Some(e.to_string()));
            }
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            match Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-WindowStyle",
                    "Hidden",
                    "-File",
                    &ps_script.to_string_lossy(),
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
            {
                Ok(_) => ActionResult::ok("PORTABLE_UPDATE_READY", Some(dest_path.to_string_lossy().to_string())),
                Err(e) => ActionResult::err("Failed to launch portable updater.", Some(e.to_string())),
            }
        } else {
            match Command::new(&dest_path).arg("/UPDATE").spawn() {
                Ok(_) => ActionResult::ok("INSTALLER_LAUNCHED", Some(dest_path.to_string_lossy().to_string())),
                Err(e) => ActionResult::err("Failed to launch downloaded installer.", Some(e.to_string())),
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        if asset_name.ends_with(".deb") {
            let res = platform::install_local_deb_package(&dest_path);
            let _ = fs::remove_file(&dest_path);
            if !res.success {
                emit_progress(
                    app,
                    DownloadProgressEvent {
                        task_id: "app-update".to_string(),
                        filename: asset_name.to_string(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                        percent: None,
                        speed_bps: 0.0,
                        stage: "error".to_string(),
                        message: Some(res.message.clone()),
                    },
                );
                return res;
            }
            emit_progress(
                app,
                DownloadProgressEvent {
                    task_id: "app-update".to_string(),
                    filename: asset_name.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    percent: Some(100.0),
                    speed_bps: 0.0,
                    stage: "done".to_string(),
                    message: None,
                },
            );
            let relaunch_bin = if Path::new("/usr/bin/rustdesk-tailscale").exists() {
                "/usr/bin/rustdesk-tailscale".to_string()
            } else {
                std::env::current_exe()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|_| "rustdesk-tailscale".to_string())
            };
            let esc = relaunch_bin.replace('\'', "'\\''");
            let _ = Command::new("sh")
                .args(["-c", &format!("sleep 1; exec '{}' >/dev/null 2>&1 &", esc)])
                .spawn();
            return ActionResult::ok("INSTALLER_LAUNCHED", None);
        }

        if asset_name.ends_with(".AppImage") {
            if let Ok(target_appimage) = std::env::var("APPIMAGE") {
                if !target_appimage.trim().is_empty() {
                    let pid = std::process::id();
                    let script_path = temp_dir.join("apply_appimage_update.sh");
                    let new_esc = dest_path.to_string_lossy().replace('\'', "'\\''");
                    let old_esc = target_appimage.replace('\'', "'\\''");
                    let script_body = format!(
                        r#"#!/bin/sh
i=0
while kill -0 {pid} 2>/dev/null && [ $i -lt 60 ]; do
  sleep 0.25
  i=$((i + 1))
done
chmod +x '{new}'
mv -f '{new}' '{old}'
chmod +x '{old}'
exec '{old}' >/dev/null 2>&1 &
"#,
                        pid = pid,
                        new = new_esc,
                        old = old_esc
                    );
                    if let Err(e) = fs::write(&script_path, script_body) {
                        return ActionResult::err(
                            "Failed to write AppImage updater script.",
                            Some(e.to_string()),
                        );
                    }
                    let _ = Command::new("chmod").args(["+x", &script_path.to_string_lossy()]).status();
                    match Command::new("/bin/sh").arg(&script_path).spawn() {
                        Ok(_) => {
                            return ActionResult::ok(
                                "PORTABLE_UPDATE_READY",
                                Some(target_appimage),
                            )
                        }
                        Err(e) => {
                            return ActionResult::err(
                                "Failed to launch AppImage updater.",
                                Some(e.to_string()),
                            )
                        }
                    }
                }
            }
        }

        let _ = platform::open_folder(&temp_dir);
        ActionResult::ok(
            format!("Update downloaded to {}", dest_path.display()),
            None,
        )
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = platform::open_folder(&temp_dir);
        ActionResult::ok(
            format!("Update downloaded to {}", dest_path.display()),
            None,
        )
    }
}

fn select_rustdesk_asset_from_list(
    assets: &[Value],
    preferred_exts: &[&str],
) -> Option<(String, String)> {
    for ext in preferred_exts {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name.ends_with(ext) && !name.contains("sciter") {
                if let Some(url) = a.get("browser_download_url").and_then(|v| v.as_str()) {
                    return Some((url.to_string(), name.to_string()));
                }
            }
        }
    }
    None
}

fn resolve_rustdesk_asset(
    cfg: &AppConfig,
    preferred_exts: &[&str],
    fallback_suffix: &str,
) -> Result<(String, String), String> {
    let meta_client = http_client(12)?;
    let api_url = format!("https://api.github.com/repos/{}/releases/latest", RUSTDESK_REPO);
    let mut chosen_url: Option<String> = None;
    let mut chosen_name: Option<String> = None;

    if let Ok(resp) = meta_client.get(&api_url).send() {
        if resp.status().is_success() {
            if let Ok(rel) = resp.json::<Value>() {
                if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
                    if let Some((url, name)) =
                        select_rustdesk_asset_from_list(assets, preferred_exts)
                    {
                        chosen_url = Some(url);
                        chosen_name = Some(name);
                    }
                }
            }
        }
    }

    if chosen_url.is_none() {
        let atom_raw = format!("https://github.com/{}/releases.atom", RUSTDESK_REPO);
        let atom_url = resolve_best_mirror_url(&atom_raw, cfg);
        if let Ok(resp) = meta_client.get(&atom_url).send() {
            if resp.status().is_success() {
                if let Ok(xml) = resp.text() {
                    if let Some(atom) = parse_atom_releases(&xml, false) {
                        let ver = atom.tag.trim_start_matches('v');
                        let name = format!("rustdesk-{}-{}", ver, fallback_suffix);
                        chosen_url = Some(format!(
                            "https://github.com/{}/releases/download/{}/{}",
                            RUSTDESK_REPO, atom.tag, name
                        ));
                        chosen_name = Some(name);
                    }
                }
            }
        }
    }

    let raw_url = chosen_url.ok_or_else(|| "Could not resolve RustDesk release asset.".to_string())?;
    let name = chosen_name.unwrap_or_else(|| format!("rustdesk-{}", fallback_suffix));
    Ok((raw_url, name))
}

#[allow(dead_code)]
pub fn download_rustdesk_win_installer(
    app: Option<&AppHandle>,
    cfg: &AppConfig,
) -> Result<PathBuf, String> {
    emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-rd".to_string(),
            filename: "RustDesk".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: None,
            speed_bps: 0.0,
            stage: "resolving".to_string(),
            message: None,
        },
    );

    let (exts, fallback): (&[&str], &str) = if std::env::consts::ARCH == "aarch64" {
        (&["aarch64.msi", "aarch64.exe"], "aarch64.msi")
    } else {
        (&["x86_64.msi", "x86_64.exe"], "x86_64.msi")
    };
    let (raw_url, name) = resolve_rustdesk_asset(cfg, exts, fallback)?;
    let dl_client = http_client(240)?;
    let dest = std::env::temp_dir().join(&name);
    let mut last_err = String::new();
    for dl_url in build_mirror_candidates(&raw_url, cfg) {
        match download_to_file_with_progress(app, "install-rd", &name, &dl_client, &dl_url, &dest) {
            Ok(()) => return Ok(dest),
            Err(e) => {
                let _ = fs::remove_file(&dest);
                last_err = e;
            }
        }
    }
    Err(if last_err.is_empty() {
        "Failed to download RustDesk Windows installer.".to_string()
    } else {
        last_err
    })
}

#[allow(dead_code)]
pub fn download_rustdesk_linux_deb(
    app: Option<&AppHandle>,
    cfg: &AppConfig,
) -> Result<PathBuf, String> {
    emit_progress(
        app,
        DownloadProgressEvent {
            task_id: "install-rd".to_string(),
            filename: "RustDesk".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: None,
            speed_bps: 0.0,
            stage: "resolving".to_string(),
            message: None,
        },
    );

    let (exts, fallback): (&[&str], &str) = if std::env::consts::ARCH == "aarch64" {
        (&["aarch64.deb"], "aarch64.deb")
    } else {
        (&["x86_64.deb"], "x86_64.deb")
    };
    let (raw_url, name) = resolve_rustdesk_asset(cfg, exts, fallback)?;
    let dl_client = http_client(240)?;
    let dest = std::env::temp_dir().join(&name);
    let mut last_err = String::new();
    for dl_url in build_mirror_candidates(&raw_url, cfg) {
        match download_to_file_with_progress(app, "install-rd", &name, &dl_client, &dl_url, &dest) {
            Ok(()) => return Ok(dest),
            Err(e) => {
                let _ = fs::remove_file(&dest);
                last_err = e;
            }
        }
    }
    Err(if last_err.is_empty() {
        "Failed to download RustDesk Linux package.".to_string()
    } else {
        last_err
    })
}

#[allow(dead_code)]
pub fn download_tailscale_win_installer(app: Option<&AppHandle>) -> Result<PathBuf, String> {
    let url = "https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi";
    let name = "tailscale-setup-latest-amd64.msi";
    let dl_client = http_client(240)?;
    let dest = std::env::temp_dir().join(name);
    download_to_file_with_progress(app, "install-ts", name, &dl_client, url, &dest)?;
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_mirrors_only_to_github_urls() {
        let gh = "https://github.com/yuzhoujun/RustDeskTailscale/releases/download/v0.1.0/app.exe";
        assert_eq!(apply_mirror(gh, "github_direct", ""), gh);
        assert_eq!(apply_mirror(gh, "ghfast", ""), format!("https://ghfast.top/{}", gh));
        assert_eq!(apply_mirror(gh, "gh_proxy", ""), format!("https://gh-proxy.org/{}", gh));
        assert_eq!(
            apply_mirror(gh, "custom", "https://mirror.example.com"),
            format!("https://mirror.example.com/{}", gh)
        );
        let non_gh = "https://pkgs.tailscale.com/stable/tailscale-setup.msi";
        assert_eq!(apply_mirror(non_gh, "ghfast", ""), non_gh);
    }

    #[test]
    fn parses_atom_releases_and_skips_prerelease_by_default() {
        let xml = r#"<feed>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.3.0-beta.1</id>
            <link rel="alternate" type="text/html" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.3.0-beta.1"/>
            <title>v0.3.0-beta.1</title>
            <content type="html">&lt;p&gt;Beta notes&lt;/p&gt;</content>
          </entry>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.2.0</id>
            <link rel="alternate" type="text/html" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.2.0"/>
            <title>v0.2.0</title>
            <content type="html">&lt;ul&gt;&lt;li&gt;Mirror support&lt;/li&gt;&lt;/ul&gt;</content>
          </entry>
        </feed>"#;

        let stable = parse_atom_releases(xml, false).unwrap();
        assert_eq!(stable.tag, "v0.2.0");
        assert_eq!(stable.notes, "Mirror support");

        let pre = parse_atom_releases(xml, true).unwrap();
        assert_eq!(pre.tag, "v0.3.0-beta.1");
    }

    #[test]
    fn parses_sha256sums_correctly() {
        let txt = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  RustDeskTailscale-0.2.0-win-x64-setup.exe\n";
        let hash = parse_sha256sums(txt, "RustDeskTailscale-0.2.0-win-x64-setup.exe").unwrap();
        assert_eq!(
            hash,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert!(parse_sha256sums(txt, "other.zip").is_none());
    }

    #[test]
    fn parses_atomgit_releases_and_picks_highest_semver() {
        let json: Value = serde_json::from_str(
            r#"[
              {
                "tag_name": "v0.4.1",
                "prerelease": false,
                "body": "Old",
                "assets": [
                  { "name": "v0.4.1.zip", "type": "source", "browser_download_url": "https://raw.gitcode.com/src.zip" },
                  { "name": "RustDeskTailscale-0.4.1-win-x64-setup.exe", "type": "attach", "browser_download_url": "https://gitcode.com/0.4.1.exe" }
                ]
              },
              {
                "tag_name": "v0.5.5",
                "prerelease": false,
                "body": "Latest stable",
                "assets": [
                  { "name": "v0.5.5.zip", "type": "source", "browser_download_url": "https://raw.gitcode.com/src2.zip" },
                  { "name": "RustDeskTailscale-0.5.5-win-x64-setup.exe", "type": "attach", "browser_download_url": "https://gitcode.com/0.5.5.exe" },
                  { "name": "SHA256SUMS.txt", "type": "attach", "browser_download_url": "https://gitcode.com/0.5.5.sha" }
                ]
              },
              {
                "tag_name": "v0.5.2",
                "prerelease": false,
                "body": "Mid",
                "assets": [
                  { "name": "RustDeskTailscale-0.5.2-win-x64-setup.exe", "type": "attach", "browser_download_url": "https://gitcode.com/0.5.2.exe" }
                ]
              },
              {
                "tag_name": "v0.6.0-beta.1",
                "prerelease": true,
                "body": "Beta ignored",
                "assets": [
                  { "name": "RustDeskTailscale-0.6.0-beta.1-win-x64-setup.exe", "type": "attach", "browser_download_url": "https://gitcode.com/0.6.0.exe" }
                ]
              }
            ]"#,
        )
        .unwrap();

        let arr = json.as_array().unwrap();
        let res = parse_atomgit_releases(arr, "0.5.0", &Version::new(0, 5, 0), |v| {
            format!("RustDeskTailscale-{}-win-x64-setup.exe", v)
        })
        .unwrap();
        assert_eq!(res.latest_version, "0.5.5");
        assert!(res.has_update);
        assert_eq!(res.source, "atomgit");
        assert_eq!(
            res.asset_url.as_deref(),
            Some("https://gitcode.com/0.5.5.exe")
        );
        assert_eq!(
            res.sha256sums_url.as_deref(),
            Some("https://gitcode.com/0.5.5.sha")
        );
    }

    #[test]
    fn skips_prerelease_without_matching_platform_asset() {
        let json: Value = serde_json::from_str(
            r#"[
              {
                "tag_name": "v0.6.0-beta.1-linux",
                "prerelease": true,
                "body": "Linux only beta",
                "assets": [
                  { "name": "RustDeskTailscale-0.6.0-beta.1-linux-linux-amd64.deb", "browser_download_url": "https://github.com/a.deb" }
                ]
              },
              {
                "tag_name": "v0.5.5",
                "prerelease": false,
                "body": "Stable",
                "assets": [
                  { "name": "RustDeskTailscale-0.5.5-win-x64-setup.exe", "browser_download_url": "https://github.com/0.5.5.exe" }
                ]
              }
            ]"#,
        )
        .unwrap();

        let arr = json.as_array().unwrap();
        let res =
            parse_github_api_releases(arr, "0.5.4", &Version::new(0, 5, 4), true, |v| {
                format!("RustDeskTailscale-{}-win-x64-setup.exe", v)
            })
            .unwrap();
        assert_eq!(res.latest_version, "0.5.5");
        assert!(!res.is_prerelease);
    }

    #[test]
    fn platform_suffixed_prerelease_matches_current_version() {
        let cur = parse_semver("0.6.0-alpha.4").unwrap();
        let json: Value = serde_json::from_str(
            r#"[
              {
                "tag_name": "v0.6.0-alpha.4-win-linux",
                "prerelease": true,
                "body": "Alpha 4",
                "assets": [
                  { "name": "RustDeskTailscale-0.6.0-alpha.4-win-linux-win-x64-setup.exe", "browser_download_url": "https://github.com/a.exe" }
                ]
              }
            ]"#,
        )
        .unwrap();
        let arr = json.as_array().unwrap();
        let res = parse_github_api_releases(arr, "0.6.0-alpha.4", &cur, true, |v| {
            format!("RustDeskTailscale-{}-win-x64-setup.exe", v)
        })
        .unwrap();
        assert_eq!(res.latest_version, "0.6.0-alpha.4");
        assert!(!res.has_update);
        assert_eq!(
            res.asset_name.as_deref(),
            Some("RustDeskTailscale-0.6.0-alpha.4-win-linux-win-x64-setup.exe")
        );
    }

    #[test]
    fn picks_alpha_10_over_alpha_9_when_github_lists_alpha_9_first() {
        let cur = parse_semver("0.6.0-alpha.9").unwrap();
        let json: Value = serde_json::from_str(
            r#"[
              {
                "tag_name": "v0.6.0-alpha.9-win-linux",
                "prerelease": true,
                "body": "Alpha 9",
                "assets": [
                  { "name": "RustDeskTailscale-0.6.0-alpha.9-win-linux-linux-amd64.deb", "browser_download_url": "https://github.com/a9.deb" }
                ]
              },
              {
                "tag_name": "v0.6.0-alpha.8-win-linux",
                "prerelease": true,
                "body": "Alpha 8",
                "assets": [
                  { "name": "RustDeskTailscale-0.6.0-alpha.8-win-linux-linux-amd64.deb", "browser_download_url": "https://github.com/a8.deb" }
                ]
              },
              {
                "tag_name": "v0.6.0-alpha.10-win-linux",
                "prerelease": true,
                "body": "Alpha 10",
                "assets": [
                  { "name": "RustDeskTailscale-0.6.0-alpha.10-win-linux-linux-amd64.deb", "browser_download_url": "https://github.com/a10.deb" }
                ]
              }
            ]"#,
        )
        .unwrap();
        let arr = json.as_array().unwrap();
        let api_res = parse_github_api_releases(arr, "0.6.0-alpha.9", &cur, true, |v| {
            format!("RustDeskTailscale-{}-linux-amd64.deb", v)
        })
        .unwrap();
        assert_eq!(api_res.latest_version, "0.6.0-alpha.10");
        assert!(api_res.has_update);

        let atom_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed>
  <entry>
    <id>tag:github.com,2008:Repository/1/v0.6.0-alpha.9-win-linux</id>
    <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-alpha.9-win-linux"/>
    <title>v0.6.0-alpha.9-win-linux</title>
    <content>Alpha 9</content>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/v0.6.0-alpha.8-win-linux</id>
    <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-alpha.8-win-linux"/>
    <title>v0.6.0-alpha.8-win-linux</title>
    <content>Alpha 8</content>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/v0.6.0-alpha.10-win-linux</id>
    <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-alpha.10-win-linux"/>
    <title>v0.6.0-alpha.10-win-linux</title>
    <content>Alpha 10</content>
  </entry>
</feed>"#;
        let atom_res = parse_atom_releases(atom_xml, true).unwrap();
        assert_eq!(atom_res.tag, "v0.6.0-alpha.10-win-linux");
    }

    #[test]
    fn build_mirror_candidates_includes_direct_fallback() {
        let mut cfg = AppConfig::default();
        cfg.mirror_preset = "ghfast".to_string();
        let url = "https://github.com/example/repo/releases/download/v1.0.0/app.exe";
        let list = build_mirror_candidates(url, &cfg);
        assert!(list.iter().any(|u| u.starts_with("https://ghfast.top/")));
        assert!(list.iter().any(|u| u == url));
        let unique: std::collections::HashSet<&String> = list.iter().collect();
        assert_eq!(unique.len(), list.len());
    }

    #[test]
    fn atom_releases_sort_numerically_beta_10_above_beta_9_and_beta_1() {
        let xml = r#"<feed>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.1-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.1-win-linux"/>
            <title>v0.6.0-beta.1-win-linux</title>
            <content>Beta 1</content>
          </entry>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.9-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.9-win-linux"/>
            <title>v0.6.0-beta.9-win-linux</title>
            <content>Beta 9</content>
          </entry>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.10-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.10-win-linux"/>
            <title>v0.6.0-beta.10-win-linux</title>
            <content>Beta 10</content>
          </entry>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.2-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.2-win-linux"/>
            <title>v0.6.0-beta.2-win-linux</title>
            <content>Beta 2</content>
          </entry>
        </feed>"#;
        let sorted = parse_atom_releases_sorted(xml, true);
        let tags: Vec<&str> = sorted.iter().map(|(_, r)| r.tag.as_str()).collect();
        assert_eq!(
            tags,
            vec![
                "v0.6.0-beta.10-win-linux",
                "v0.6.0-beta.9-win-linux",
                "v0.6.0-beta.2-win-linux",
                "v0.6.0-beta.1-win-linux",
            ]
        );
    }

    #[test]
    fn atom_skips_404_unbuilt_release_and_falls_back_to_next_ready_version() {
        let xml = r#"<feed>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.9-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.9-win-linux"/>
            <title>v0.6.0-beta.9-win-linux</title>
            <content>Beta 9</content>
          </entry>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.8-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.8-win-linux"/>
            <title>v0.6.0-beta.8-win-linux</title>
            <content>Beta 8</content>
          </entry>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.7-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.7-win-linux"/>
            <title>v0.6.0-beta.7-win-linux</title>
            <content>Beta 7</content>
          </entry>
        </feed>"#;
        let cur = parse_semver("0.6.0-beta.7").unwrap();
        let candidates = parse_atom_releases_sorted(xml, true);
        let res = select_best_atom_release(
            &candidates,
            "0.6.0-beta.7",
            &cur,
            "github-atom",
            "https://github.com/example/releases",
            |v| format!("RustDeskTailscale-{}-win-x64-setup.exe", v),
            |url| !url.contains("beta.9"),
        )
        .unwrap();
        assert!(res.has_update);
        assert_eq!(res.latest_version, "0.6.0-beta.8");
        assert!(res.asset_url.unwrap().contains("beta.8"));
    }

    #[test]
    fn atom_never_claims_up_to_date_with_newer_unbuilt_version() {
        let xml = r#"<feed>
          <entry>
            <id>tag:github.com,2008:Repository/1/v0.6.0-beta.9-win-linux</id>
            <link rel="alternate" href="https://github.com/yuzhoujun/RustDeskTailscale/releases/tag/v0.6.0-beta.9-win-linux"/>
            <title>v0.6.0-beta.9-win-linux</title>
            <content>Beta 9</content>
          </entry>
        </feed>"#;
        let cur = parse_semver("0.6.0-beta.7").unwrap();
        let candidates = parse_atom_releases_sorted(xml, true);
        let res = select_best_atom_release(
            &candidates,
            "0.6.0-beta.7",
            &cur,
            "github-atom",
            "https://github.com/example/releases",
            |v| format!("RustDeskTailscale-{}-win-x64-setup.exe", v),
            |_url| false,
        )
        .unwrap();
        assert!(!res.has_update);
        assert_eq!(res.latest_version, "0.6.0-beta.7");
        assert!(res.asset_url.is_none());
    }

    #[test]
    fn normalize_semver_triple_handles_tailscale_and_rustdesk_formats() {
        let (s1, v1) = normalize_semver_triple("1.104.7-tfb3b9b296-g0651cc45e").unwrap();
        let (s2, v2) = normalize_semver_triple("1.106.6").unwrap();
        assert_eq!(s1, "1.104.7");
        assert_eq!(s2, "1.106.6");
        assert!(v2 > v1);

        let (s3, v3) = normalize_semver_triple("1.5.3+71").unwrap();
        let (s4, v4) = normalize_semver_triple("v1.4.9").unwrap();
        assert_eq!(s3, "1.5.3");
        assert_eq!(s4, "1.4.9");
        assert!(v3 > v4);

        let (_, v9) = normalize_semver_triple("1.9.9").unwrap();
        let (_, v10) = normalize_semver_triple("1.10.0").unwrap();
        assert!(v10 > v9);
    }

    #[test]
    fn parse_tailscale_pkgs_latest_extracts_version() {
        let body = r#"{"Version":"1.106.6","TarballsVersion":"1.106.6"}"#;
        assert_eq!(
            parse_tailscale_pkgs_latest(body).as_deref(),
            Some("1.106.6")
        );
        assert!(parse_tailscale_pkgs_latest("{}").is_none());
    }

    #[test]
    fn companion_update_comparison_skips_uninstalled_and_detects_newer() {
        let not_inst = build_companion_component(
            "Tailscale",
            false,
            None,
            Ok("1.106.6".to_string()),
            "https://tailscale.com/changelog",
        );
        assert!(!not_inst.has_update);

        let outdated = build_companion_component(
            "Tailscale",
            true,
            Some("1.104.7-tfb3b9b296"),
            Ok("1.106.6".to_string()),
            "https://tailscale.com/changelog",
        );
        assert!(outdated.has_update);
        assert_eq!(outdated.current_version.as_deref(), Some("1.104.7"));
        assert_eq!(outdated.latest_version.as_deref(), Some("1.106.6"));

        let current = build_companion_component(
            "RustDesk",
            true,
            Some("1.5.3+71"),
            Ok("1.5.3".to_string()),
            "https://github.com/rustdesk/rustdesk/releases/latest",
        );
        assert!(!current.has_update);
    }

    #[test]
    fn select_rustdesk_asset_prefers_msi_over_exe() {
        let json: Value = serde_json::from_str(
            r#"[
              { "name": "rustdesk-1.5.5-x86-sciter.exe", "browser_download_url": "https://example.com/sciter.exe" },
              { "name": "rustdesk-1.5.5-x86_64.exe", "browser_download_url": "https://example.com/x64.exe" },
              { "name": "rustdesk-1.5.5-x86_64.msi", "browser_download_url": "https://example.com/x64.msi" }
            ]"#,
        )
        .unwrap();
        let assets = json.as_array().unwrap();
        let (url, name) =
            select_rustdesk_asset_from_list(assets, &["x86_64.msi", "x86_64.exe"]).unwrap();
        assert_eq!(name, "rustdesk-1.5.5-x86_64.msi");
        assert_eq!(url, "https://example.com/x64.msi");
    }

    #[test]
    fn app_config_auto_update_schedule_roundtrip() {
        let def = AppConfig::default();
        assert!(!def.auto_update_schedule_enabled);
        assert_eq!(def.auto_update_interval_hours, 6);
        let parsed: AppConfig = serde_json::from_str(r#"{"defaultPort":21118}"#).unwrap();
        assert!(!parsed.auto_update_schedule_enabled);
        assert_eq!(parsed.auto_update_interval_hours, 6);
        let mut custom = def;
        custom.auto_update_schedule_enabled = true;
        custom.auto_update_interval_hours = 12;
        let json = serde_json::to_string(&custom).unwrap();
        let roundtrip: AppConfig = serde_json::from_str(&json).unwrap();
        assert!(roundtrip.auto_update_schedule_enabled);
        assert_eq!(roundtrip.auto_update_interval_hours, 12);
    }
}
