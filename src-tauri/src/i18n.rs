use crate::config::app_config_dir;
use crate::models::{LocaleMeta, LocalePack, LocaleSummary};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

const BUILTIN_EN_US: &str = include_str!("../../locales/en-US.json");
const BUILTIN_ZH_CN: &str = include_str!("../../locales/zh-CN.json");

pub fn user_locales_dir() -> PathBuf {
    app_config_dir().join("locales")
}

fn exe_locales_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("locales")))
}

fn parse_locale_json(raw: &str, fallback_code: &str, source: &str) -> Result<LocalePack, String> {
    let val: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Invalid locale JSON ({}): {}", source, e))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "Locale root must be a JSON object.".to_string())?;

    let meta_val = obj.get("_meta").and_then(|v| v.as_object());
    let str_field = |key: &str, default: &str| -> String {
        meta_val
            .and_then(|m| m.get(key))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(default)
            .to_string()
    };

    let code = str_field("code", fallback_code);
    let name = str_field("name", &code);
    let native_name = str_field("nativeName", &name);
    let version = str_field("version", "0.1.0");
    let author = str_field("author", "Community");

    let mut messages = HashMap::new();
    for (k, v) in obj {
        if k == "_meta" {
            continue;
        }
        if let Some(s) = v.as_str() {
            messages.insert(k.clone(), s.to_string());
        }
    }

    Ok(LocalePack {
        meta: LocaleMeta {
            code,
            name,
            native_name,
            version,
            author,
        },
        source: source.to_string(),
        messages,
    })
}

fn scan_external_dir(dir: &Path, packs: &mut BTreeMap<String, LocalePack>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("custom");
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(pack) = parse_locale_json(&raw, stem, "external") {
                packs.insert(pack.meta.code.clone(), pack);
            }
        }
    }
}

pub fn load_all_packs_from_dirs(extra_dirs: &[PathBuf]) -> BTreeMap<String, LocalePack> {
    let mut packs = BTreeMap::new();
    if let Ok(en) = parse_locale_json(BUILTIN_EN_US, "en-US", "built-in") {
        packs.insert(en.meta.code.clone(), en);
    }
    if let Ok(zh) = parse_locale_json(BUILTIN_ZH_CN, "zh-CN", "built-in") {
        packs.insert(zh.meta.code.clone(), zh);
    }
    for dir in extra_dirs {
        scan_external_dir(dir, &mut packs);
    }
    packs
}

fn default_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(exe_dir) = exe_locales_dir() {
        dirs.push(exe_dir);
    }
    dirs.push(user_locales_dir());
    dirs
}

pub fn list_locales() -> Vec<LocaleSummary> {
    let packs = load_all_packs_from_dirs(&default_search_dirs());
    packs
        .into_values()
        .map(|p| LocaleSummary {
            code: p.meta.code,
            name: p.meta.name,
            native_name: p.meta.native_name,
            version: p.meta.version,
            source: p.source,
        })
        .collect()
}

pub fn resolve_auto_locale() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Ok(lang) = std::env::var("LANG") {
            if lang.to_lowercase().starts_with("zh") {
                return "zh-CN".to_string();
            }
        }
        // Check Windows UI culture via GetUserDefaultUILanguage-friendly env/registry fallback
        if let Some(code) = detect_windows_ui_lang() {
            if code.to_lowercase().starts_with("zh") {
                return "zh-CN".to_string();
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
            if let Ok(val) = std::env::var(var) {
                if val.to_lowercase().starts_with("zh") {
                    return "zh-CN".to_string();
                }
            }
        }
    }
    "en-US".to_string()
}

#[cfg(target_os = "windows")]
fn detect_windows_ui_lang() -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let out = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "[System.Globalization.CultureInfo]::CurrentUICulture.Name",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if out.status.success() {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !s.is_empty() {
            return Some(s);
        }
    }
    None
}

pub fn get_locale_pack(requested_code: &str) -> LocalePack {
    get_locale_pack_from_dirs(requested_code, &default_search_dirs())
}

pub fn get_locale_pack_from_dirs(requested_code: &str, dirs: &[PathBuf]) -> LocalePack {
    let code = if requested_code == "auto" || requested_code.trim().is_empty() {
        resolve_auto_locale()
    } else {
        requested_code.to_string()
    };

    let mut packs = load_all_packs_from_dirs(dirs);
    let en_pack = packs
        .get("en-US")
        .cloned()
        .expect("Built-in en-US pack must always be valid");

    if let Some(mut selected) = packs.remove(&code) {
        // Merge missing keys from en-US so external/partial packs never render raw keys
        let mut merged = en_pack.messages;
        for (k, v) in selected.messages {
            merged.insert(k, v);
        }
        selected.messages = merged;
        selected
    } else {
        en_pack
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_packs_have_consistent_keys() {
        let en = parse_locale_json(BUILTIN_EN_US, "en-US", "built-in").unwrap();
        let zh = parse_locale_json(BUILTIN_ZH_CN, "zh-CN", "built-in").unwrap();
        assert_eq!(en.meta.code, "en-US");
        assert_eq!(zh.meta.code, "zh-CN");
        for k in en.messages.keys() {
            assert!(
                zh.messages.contains_key(k),
                "zh-CN locale is missing key '{}'",
                k
            );
        }
    }

    #[test]
    fn external_locale_overrides_and_falls_back_to_en() {
        let tmp = std::env::temp_dir().join(format!(
            "rdts_i18n_test_{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&tmp);
        let custom = r#"{
          "_meta": { "code": "ja-JP", "name": "Japanese", "nativeName": "日本語", "version": "0.1.0", "author": "Test" },
          "nav.dashboard": "ダッシュボード"
        }"#;
        fs::write(tmp.join("ja-JP.json"), custom).unwrap();

        let pack = get_locale_pack_from_dirs("ja-JP", &[tmp.clone()]);
        assert_eq!(pack.meta.code, "ja-JP");
        assert_eq!(pack.source, "external");
        assert_eq!(pack.messages.get("nav.dashboard").unwrap(), "ダッシュボード");
        // Missing key falls back to en-US
        assert_eq!(pack.messages.get("nav.settings").unwrap(), "Settings");

        let _ = fs::remove_dir_all(&tmp);
    }
}
