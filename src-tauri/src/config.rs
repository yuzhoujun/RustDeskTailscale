use crate::models::AppConfig;
use std::fs;
use std::path::PathBuf;

pub fn app_config_dir() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("RustDeskTailscale")
}

pub fn config_file_path() -> PathBuf {
    app_config_dir().join("config.json")
}

pub fn load_config() -> AppConfig {
    let path = config_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
            if cfg.default_port == 0 {
                cfg.default_port = 21118;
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
