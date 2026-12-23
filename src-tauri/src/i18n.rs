use crate::config::{app_config_dir, detect_runtime_mode, exe_dir};
use crate::models::{LocaleMeta, LocalePack, LocaleSummary, RuntimeMode};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

const BUILTIN_EN_US: &str = include_str!("../../locales/en-US.json");
const BUILTIN_ZH_CN: &str = include_str!("../../locales/zh-CN.json");

const EXTERNAL_LOCALES_README: &str = r#"# External Language Packs / 外置语言包目录

Drop `<locale>.json` files (e.g. `ja-JP.json`, `ko-KR.json`) into this folder to add or override UI translations without recompiling.
将 `<locale>.json` 文件（如 `ja-JP.json`）放入此目录即可免编译新增或覆盖界面翻译。

## Example `_meta` header / 示例头部

```json
{
  "_meta": {
    "code": "ja-JP",
    "name": "Japanese",
    "nativeName": "日本語",
    "shortCode": "日",
    "version": "0.6.1",
    "author": "Community"
  },
  "nav.dashboard": "ダッシュボード"
}
```

- `shortCode`: Compact label (max 1 CJK char or 2 ASCII chars, e.g. `简`, `En`, `日`) shown when the sidebar is collapsed; auto-truncated if longer.
- Missing keys automatically fall back to `en-US`.
"#;

pub fn ensure_external_locales_readme(dir: &Path) {
    if fs::create_dir_all(dir).is_ok() {
        let readme = dir.join("README.md");
        if !readme.exists() {
            let _ = fs::write(readme, EXTERNAL_LOCALES_README);
        }
    }
}

pub fn truncate_short_code(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "??".to_string();
    }
    let mut out = String::new();
    let mut width = 0usize;
    for ch in trimmed.chars() {
        let ch_w = if ch.is_ascii() { 1 } else { 2 };
        if width + ch_w > 2 {
            break;
        }
        out.push(ch);
        width += ch_w;
    }
    if out.is_empty() {
        trimmed.chars().take(1).collect()
    } else {
        out
    }
}

pub fn user_locales_dir() -> PathBuf {
    if detect_runtime_mode() == RuntimeMode::Portable {
        exe_dir().join("locales")
    } else {
        app_config_dir().join("locales")
    }
}

fn exe_locales_dir() -> Option<PathBuf> {
    Some(exe_dir().join("locales"))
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
    let raw_short = str_field("shortCode", &native_name);
    let short_code = truncate_short_code(&raw_short);
    let version = str_field("version", env!("CARGO_PKG_VERSION"));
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
            short_code,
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
            short_code: p.meta.short_code,
            version: p.meta.version,
            source: p.source,
        })
        .collect()
}

pub fn resolve_auto_locale(hint: Option<&str>) -> String {
    if let Some(h) = hint {
        if h.to_lowercase().starts_with("zh") {
            return "zh-CN".to_string();
        }
    }
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(var) {
            if val.to_lowercase().starts_with("zh") {
                return "zh-CN".to_string();
            }
        }
    }
    "en-US".to_string()
}

pub fn get_locale_pack(requested_code: &str, hint: Option<&str>) -> LocalePack {
    get_locale_pack_from_dirs(requested_code, hint, &default_search_dirs())
}

pub fn get_locale_pack_from_dirs(
    requested_code: &str,
    hint: Option<&str>,
    dirs: &[PathBuf],
) -> LocalePack {
    let code = if requested_code == "auto" || requested_code.trim().is_empty() {
        resolve_auto_locale(hint)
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

        let pack = get_locale_pack_from_dirs("ja-JP", None, &[tmp.clone()]);
        assert_eq!(pack.meta.code, "ja-JP");
        assert_eq!(pack.meta.short_code, "日");
        assert_eq!(pack.source, "external");
        assert_eq!(pack.messages.get("nav.dashboard").unwrap(), "ダッシュボード");
        // Missing key falls back to en-US
        assert_eq!(pack.messages.get("nav.settings").unwrap(), "Settings");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn builtin_packs_match_package_version() {
        let en = parse_locale_json(BUILTIN_EN_US, "en-US", "built-in").unwrap();
        let zh = parse_locale_json(BUILTIN_ZH_CN, "zh-CN", "built-in").unwrap();
        assert_eq!(en.meta.version, env!("CARGO_PKG_VERSION"));
        assert_eq!(zh.meta.version, env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn truncates_short_codes_to_compact_width() {
        assert_eq!(truncate_short_code("English"), "En");
        assert_eq!(truncate_short_code("简体中文"), "简");
        assert_eq!(truncate_short_code("日本語"), "日");
        assert_eq!(truncate_short_code("Français"), "Fr");
    }
}
