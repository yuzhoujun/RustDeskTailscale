use crate::config;
use crate::models::{
    SaveCredentialInput, SaveDeviceKeyInput, SavedSession, VaultCredentialSummary,
    VaultDeviceKeySummary, VaultLockPolicy, VaultSnapshot, VaultStatus,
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
const MACHINE_KEY_FILE: &str = ".vault-machine-key";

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
        let should_lock = if let Some(ref st) = *guard {
            st.master_protected
                && st.lock_policy.mode == "timeout"
                && st.lock_policy.timeout_minutes > 0
                && st.last_activity.elapsed()
                    >= Duration::from_secs(st.lock_policy.timeout_minutes as u64 * 60)
        } else {
            false
        };
        if should_lock {
            *guard = None;
        }
    }

    fn ensure_unlocked_state(&self, guard: &mut Option<UnlockedState>) -> Result<(), String> {
        Self::check_timeout_locked(guard);
        if guard.is_some() {
            if let Some(ref mut st) = *guard {
                st.last_activity = Instant::now();
            }
            return Ok(());
        }
        match self.read_envelope()? {
            None => {
                let salt = random_bytes::<16>()?;
                let machine_key = self.load_or_create_machine_key()?;
                let derived = derive_key(&machine_key, &salt)?;
                *guard = Some(UnlockedState {
                    master_protected: false,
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
                *guard = Some(UnlockedState {
                    master_protected: false,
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
        Ok(Self::build_snapshot(st))
    }

    fn build_snapshot(unlocked: &UnlockedState) -> VaultSnapshot {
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

        let mut sessions = unlocked.payload.sessions.clone();
        sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));

        let status = VaultStatus {
            master_protected: unlocked.master_protected,
            unlocked: true,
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
            return Ok(Self::build_snapshot(st));
        }
        match self.read_envelope()? {
            Some(env) if env.master_protected => Ok(VaultSnapshot {
                status: VaultStatus {
                    master_protected: true,
                    unlocked: false,
                    has_credentials: true,
                    credential_count: 0,
                    device_key_count: 0,
                    session_count: 0,
                    lock_policy: env.lock_policy,
                },
                credentials: Vec::new(),
                device_keys: Vec::new(),
                sessions: Vec::new(),
            }),
            _ => {
                self.ensure_unlocked_state(&mut guard)?;
                Ok(Self::build_snapshot(guard.as_ref().unwrap()))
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
            return Ok(Self::build_snapshot(guard.as_ref().unwrap()));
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
        let st = UnlockedState {
            master_protected: true,
            salt,
            derived_key: derived,
            lock_policy: env.lock_policy,
            last_activity: Instant::now(),
            payload,
        };
        let snap = Self::build_snapshot(&st);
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
        *guard = None;
        Ok(VaultSnapshot {
            status: VaultStatus {
                master_protected: true,
                unlocked: false,
                has_credentials: true,
                credential_count: 0,
                device_key_count: 0,
                session_count: 0,
                lock_policy: policy,
            },
            credentials: Vec::new(),
            device_keys: Vec::new(),
            sessions: Vec::new(),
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
        Ok(Self::build_snapshot(st))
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
            salt: new_salt,
            derived_key: new_key,
            lock_policy: env.lock_policy,
            last_activity: Instant::now(),
            payload,
        };
        let snap = Self::build_snapshot(&st);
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
            return Ok(Self::build_snapshot(guard.as_ref().unwrap()));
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
            salt: new_salt,
            derived_key: new_key,
            lock_policy: env.lock_policy,
            last_activity: Instant::now(),
            payload,
        };
        let snap = Self::build_snapshot(&st);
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
            let id = self.gen_id("cred");
            st.payload.credentials.push(CredentialRecord {
                id,
                nickname,
                username,
                password,
                created_at: now,
                updated_at: now,
            });
        }

        self.persist_locked(st)?;
        Ok(Self::build_snapshot(st))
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
        self.persist_locked(st)?;
        Ok(Self::build_snapshot(st))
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
        Ok(Self::build_snapshot(st))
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
        self.persist_locked(st)?;
        Ok(Self::build_snapshot(st))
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

        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();

        if !session.id.trim().is_empty() {
            if let Some(existing) = st.payload.sessions.iter_mut().find(|s| s.id == session.id) {
                *existing = session;
            } else {
                st.payload.sessions.push(session);
            }
        } else if let Some(existing) = st.payload.sessions.iter_mut().find(|s| {
            s.host == session.host
                && s.protocol == session.protocol
                && s.port == session.port
                && s.username == session.username
        }) {
            session.id = existing.id.clone();
            *existing = session;
        } else {
            session.id = self.gen_id("sess");
            st.payload.sessions.push(session);
        }

        self.persist_locked(st)?;
        Ok(Self::build_snapshot(st))
    }

    pub fn delete_session(&self, id: &str) -> Result<VaultSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_mut().unwrap();
        st.payload.sessions.retain(|s| s.id != id);
        self.persist_locked(st)?;
        Ok(Self::build_snapshot(st))
    }

    /// Backend-only resolver — never exposed as a Tauri command.
    pub fn resolve_credential(&self, id: &str) -> Result<(String, String), String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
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
    pub fn resolve_device_key(&self, id: &str) -> Result<(String, Option<String>), String> {
        let mut guard = self.state.lock().map_err(|_| "Vault lock poisoned.")?;
        self.ensure_unlocked_state(&mut guard)?;
        let st = guard.as_ref().unwrap();
        let rec = st
            .payload
            .device_keys
            .iter()
            .find(|k| k.id == id)
            .ok_or_else(|| "Saved device key not found.".to_string())?;
        Ok((rec.key_path.clone(), rec.passphrase.clone()))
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
}
