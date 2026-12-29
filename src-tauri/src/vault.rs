use crate::config;
use crate::models::{
    SaveCredentialInput, SaveDeviceKeyInput, SavedSession, VaultCredentialSummary,
    VaultDeviceKeySummary, VaultImportResult, VaultLockPolicy, VaultSnapshot, VaultStatus,
};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const VAULT_VERSION: u32 = 1;
const MAX_LOCK_TIMEOUT_MINUTES: u32 = 43_200; // 30 days
const VAULT_FILE: &str = "vault.enc";
const SESSIONS_FILE: &str = "sessions.json";
const MACHINE_KEY_FILE: &str = ".vault-machine-key";
const VAULT_BACKUP_MAGIC: &str = "RTVAULT1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultBackupEnvelope {
    magic: String,
    version: u32,
    exported_at: i64,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultBackupPayload {
    #[serde(default)]
    credentials: Vec<CredentialRecord>,
    #[serde(default)]
    device_keys: Vec<DeviceKeyRecord>,
    #[serde(default)]
    sessions: Vec<SavedSession>,
    #[serde(default)]
    peer_aliases: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VaultEnvelope {
    version: u32,
    master_protected: bool,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
    #[serde(default)]
    lock_policy: VaultLockPolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CredentialRecord {
    id: String,
    nickname: String,
    username: String,
    #[serde(default)]
    password: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceKeyRecord {
    id: String,
    nickname: String,
    host: String,
    username: String,
    key_path: String,
    #[serde(default)]
    passphrase: Option<String>,
    updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultPayload {
    #[serde(default)]
    credentials: Vec<CredentialRecord>,
    #[serde(default)]
    device_keys: Vec<DeviceKeyRecord>,
    #[serde(default)]
    sessions: Vec<SavedSession>,
}

struct UnlockedState {
    master_protected: bool,
    ui_locked: bool,
    salt: [u8; 16],
    derived_key: [u8; 32],
    lock_policy: VaultLockPolicy,
    last_activity: Instant,
    payload: VaultPayload,
}

pub fn validate_lock_policy(policy: &VaultLockPolicy) -> Result<VaultLockPolicy, String> {
    let mode = policy.mode.trim().to_ascii_lowercase();
    if mode == "timeout" {
        if policy.timeout_minutes == 0 || policy.timeout_minutes > MAX_LOCK_TIMEOUT_MINUTES {
            return Err(format!(
                "Auto-lock timeout must be between 1 and {} minutes (max 30 days).",
                MAX_LOCK_TIMEOUT_MINUTES
            ));
        }
        Ok(VaultLockPolicy {
            mode: "timeout".to_string(),
            timeout_minutes: policy.timeout_minutes,
            lock_on_hide: policy.lock_on_hide,
            lock_on_blur: policy.lock_on_blur,
            lock_on_close: policy.lock_on_close,
            allow_launch_while_locked: policy.allow_launch_while_locked,
        })
    } else if mode == "trigger" {
        if !(policy.lock_on_hide || policy.lock_on_blur || policy.lock_on_close) {
            return Err("Select at least one auto-lock trigger condition.".to_string());
        }
        Ok(VaultLockPolicy {
            mode: "trigger".to_string(),
            timeout_minutes: policy.timeout_minutes.clamp(1, MAX_LOCK_TIMEOUT_MINUTES),
            lock_on_hide: policy.lock_on_hide,
            lock_on_blur: policy.lock_on_blur,
            lock_on_close: policy.lock_on_close,
            allow_launch_while_locked: policy.allow_launch_while_locked,
        })
    } else {
        Err("Invalid auto-lock mode. Use 'timeout' or 'trigger'.".to_string())
    }
}

pub struct VaultManager {
    base_dir_override: Option<PathBuf>,
    state: Mutex<Option<UnlockedState>>,
    next_seq: AtomicU64,
}

impl Default for VaultManager {
    fn default() -> Self {
        Self {
            base_dir_override: None,
            state: Mutex::new(None),
            next_seq: AtomicU64::new(1),
        }
    }
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| format!("CSPRNG error: {}", e))?;
    Ok(buf)
}

fn derive_key(secret: &[u8], salt: &[u8; 16]) -> Result<[u8; 32], String> {
    let mut out = [0u8; 32];
    Argon2::default()
        .hash_password_into(secret, salt, &mut out)
        .map_err(|e| format!("Key derivation failed: {}", e))?;
    Ok(out)
}

fn encrypt_payload(
    key: &[u8; 32],
    salt: &[u8; 16],
    master_protected: bool,
    lock_policy: &VaultLockPolicy,
    payload: &VaultPayload,
) -> Result<VaultEnvelope, String> {
    let json = serde_json::to_vec(payload)
        .map_err(|e| format!("Failed to serialize vault payload: {}", e))?;
    let nonce_bytes = random_bytes::<12>()?;
    let cipher = Aes256Gcm::new(key.into());
    let nonce = Nonce::from(nonce_bytes);
    let ciphertext = cipher
        .encrypt(&nonce, json.as_slice())
        .map_err(|e| format!("Vault encryption failed: {}", e))?;
    Ok(VaultEnvelope {
        version: VAULT_VERSION,
        master_protected,
        salt_b64: BASE64.encode(salt),
        nonce_b64: BASE64.encode(nonce_bytes),
        ciphertext_b64: BASE64.encode(ciphertext),
        lock_policy: lock_policy.clone(),
    })
}

fn decrypt_payload(key: &[u8; 32], env: &VaultEnvelope) -> Result<VaultPayload, String> {
    let nonce_vec = BASE64
        .decode(&env.nonce_b64)
        .map_err(|_| "Corrupted vault nonce.".to_string())?;
    if nonce_vec.len() != 12 {
        return Err("Invalid vault nonce length.".to_string());
    }
    let mut nonce_arr = [0u8; 12];
    nonce_arr.copy_from_slice(&nonce_vec);
    let ciphertext = BASE64
        .decode(&env.ciphertext_b64)
        .map_err(|_| "Corrupted vault ciphertext.".to_string())?;
    let cipher = Aes256Gcm::new(key.into());
    let nonce = Nonce::from(nonce_arr);
    let plain = cipher
        .decrypt(&nonce, ciphertext.as_slice())
        .map_err(|_| "Invalid master password or corrupted vault.".to_string())?;
    serde_json::from_slice(&plain)
        .map_err(|e| format!("Corrupted vault data: {}", e))
}

fn write_secure_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create vault directory: {}", e))?;
    }
    fs::write(path, bytes).map_err(|e| format!("Failed to write {}: {}", path.display(), e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

impl VaultManager {
    #[cfg(test)]
    pub fn with_dir(dir: PathBuf) -> Self {
        Self {
            base_dir_override: Some(dir),
            state: Mutex::new(None),
            next_seq: AtomicU64::new(1),
        }
    }

    fn base_dir(&self) -> PathBuf {
        self.base_dir_override
            .clone()
            .unwrap_or_else(config::app_config_dir)
    }

    fn vault_path(&self) -> PathBuf {
        self.base_dir().join(VAULT_FILE)
    }

    fn sessions_path(&self) -> PathBuf {
        self.base_dir().join(SESSIONS_FILE)
    }

    fn load_sessions_file(&self) -> Vec<SavedSession> {
        let path = self.sessions_path();
        let Ok(raw) = fs::read_to_string(&path) else {
            return Vec::new();
        };
        serde_json::from_str::<Vec<SavedSession>>(&raw).unwrap_or_default()
    }

    fn write_sessions_file(&self, sessions: &[SavedSession]) -> Result<(), String> {
        let json = serde_json::to_string_pretty(sessions)
            .map_err(|e| format!("Failed to serialize sessions: {}", e))?;
        write_secure_file(&self.sessions_path(), json.as_bytes())
    }

    fn machine_key_path(&self) -> PathBuf {
        self.base_dir().join(MACHINE_KEY_FILE)
    }

    fn gen_id(&self, prefix: &str) -> String {
        let seq = self.next_seq.fetch_add(1, Ordering::SeqCst);
        format!("{}-{}-{}", prefix, Utc::now().timestamp_millis(), seq)
    }

    fn read_envelope(&self) -> Result<Option<VaultEnvelope>, String> {
        let path = self.vault_path();
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read vault file: {}", e))?;
        let env: VaultEnvelope = serde_json::from_str(&raw)
            .map_err(|e| format!("Corrupted vault envelope: {}", e))?;
        Ok(Some(env))
    }

    fn write_envelope(&self, env: &VaultEnvelope) -> Result<(), String> {
        let json = serde_json::to_string_pretty(env)
            .map_err(|e| format!("Failed to serialize vault envelope: {}", e))?;
        write_secure_file(&self.vault_path(), json.as_bytes())
    }

    fn load_or_create_machine_key(&self) -> Result<[u8; 32], String> {
        let path = self.machine_key_path();
        if path.exists() {
            let bytes = fs::read(&path)
                .map_err(|e| format!("Failed to read machine key: {}", e))?;
            if bytes.len() == 32 {
                let mut key = [0u8; 32];
                key.copy_from_slice(&bytes);
                return Ok(key);
            }
        }
        let key = random_bytes::<32>()?;
        write_secure_file(&path, &key)?;
        Ok(key)
    }

    fn check_timeout_locked(guard: &mut Option<UnlockedState>) {
        enum Action {
            None,
            SoftLock,
            HardLock,
        }
        let act = if let Some(ref st) = *guard {
            if st.master_protected
                && !st.ui_locked
                && st.lock_policy.mode == "timeout"
                && st.lock_policy.timeout_minutes > 0
                && st.last_activity.elapsed()
                    >= Duration::from_secs(st.lock_policy.timeout_minutes as u64 * 60)
            {
                if st.lock_policy.allow_launch_while_locked {
                    Action::SoftLock
                } else {
                    Action::HardLock
                }
            } else {
                Action::None
            }
        } else {
            Action::None
        };
        match act {
            Action::SoftLock => {
                if let Some(ref mut st) = *guard {
                    st.ui_locked = true;
                }
            }
            Action::HardLock => {
                *guard = None;
            }
            Action::None => {}
        }
    }

    /// Requires vault to be present in memory (allows both `unlocked` and `softLocked`).
    fn ensure_loaded_state(&self, guard: &mut Option<UnlockedState>) -> Result<(), String> {
        Self::check_timeout_locked(guard);
        if guard.is_some() {
            return Ok(());
        }
        match self.read_envelope()? {
            None => {
                let salt = random_bytes::<16>()?;
                let machine_key = self.load_or_create_machine_key()?;
                let derived = derive_key(&machine_key, &salt)?;
                *guard = Some(UnlockedState {
                    master_protected: false,
                    ui_locked: false,
                    salt,
                    derived_key: derived,
                    lock_policy: VaultLockPolicy::default(),
                    last_activity: Instant::now(),
                    payload: VaultPayload::default(),
                });
                Ok(())
            }
            Some(env) if env.master_protected => {
                Err("Vault is locked. Enter your Master Password to unlock.".to_string())
            }
            Some(env) => {
                let salt_vec = BASE64
                    .decode(&env.salt_b64)
                    .map_err(|_| "Corrupted vault salt.".to_string())?;
                if salt_vec.len() != 16 {
                    return Err("Invalid vault salt length.".to_string());
                }
                let mut salt = [0u8; 16];
                salt.copy_from_slice(&salt_vec);
                let machine_key = self.load_or_create_machine_key()?;
                let derived = derive_key(&machine_key, &salt)?;
                let payload = decrypt_payload(&derived, &env)?;
                if !self.sessions_path().exists() && !payload.sessions.is_empty() {
                    let _ = self.write_sessions_file(&payload.sessions);
                }
                *guard = Some(UnlockedState {
                    master_protected: false,
                    ui_locked: false,
                    salt,
                    derived_key: derived,
                    lock_policy: env.lock_policy,
                    last_activity: Instant::now(),
                    payload,
                });
                Ok(())
            }
        }
    }

    /// Requires vault to be fully UI-unlocked (rejects both `softLocked` and `hardLocked`).
    fn ensure_unlocked_state(&self, guard: &mut Option<UnlockedState>) -> Result<(), String> {
        self.ensure_loaded_state(guard)?;
        if let Some(ref mut st) = *guard {
            if st.ui_locked {
                return Err("Vault is locked. Unlock to modify saved credentials.".to_string());
            }
            st.last_activity = Instant::now();
        }
        Ok(())
    }

    fn persist_locked(&self, st: &UnlockedState) -> Result<(), String> {
        let env = encrypt_payload(
            &st.derived_key,
            &st.salt,
            st.master_protected,
            &st.lock_policy,
            &st.payload,
        )?;
        self.write_envelope(&env)
    }

    pub fn current_lock_policy(&self) -> VaultLockPolicy {
        if let Ok(guard) = self.state.lock() {
            if let Some(ref st) = *guard {
                return st.lock_policy.clone();
            }
        }
        self.read_envelope()
            .ok()
            .flatten()
            .map(|e| e.lock_policy)
            .unwrap_or_default()
    }

    pub fn set_lock_policy(&self, policy: VaultLockPolicy) -> Result<VaultSnapshot, String> {
        let valid = validate_lock_policy(&policy)?;
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();
        st.lock_policy = valid;
        st.last_activity = Instant::now();
        self.persist_locked(st)?;
        Ok(self.build_snapshot(st))
    }

    fn build_snapshot(&self, unlocked: &UnlockedState) -> VaultSnapshot {
        let mut sessions = self.load_sessions_file();
        sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));

        if unlocked.ui_locked {
            return VaultSnapshot {
                status: VaultStatus {
                    master_protected: unlocked.master_protected,
                    unlocked: false,
                    lock_state: "softLocked".to_string(),
                    can_launch_saved: true,
                    has_credentials: !unlocked.payload.credentials.is_empty()
                        || !unlocked.payload.device_keys.is_empty(),
                    credential_count: unlocked.payload.credentials.len(),
                    device_key_count: unlocked.payload.device_keys.len(),
                    session_count: sessions.len(),
                    lock_policy: unlocked.lock_policy.clone(),
                },
                credentials: Vec::new(),
                device_keys: Vec::new(),
                sessions,
            };
        }

        let mut credentials: Vec<VaultCredentialSummary> = unlocked
            .payload
            .credentials
            .iter()
            .map(|c| VaultCredentialSummary {
                id: c.id.clone(),
                nickname: c.nickname.clone(),
                username: c.username.clone(),
                has_password: !c.password.is_empty(),
                created_at: c.created_at,
                updated_at: c.updated_at,
            })
            .collect();
        credentials.sort_by(|a, b| a.nickname.to_lowercase().cmp(&b.nickname.to_lowercase()));

        let mut device_keys: Vec<VaultDeviceKeySummary> = unlocked
            .payload
            .device_keys
            .iter()
            .map(|k| VaultDeviceKeySummary {
                id: k.id.clone(),
                nickname: k.nickname.clone(),
                host: k.host.clone(),
                username: k.username.clone(),
                key_path: k.key_path.clone(),
                has_passphrase: k
                    .passphrase
                    .as_deref()
                    .map(|p| !p.is_empty())
                    .unwrap_or(false),
                updated_at: k.updated_at,
            })
            .collect();
        device_keys.sort_by(|a, b| {
            a.host
                .to_lowercase()
                .cmp(&b.host.to_lowercase())
                .then_with(|| a.username.to_lowercase().cmp(&b.username.to_lowercase()))
        });

        let status = VaultStatus {
            master_protected: unlocked.master_protected,
            unlocked: true,
            lock_state: "unlocked".to_string(),
            can_launch_saved: true,
            has_credentials: !credentials.is_empty() || !device_keys.is_empty(),
            credential_count: credentials.len(),
            device_key_count: device_keys.len(),
            session_count: sessions.len(),
            lock_policy: unlocked.lock_policy.clone(),
        };

        VaultSnapshot {
            status,
            credentials,
            device_keys,
            sessions,
        }
    }

    pub fn snapshot(&self) -> Result<VaultSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        Self::check_timeout_locked(&mut guard);
        if let Some(ref st) = *guard {
            return Ok(self.build_snapshot(st));
        }
        match self.read_envelope()? {
            Some(env) if env.master_protected => {
                let mut sessions = self.load_sessions_file();
                sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
                let session_count = sessions.len();
                Ok(VaultSnapshot {
                    status: VaultStatus {
                        master_protected: true,
                        unlocked: false,
                        lock_state: "hardLocked".to_string(),
                        can_launch_saved: false,
                        has_credentials: true,
                        credential_count: 0,
                        device_key_count: 0,
                        session_count,
                        lock_policy: env.lock_policy,
                    },
                    credentials: Vec::new(),
                    device_keys: Vec::new(),
                    sessions,
                })
            }
            _ => {
                self.ensure_unlocked_state(&mut guard)?;
                Ok(self.build_snapshot(guard.as_ref().unwrap()))
            }
        }
    }

    pub fn unlock(&self, master_password: &str) -> Result<VaultSnapshot, String> {
        if master_password.is_empty() {
            return Err("Master password cannot be empty.".to_string());
        }
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        let env = self
            .read_envelope()?
            .ok_or_else(|| "Vault has not been initialized yet.".to_string())?;
        if !env.master_protected {
            self.ensure_unlocked_state(&mut guard)?;
            return Ok(self.build_snapshot(guard.as_ref().unwrap()));
        }
        let salt_vec = BASE64
            .decode(&env.salt_b64)
            .map_err(|_| "Corrupted vault salt.".to_string())?;
        if salt_vec.len() != 16 {
            return Err("Invalid vault salt length.".to_string());
        }
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&salt_vec);
        let derived = derive_key(master_password.as_bytes(), &salt)?;
        let payload = decrypt_payload(&derived, &env)?;
        if !self.sessions_path().exists() && !payload.sessions.is_empty() {
            let _ = self.write_sessions_file(&payload.sessions);
        }
        let st = UnlockedState {
            master_protected: true,
            ui_locked: false,
            salt,
            derived_key: derived,
            lock_policy: env.lock_policy,
            last_activity: Instant::now(),
            payload,
        };
        let snap = self.build_snapshot(&st);
        *guard = Some(st);
        Ok(snap)
    }

    pub fn lock(&self) -> Result<VaultSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        let env_opt = self.read_envelope().ok().flatten();
        let is_master = guard
            .as_ref()
            .map(|s| s.master_protected)
            .or_else(|| env_opt.as_ref().map(|e| e.master_protected))
            .unwrap_or(false);
        let policy = guard
            .as_ref()
            .map(|s| s.lock_policy.clone())
            .or_else(|| env_opt.map(|e| e.lock_policy))
            .unwrap_or_default();
        if !is_master {
            return Err("Enable Master Password before locking the vault.".to_string());
        }
        if policy.allow_launch_while_locked {
            if let Some(ref mut st) = *guard {
                st.ui_locked = true;
                return Ok(self.build_snapshot(st));
            }
        }
        *guard = None;
        let mut sessions = self.load_sessions_file();
        sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let session_count = sessions.len();
        Ok(VaultSnapshot {
            status: VaultStatus {
                master_protected: true,
                unlocked: false,
                lock_state: "hardLocked".to_string(),
                can_launch_saved: false,
                has_credentials: true,
                credential_count: 0,
                device_key_count: 0,
                session_count,
                lock_policy: policy,
            },
            credentials: Vec::new(),
            device_keys: Vec::new(),
            sessions,
        })
    }

    pub fn hard_lock(&self) -> Result<VaultSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        let env_opt = self.read_envelope().ok().flatten();
        let is_master = guard
            .as_ref()
            .map(|s| s.master_protected)
            .or_else(|| env_opt.as_ref().map(|e| e.master_protected))
            .unwrap_or(false);
        let policy = guard
            .as_ref()
            .map(|s| s.lock_policy.clone())
            .or_else(|| env_opt.map(|e| e.lock_policy))
            .unwrap_or_default();
        if !is_master {
            return Err("Enable Master Password before locking the vault.".to_string());
        }
        *guard = None;
        let mut sessions = self.load_sessions_file();
        sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let session_count = sessions.len();
        Ok(VaultSnapshot {
            status: VaultStatus {
                master_protected: true,
                unlocked: false,
                lock_state: "hardLocked".to_string(),
                can_launch_saved: false,
                has_credentials: true,
                credential_count: 0,
                device_key_count: 0,
                session_count,
                lock_policy: policy,
            },
            credentials: Vec::new(),
            device_keys: Vec::new(),
            sessions,
        })
    }

    pub fn enable_master_password(&self, new_password: &str) -> Result<VaultSnapshot, String> {
        if new_password.chars().count() < 6 {
            return Err("Master password must be at least 6 characters.".to_string());
        }
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();
        if st.master_protected {
            return Err("Master password is already enabled.".to_string());
        }
        let new_salt = random_bytes::<16>()?;
        let new_key = derive_key(new_password.as_bytes(), &new_salt)?;
        let env = encrypt_payload(&new_key, &new_salt, true, &st.lock_policy, &st.payload)?;
        self.write_envelope(&env)?;
        let _ = fs::remove_file(self.machine_key_path());
        st.master_protected = true;
        st.salt = new_salt;
        st.derived_key = new_key;
        st.last_activity = Instant::now();
        Ok(self.build_snapshot(st))
    }

    pub fn change_master_password(
        &self,
        current_password: &str,
        new_password: &str,
    ) -> Result<VaultSnapshot, String> {
        if new_password.chars().count() < 6 {
            return Err("New master password must be at least 6 characters.".to_string());
        }
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        let env = self
            .read_envelope()?
            .ok_or_else(|| "Vault is not initialized.".to_string())?;
        if !env.master_protected {
            return Err("Master password is not enabled.".to_string());
        }
        let salt_vec = BASE64
            .decode(&env.salt_b64)
            .map_err(|_| "Corrupted vault salt.".to_string())?;
        if salt_vec.len() != 16 {
            return Err("Invalid vault salt length.".to_string());
        }
        let mut old_salt = [0u8; 16];
        old_salt.copy_from_slice(&salt_vec);
        let old_key = derive_key(current_password.as_bytes(), &old_salt)?;
        let payload = decrypt_payload(&old_key, &env)?;

        let new_salt = random_bytes::<16>()?;
        let new_key = derive_key(new_password.as_bytes(), &new_salt)?;
        let new_env = encrypt_payload(&new_key, &new_salt, true, &env.lock_policy, &payload)?;
        self.write_envelope(&new_env)?;
        let st = UnlockedState {
            master_protected: true,
            ui_locked: false,
            salt: new_salt,
            derived_key: new_key,
            lock_policy: env.lock_policy,
            last_activity: Instant::now(),
            payload,
        };
        let snap = self.build_snapshot(&st);
        *guard = Some(st);
        Ok(snap)
    }

    pub fn disable_master_password(&self, current_password: &str) -> Result<VaultSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        let env = self
            .read_envelope()?
            .ok_or_else(|| "Vault is not initialized.".to_string())?;
        if !env.master_protected {
            self.ensure_unlocked_state(&mut guard)?;
            return Ok(self.build_snapshot(guard.as_ref().unwrap()));
        }
        let salt_vec = BASE64
            .decode(&env.salt_b64)
            .map_err(|_| "Corrupted vault salt.".to_string())?;
        if salt_vec.len() != 16 {
            return Err("Invalid vault salt length.".to_string());
        }
        let mut old_salt = [0u8; 16];
        old_salt.copy_from_slice(&salt_vec);
        let old_key = derive_key(current_password.as_bytes(), &old_salt)?;
        let payload = decrypt_payload(&old_key, &env)?;

        let new_salt = random_bytes::<16>()?;
        let machine_key = self.load_or_create_machine_key()?;
        let new_key = derive_key(&machine_key, &new_salt)?;
        let new_env = encrypt_payload(&new_key, &new_salt, false, &env.lock_policy, &payload)?;
        self.write_envelope(&new_env)?;
        let st = UnlockedState {
            master_protected: false,
            ui_locked: false,
            salt: new_salt,
            derived_key: new_key,
            lock_policy: env.lock_policy,
            last_activity: Instant::now(),
            payload,
        };
        let snap = self.build_snapshot(&st);
        *guard = Some(st);
        Ok(snap)
    }

    pub fn save_credential(&self, input: SaveCredentialInput) -> Result<VaultSnapshot, String> {
        let nickname = input.nickname.trim().to_string();
        let username = input.username.trim().to_string();
        if nickname.is_empty() || username.is_empty() {
            return Err("Nickname and username are required.".to_string());
        }
        let now = Utc::now().timestamp();
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();

        if let Some(id) = input.id.as_deref().filter(|s| !s.trim().is_empty()) {
            if let Some(rec) = st.payload.credentials.iter_mut().find(|c| c.id == id) {
                rec.nickname = nickname;
                rec.username = username;
                if let Some(pwd) = input.password.filter(|p| !p.is_empty()) {
                    rec.password = pwd;
                }
                rec.updated_at = now;
            } else {
                return Err("Credential entry not found.".to_string());
            }
        } else {
            let password = input.password.unwrap_or_default();
            if password.is_empty() {
                return Err("Password is required for a new credential profile.".to_string());
            }
            if let Some(existing) = st.payload.credentials.iter_mut().find(|c| {
                c.nickname.eq_ignore_ascii_case(&nickname)
                    && c.username == username
                    && c.password == password
            }) {
                existing.updated_at = now;
            } else {
                // Never overwrite an existing credential with a different password on create;
                // auto-disambiguate nickname so same-user accounts across NAT ports stay distinct.
                let mut final_nick = nickname.clone();
                let mut suffix = 2usize;
                while st.payload.credentials.iter().any(|c| {
                    c.nickname.eq_ignore_ascii_case(&final_nick) && c.username == username
                }) {
                    final_nick = format!("{} ({})", nickname, suffix);
                    suffix += 1;
                }
                let id = self.gen_id("cred");
                st.payload.credentials.push(CredentialRecord {
                    id,
                    nickname: final_nick,
                    username,
                    password,
                    created_at: now,
                    updated_at: now,
                });
            }
        }

        self.persist_locked(st)?;
        Ok(self.build_snapshot(st))
    }

    pub fn delete_credential(&self, id: &str) -> Result<VaultSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();
        st.payload.credentials.retain(|c| c.id != id);
        for s in &mut st.payload.sessions {
            if s.credential_id.as_deref() == Some(id) {
                s.credential_id = None;
            }
        }
        let mut sessions = self.load_sessions_file();
        let mut changed = false;
        for s in &mut sessions {
            if s.credential_id.as_deref() == Some(id) {
                s.credential_id = None;
                changed = true;
            }
        }
        if changed {
            self.write_sessions_file(&sessions)?;
        }
        self.persist_locked(st)?;
        Ok(self.build_snapshot(st))
    }

    pub fn save_device_key(&self, input: SaveDeviceKeyInput) -> Result<VaultSnapshot, String> {
        let nickname = input.nickname.trim().to_string();
        let host = input.host.trim().to_string();
        let username = input.username.trim().to_string();
        let key_path = input.key_path.trim().to_string();
        if host.is_empty() || username.is_empty() || key_path.is_empty() {
            return Err("Host, username, and key path are required.".to_string());
        }
        let now = Utc::now().timestamp();
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();

        if let Some(id) = input.id.as_deref().filter(|s| !s.trim().is_empty()) {
            if let Some(rec) = st.payload.device_keys.iter_mut().find(|k| k.id == id) {
                rec.nickname = if nickname.is_empty() {
                    format!("{}@{}", username, host)
                } else {
                    nickname
                };
                rec.host = host;
                rec.username = username;
                rec.key_path = key_path;
                if let Some(pp) = input.passphrase.filter(|p| !p.is_empty()) {
                    rec.passphrase = Some(pp);
                }
                rec.updated_at = now;
            } else {
                return Err("Device key entry not found.".to_string());
            }
        } else {
            let id = self.gen_id("dkey");
            st.payload.device_keys.push(DeviceKeyRecord {
                id,
                nickname: if nickname.is_empty() {
                    format!("{}@{}", username, host)
                } else {
                    nickname
                },
                host,
                username,
                key_path,
                passphrase: input.passphrase.filter(|p| !p.is_empty()),
                updated_at: now,
            });
        }

        self.persist_locked(st)?;
        Ok(self.build_snapshot(st))
    }

    pub fn delete_device_key(&self, id: &str) -> Result<VaultSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();
        st.payload.device_keys.retain(|k| k.id != id);
        for s in &mut st.payload.sessions {
            if s.device_key_id.as_deref() == Some(id) {
                s.device_key_id = None;
            }
        }
        let mut sessions = self.load_sessions_file();
        let mut changed = false;
        for s in &mut sessions {
            if s.device_key_id.as_deref() == Some(id) {
                s.device_key_id = None;
                changed = true;
            }
        }
        if changed {
            self.write_sessions_file(&sessions)?;
        }
        self.persist_locked(st)?;
        Ok(self.build_snapshot(st))
    }

    pub fn save_session(&self, mut session: SavedSession) -> Result<VaultSnapshot, String> {
        let host = session.host.trim().to_string();
        if host.is_empty() || session.port == 0 {
            return Err("Session host and valid port are required.".to_string());
        }
        session.host = host;
        session.hostname = session.hostname.trim().to_string();
        session.username = session.username.trim().to_string();
        session.label = session.label.trim().to_string();
        session.protocol = session.protocol.trim().to_ascii_lowercase();
        if session.protocol.is_empty() {
            session.protocol = "ssh".to_string();
        }
        session.updated_at = Utc::now().timestamp();

        let mut sessions = self.load_sessions_file();
        if !session.id.trim().is_empty() {
            if let Some(existing) = sessions.iter_mut().find(|s| s.id == session.id) {
                *existing = session;
            } else {
                sessions.push(session);
            }
        } else if let Some(existing) = sessions.iter_mut().find(|s| {
            s.host == session.host
                && s.protocol == session.protocol
                && s.port == session.port
                && s.username == session.username
        }) {
            session.id = existing.id.clone();
            *existing = session;
        } else {
            session.id = self.gen_id("sess");
            sessions.push(session);
        }
        self.write_sessions_file(&sessions)?;
        self.snapshot()
    }

    pub fn delete_session(&self, id: &str) -> Result<VaultSnapshot, String> {
        let mut sessions = self.load_sessions_file();
        sessions.retain(|s| s.id != id);
        self.write_sessions_file(&sessions)?;
        self.snapshot()
    }

    /// Backend-only resolver — never exposed as a Tauri command.
    /// Permitted in both `unlocked` and `softLocked` states.
    pub fn resolve_credential(&self, id: &str) -> Result<(String, String), String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_loaded_state(&mut guard)?;
        let st = guard.as_ref().unwrap();
        let rec = st
            .payload
            .credentials
            .iter()
            .find(|c| c.id == id)
            .ok_or_else(|| "Saved credential not found.".to_string())?;
        Ok((rec.username.clone(), rec.password.clone()))
    }

    /// Backend-only resolver — never exposed as a Tauri command.
    /// Permitted in both `unlocked` and `softLocked` states.
    pub fn resolve_device_key(&self, id: &str) -> Result<(String, Option<String>), String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_loaded_state(&mut guard)?;
        let st = guard.as_ref().unwrap();
        let rec = st
            .payload
            .device_keys
            .iter()
            .find(|k| k.id == id)
            .ok_or_else(|| "Saved device key not found.".to_string())?;
        Ok((rec.key_path.clone(), rec.passphrase.clone()))
    }

    /// Exports an encrypted portable backup (`.rtvault`) protected by an explicit backup password.
    /// Requires the vault to be fully UI-unlocked (`!ui_locked`).
    pub fn export_backup_json(
        &self,
        backup_password: &str,
        peer_aliases: std::collections::HashMap<String, String>,
    ) -> Result<String, String> {
        if backup_password.chars().count() < 6 {
            return Err("Backup password must be at least 6 characters.".to_string());
        }
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_ref().unwrap();
        let payload = VaultBackupPayload {
            credentials: st.payload.credentials.clone(),
            device_keys: st.payload.device_keys.clone(),
            sessions: self.load_sessions_file(),
            peer_aliases,
        };
        let json = serde_json::to_vec(&payload)
            .map_err(|e| format!("Failed to serialize backup payload: {}", e))?;
        let salt = random_bytes::<16>()?;
        let nonce_bytes = random_bytes::<12>()?;
        let key = derive_key(backup_password.as_bytes(), &salt)?;
        let cipher = Aes256Gcm::new((&key).into());
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = cipher
            .encrypt(&nonce, json.as_slice())
            .map_err(|e| format!("Backup encryption failed: {}", e))?;
        let env = VaultBackupEnvelope {
            magic: VAULT_BACKUP_MAGIC.to_string(),
            version: VAULT_VERSION,
            exported_at: Utc::now().timestamp(),
            salt_b64: BASE64.encode(salt),
            nonce_b64: BASE64.encode(nonce_bytes),
            ciphertext_b64: BASE64.encode(ciphertext),
        };
        serde_json::to_string_pretty(&env)
            .map_err(|e| format!("Failed to serialize backup envelope: {}", e))
    }

    /// Decrypts and non-destructively merges a `.rtvault` backup into the current unlocked vault.
    pub fn import_backup_json(
        &self,
        backup_password: &str,
        raw_json: &str,
    ) -> Result<(VaultImportResult, std::collections::HashMap<String, String>), String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let clean = raw_json.trim_start_matches('\u{feff}');
        let env: VaultBackupEnvelope = serde_json::from_str(clean)
            .map_err(|_| "Invalid backup file format.".to_string())?;
        if env.magic != VAULT_BACKUP_MAGIC {
            return Err("Unrecognized backup file header.".to_string());
        }
        let salt_vec = BASE64
            .decode(&env.salt_b64)
            .map_err(|_| "Corrupted backup salt.".to_string())?;
        if salt_vec.len() != 16 {
            return Err("Invalid backup salt length.".to_string());
        }
        let nonce_vec = BASE64
            .decode(&env.nonce_b64)
            .map_err(|_| "Corrupted backup nonce.".to_string())?;
        if nonce_vec.len() != 12 {
            return Err("Invalid backup nonce length.".to_string());
        }
        let ciphertext = BASE64
            .decode(&env.ciphertext_b64)
            .map_err(|_| "Corrupted backup payload.".to_string())?;
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&salt_vec);
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes.copy_from_slice(&nonce_vec);
        let key = derive_key(backup_password.as_bytes(), &salt)?;
        let cipher = Aes256Gcm::new((&key).into());
        let plaintext = cipher
            .decrypt(&Nonce::from(nonce_bytes), ciphertext.as_slice())
            .map_err(|_| "Incorrect backup password or corrupted backup file.".to_string())?;
        let imported: VaultBackupPayload = serde_json::from_slice(&plaintext)
            .map_err(|_| "Corrupted backup contents.".to_string())?;

        let now = Utc::now().timestamp();
        let st = guard.as_mut().unwrap();

        let mut cred_id_map = std::collections::HashMap::<String, String>::new();
        let mut added_credentials = 0usize;
        for mut cred in imported.credentials {
            let old_id = cred.id.clone();
            if let Some(existing) = st.payload.credentials.iter().find(|c| {
                c.nickname.eq_ignore_ascii_case(&cred.nickname)
                    && c.username == cred.username
                    && c.password == cred.password
            }) {
                cred_id_map.insert(old_id, existing.id.clone());
                continue;
            }
            if st.payload.credentials.iter().any(|c| {
                c.nickname.eq_ignore_ascii_case(&cred.nickname) && c.username == cred.username
            }) {
                let base = cred.nickname.clone();
                let mut n = 2usize;
                loop {
                    let cand = format!("{} ({})", base, n);
                    if !st
                        .payload
                        .credentials
                        .iter()
                        .any(|c| c.nickname.eq_ignore_ascii_case(&cand))
                    {
                        cred.nickname = cand;
                        break;
                    }
                    n += 1;
                }
            }
            let new_id = self.gen_id("cred");
            cred.id = new_id.clone();
            if cred.created_at == 0 {
                cred.created_at = now;
            }
            cred.updated_at = now;
            st.payload.credentials.push(cred);
            cred_id_map.insert(old_id, new_id);
            added_credentials += 1;
        }

        let mut key_id_map = std::collections::HashMap::<String, String>::new();
        let mut added_device_keys = 0usize;
        for mut dk in imported.device_keys {
            let old_id = dk.id.clone();
            if let Some(existing) = st.payload.device_keys.iter().find(|k| {
                k.host == dk.host && k.username == dk.username && k.key_path == dk.key_path
            }) {
                key_id_map.insert(old_id, existing.id.clone());
                continue;
            }
            let new_id = self.gen_id("dkey");
            dk.id = new_id.clone();
            dk.updated_at = now;
            st.payload.device_keys.push(dk);
            key_id_map.insert(old_id, new_id);
            added_device_keys += 1;
        }

        let mut sessions = self.load_sessions_file();
        let mut added_sessions = 0usize;
        let mut sessions_dirty = false;
        for mut sess in imported.sessions {
            sess.credential_id = sess
                .credential_id
                .and_then(|old| cred_id_map.get(&old).cloned());
            sess.device_key_id = sess
                .device_key_id
                .and_then(|old| key_id_map.get(&old).cloned());
            if let Some(existing) = sessions.iter_mut().find(|s| {
                s.protocol == sess.protocol
                    && s.host == sess.host
                    && s.port == sess.port
                    && s.username == sess.username
                    && s.hostname == sess.hostname
                    && s.is_custom_host == sess.is_custom_host
                    && s.linked_host == sess.linked_host
            }) {
                if existing.os_hint.is_none() && sess.os_hint.is_some() {
                    existing.os_hint = sess.os_hint;
                    sessions_dirty = true;
                }
                continue;
            }
            sess.id = self.gen_id("sess");
            sess.updated_at = now;
            sessions.push(sess);
            added_sessions += 1;
            sessions_dirty = true;
        }

        self.persist_locked(st)?;
        if sessions_dirty {
            self.write_sessions_file(&sessions)?;
        }
        let snapshot = self.build_snapshot(st);
        Ok((
            VaultImportResult {
                snapshot,
                added_credentials,
                added_device_keys,
                added_sessions,
            },
            imported.peer_aliases,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rdts_vault_test_{}_{}_{}",
            tag,
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn machine_key_roundtrip_and_preserve_on_edit() {
        let dir = temp_vault_dir("machine");
        let mgr = VaultManager::with_dir(dir.clone());
        let snap = mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "Lab Account".to_string(),
                username: "alice".to_string(),
                password: Some("SuperSecret123".to_string()),
            })
            .unwrap();
        assert_eq!(snap.credentials.len(), 1);
        let id = snap.credentials[0].id.clone();

        // Reload from disk via a fresh manager
        let mgr2 = VaultManager::with_dir(dir.clone());
        let (u, p) = mgr2.resolve_credential(&id).unwrap();
        assert_eq!(u, "alice");
        assert_eq!(p, "SuperSecret123");

        // Editing nickname without password preserves existing password
        mgr2.save_credential(SaveCredentialInput {
            id: Some(id.clone()),
            nickname: "Renamed".to_string(),
            username: "alice".to_string(),
            password: None,
        })
        .unwrap();
        let (_, p2) = mgr2.resolve_credential(&id).unwrap();
        assert_eq!(p2, "SuperSecret123");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn master_password_lifecycle_preserves_entries() {
        let dir = temp_vault_dir("master");
        let mgr = VaultManager::with_dir(dir.clone());
        let snap = mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "Root".to_string(),
                username: "root".to_string(),
                password: Some("RootPass!99".to_string()),
            })
            .unwrap();
        let cid = snap.credentials[0].id.clone();
        mgr.save_device_key(SaveDeviceKeyInput {
            id: None,
            nickname: "Server Key".to_string(),
            host: "100.64.0.10".to_string(),
            username: "alice".to_string(),
            key_path: "~/.ssh/id_ed25519".to_string(),
            passphrase: Some("KeyPass!".to_string()),
        })
        .unwrap();

        let enabled = mgr.enable_master_password("Master#2026").unwrap();
        assert!(enabled.status.master_protected);
        assert!(enabled.status.unlocked);
        assert!(!dir.join(MACHINE_KEY_FILE).exists());

        let locked = mgr.lock().unwrap();
        assert!(!locked.status.unlocked);
        assert!(locked.credentials.is_empty());

        assert!(mgr.unlock("WrongPass").is_err());
        let unlocked = mgr.unlock("Master#2026").unwrap();
        assert!(unlocked.status.unlocked);
        assert_eq!(unlocked.credentials.len(), 1);
        assert_eq!(unlocked.device_keys.len(), 1);

        mgr.change_master_password("Master#2026", "NewMaster#2027")
            .unwrap();
        mgr.lock().unwrap();
        assert!(mgr.unlock("Master#2026").is_err());
        let unlocked2 = mgr.unlock("NewMaster#2027").unwrap();
        assert_eq!(unlocked2.credentials.len(), 1);

        let disabled = mgr.disable_master_password("NewMaster#2027").unwrap();
        assert!(!disabled.status.master_protected);
        let (_, pwd) = mgr.resolve_credential(&cid).unwrap();
        assert_eq!(pwd, "RootPass!99");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn lock_policy_validation_and_timeout() {
        assert!(validate_lock_policy(&VaultLockPolicy {
            mode: "timeout".to_string(),
            timeout_minutes: 0,
            ..Default::default()
        })
        .is_err());
        assert!(validate_lock_policy(&VaultLockPolicy {
            mode: "timeout".to_string(),
            timeout_minutes: 43_201,
            ..Default::default()
        })
        .is_err());
        assert!(validate_lock_policy(&VaultLockPolicy {
            mode: "timeout".to_string(),
            timeout_minutes: 43_200,
            ..Default::default()
        })
        .is_ok());
        assert!(validate_lock_policy(&VaultLockPolicy {
            mode: "trigger".to_string(),
            timeout_minutes: 60,
            lock_on_hide: false,
            lock_on_blur: false,
            lock_on_close: false,
            allow_launch_while_locked: false,
        })
        .is_err());

        let dir = temp_vault_dir("policy");
        let mgr = VaultManager::with_dir(dir.clone());
        let saved = mgr
            .set_lock_policy(VaultLockPolicy {
                mode: "trigger".to_string(),
                timeout_minutes: 120,
                lock_on_hide: true,
                lock_on_blur: true,
                lock_on_close: false,
                allow_launch_while_locked: false,
            })
            .unwrap();
        assert_eq!(saved.status.lock_policy.mode, "trigger");
        assert!(saved.status.lock_policy.lock_on_blur);

        let mgr2 = VaultManager::with_dir(dir.clone());
        let loaded = mgr2.current_lock_policy();
        assert_eq!(loaded.mode, "trigger");
        assert!(loaded.lock_on_hide);
        assert!(loaded.lock_on_blur);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn soft_lock_allows_launch_blocks_writes_and_keeps_sessions_visible() {
        let dir = temp_vault_dir("softlock");
        let mgr = VaultManager::with_dir(dir.clone());
        let snap = mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "Demo".to_string(),
                username: "alice".to_string(),
                password: Some("Secret#1".to_string()),
            })
            .unwrap();
        let cid = snap.credentials[0].id.clone();
        mgr.save_session(SavedSession {
            id: String::new(),
            host: "100.64.0.10".to_string(),
            hostname: "demo-server".to_string(),
            protocol: "ssh".to_string(),
            port: 22,
            username: "alice".to_string(),
            label: "alice@demo-server".to_string(),
            auth_type: "password".to_string(),
            credential_id: Some(cid.clone()),
            device_key_id: None,
            is_custom_host: false,
            linked_host: None,
            startup_shell: None,
            os_hint: None,
            proxy_jump: None,
            identities_only: false,
            tunnel_templates: Vec::new(),
            fallback_session_id: None,
            updated_at: 0,
        })
        .unwrap();
        mgr.enable_master_password("Master#2026").unwrap();
        mgr.set_lock_policy(VaultLockPolicy {
            mode: "timeout".to_string(),
            timeout_minutes: 60,
            lock_on_hide: true,
            lock_on_blur: false,
            lock_on_close: false,
            allow_launch_while_locked: true,
        })
        .unwrap();

        let soft = mgr.lock().unwrap();
        assert_eq!(soft.status.lock_state, "softLocked");
        assert!(!soft.status.unlocked);
        assert!(soft.status.can_launch_saved);
        assert_eq!(soft.sessions.len(), 1);
        assert!(soft.credentials.is_empty());

        // Launch resolver works while soft-locked
        let (u, p) = mgr.resolve_credential(&cid).unwrap();
        assert_eq!(u, "alice");
        assert_eq!(p, "Secret#1");

        // Secret management writes are blocked while soft-locked
        assert!(mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "Blocked".to_string(),
                username: "bob".to_string(),
                password: Some("Blocked#2".to_string()),
            })
            .is_err());

        // Non-secret session history remains writable while locked
        let with_new = mgr
            .save_session(SavedSession {
                id: String::new(),
                host: "10.0.0.2".to_string(),
                hostname: "lan".to_string(),
                protocol: "ssh".to_string(),
                port: 22,
                username: "bob".to_string(),
                label: "bob@lan".to_string(),
                auth_type: "auto".to_string(),
                credential_id: None,
                device_key_id: None,
                is_custom_host: true,
                linked_host: None,
                startup_shell: None,
                os_hint: None,
                proxy_jump: None,
                identities_only: false,
                tunnel_templates: Vec::new(),
                fallback_session_id: None,
                updated_at: 0,
            })
            .unwrap();
        assert_eq!(with_new.sessions.len(), 2);

        // Full unlock restores management access
        let unlocked = mgr.unlock("Master#2026").unwrap();
        assert_eq!(unlocked.status.lock_state, "unlocked");
        assert_eq!(unlocked.credentials.len(), 1);

        // Hard lock clears memory key while keeping sessions.json visible
        let hard = mgr.hard_lock().unwrap();
        assert_eq!(hard.status.lock_state, "hardLocked");
        assert!(!hard.status.can_launch_saved);
        assert_eq!(hard.sessions.len(), 2);
        assert!(mgr.resolve_credential(&cid).is_err());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn save_credential_upserts_matching_nickname_and_username() {
        let dir = temp_vault_dir("upsert_cred");
        let mgr = VaultManager::with_dir(dir.clone());
        let first = mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "alice@10.0.0.1:5001".to_string(),
                username: "alice".to_string(),
                password: Some("OldPass#1".to_string()),
            })
            .unwrap();
        assert_eq!(first.credentials.len(), 1);
        let id1 = first.credentials[0].id.clone();

        // Exact duplicate (same nickname, username, password) reuses existing entry
        let dup = mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "alice@10.0.0.1:5001".to_string(),
                username: "alice".to_string(),
                password: Some("OldPass#1".to_string()),
            })
            .unwrap();
        assert_eq!(dup.credentials.len(), 1);
        assert_eq!(dup.credentials[0].id, id1);

        // Same nickname & username but DIFFERENT password creates a new entry (never clobbers)
        let second = mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "alice@10.0.0.1:5001".to_string(),
                username: "alice".to_string(),
                password: Some("NewPass#2".to_string()),
            })
            .unwrap();
        assert_eq!(second.credentials.len(), 2);
        let id2 = second
            .credentials
            .iter()
            .find(|c| c.id != id1)
            .unwrap()
            .id
            .clone();
        assert_eq!(mgr.resolve_credential(&id1).unwrap().1, "OldPass#1");
        assert_eq!(mgr.resolve_credential(&id2).unwrap().1, "NewPass#2");
        assert_eq!(
            second.credentials.iter().find(|c| c.id == id2).unwrap().nickname,
            "alice@10.0.0.1:5001 (2)"
        );

        // Explicit edit by id updates password in place
        let edited = mgr
            .save_credential(SaveCredentialInput {
                id: Some(id1.clone()),
                nickname: "alice@10.0.0.1:5001".to_string(),
                username: "alice".to_string(),
                password: Some("UpdatedPass#9".to_string()),
            })
            .unwrap();
        assert_eq!(edited.credentials.len(), 2);
        assert_eq!(mgr.resolve_credential(&id1).unwrap().1, "UpdatedPass#9");

        // Different port nickname creates a separate credential
        let third = mgr
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "alice@10.0.0.1:6222".to_string(),
                username: "alice".to_string(),
                password: Some("OtherPass#3".to_string()),
            })
            .unwrap();
        assert_eq!(third.credentials.len(), 3);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn backup_export_import_roundtrip_merges_and_rejects_wrong_password() {
        let dir_a = temp_vault_dir("backup_a");
        let dir_b = temp_vault_dir("backup_b");
        let src = VaultManager::with_dir(dir_a.clone());
        let snap = src
            .save_credential(SaveCredentialInput {
                id: None,
                nickname: "demo-node".to_string(),
                username: "alice".to_string(),
                password: Some("Secret#123".to_string()),
            })
            .unwrap();
        let cid = snap.credentials[0].id.clone();
        src.save_session(SavedSession {
            id: String::new(),
            host: "198.51.100.10".to_string(),
            hostname: "demo-node".to_string(),
            protocol: "ssh".to_string(),
            port: 2222,
            username: "alice".to_string(),
            label: "demo-node".to_string(),
            auth_type: "password".to_string(),
            credential_id: Some(cid),
            device_key_id: None,
            is_custom_host: true,
            linked_host: None,
            startup_shell: None,
            os_hint: Some("linux".to_string()),
            proxy_jump: None,
            identities_only: false,
            tunnel_templates: Vec::new(),
            fallback_session_id: None,
            updated_at: 0,
        })
        .unwrap();

        let mut aliases = std::collections::HashMap::new();
        aliases.insert("demo-node".to_string(), "Lab Node".to_string());
        let backup = src.export_backup_json("backup-pass-1", aliases).unwrap();
        assert!(backup.contains("RTVAULT1"));
        assert!(!backup.contains("Secret#123"));

        let dst = VaultManager::with_dir(dir_b.clone());
        assert!(dst.import_backup_json("wrong-pass", &backup).is_err());

        let (res1, imported_aliases) = dst.import_backup_json("backup-pass-1", &backup).unwrap();
        assert_eq!(res1.added_credentials, 1);
        assert_eq!(res1.added_sessions, 1);
        assert_eq!(
            imported_aliases.get("demo-node").map(String::as_str),
            Some("Lab Node")
        );
        let new_cid = res1.snapshot.sessions[0].credential_id.clone().unwrap();
        assert_eq!(dst.resolve_credential(&new_cid).unwrap().1, "Secret#123");
        assert_eq!(
            res1.snapshot.sessions[0].os_hint.as_deref(),
            Some("linux")
        );

        // Re-importing same backup is idempotent (0 duplicates added)
        let (res2, _) = dst.import_backup_json("backup-pass-1", &backup).unwrap();
        assert_eq!(res2.added_credentials, 0);
        assert_eq!(res2.added_sessions, 0);

        let _ = fs::remove_dir_all(dir_a);
        let _ = fs::remove_dir_all(dir_b);
    }
}
