use crate::models::{AppConfig, RuntimeInfo, RuntimeMode};
use std::fs;
use std::path::PathBuf;

pub fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn detect_runtime_mode() -> RuntimeMode {
    let dir = exe_dir();
    if dir.join(".portable").exists() || dir.join("data").is_dir() {
        RuntimeMode::Portable
    } else {
        RuntimeMode::Installed
    }
}

pub fn app_config_dir() -> PathBuf {
    if detect_runtime_mode() == RuntimeMode::Portable {
        exe_dir().join("data")
    } else {
        let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
        base.join("RustDeskTailscale")
    }
}

pub fn config_file_path() -> PathBuf {
    app_config_dir().join("config.json")
}

pub fn get_runtime_info() -> RuntimeInfo {
    let mode = detect_runtime_mode();
    let dir = exe_dir();
    let cfg_dir = app_config_dir();
    let loc_dir = if mode == RuntimeMode::Portable {
        dir.join("locales")
    } else {
        cfg_dir.join("locales")
    };

    RuntimeInfo {
        mode,
        exe_dir: dir.to_string_lossy().to_string(),
        config_dir: cfg_dir.to_string_lossy().to_string(),
        locales_dir: loc_dir.to_string_lossy().to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        tray_supported: crate::platform::is_system_tray_available(),
    }
}

pub fn load_config() -> AppConfig {
    let path = config_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
            if cfg.default_port == 0 {
                cfg.default_port = 21118;
            }
            if cfg.mirror_preset.trim().is_empty() {
                cfg.mirror_preset = "auto".to_string();
            }
            return cfg;
        }
    }
    AppConfig::default()
}

pub fn save_config(cfg: &AppConfig) -> Result<(), String> {
    if cfg.default_port == 0 {
        return Err("Default port must be between 1 and 65535.".to_string());
    }
    let dir = app_config_dir();
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create config directory {}: {}", dir.display(), e))?;
    let path = config_file_path();
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Failed to serialize config: {}", e))?;
    fs::write(&path, json)
        .map_err(|e| format!("Failed to write config {}: {}", path.display(), e))
}
