use crate::models::{
    LocalShellClosedEvent, LocalShellOutputEvent, LocalShellProfile, LocalShellStartRequest,
    LocalShellStartResponse,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

struct LocalShellSession {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    closed: Arc<AtomicBool>,
}

pub struct LocalShellManager {
    sessions: Mutex<HashMap<String, LocalShellSession>>,
    next_id: AtomicU64,
}

impl Default for LocalShellManager {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }
}

#[cfg(any(target_os = "windows", test))]
fn decode_wsl_list_output(bytes: &[u8]) -> Vec<String> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let text = if bytes.contains(&0) && bytes.len() >= 2 {
        let mut units = Vec::with_capacity(bytes.len() / 2);
        for chunk in bytes.chunks_exact(2) {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).to_string()
    };

    text.lines()
        .map(|l| l.trim_matches(|c: char| c == '\u{feff}' || c == '\0' || c.is_whitespace()))
        .filter(|l| !l.is_empty())
        .map(|l| l.to_string())
        .collect()
}

pub fn list_local_shell_profiles() -> Vec<LocalShellProfile> {
    let mut profiles = Vec::new();

    #[cfg(target_os = "windows")]
    {
        let has_pwsh = {
            if std::path::Path::new(r"C:\Program Files\PowerShell\7\pwsh.exe").is_file() {
                true
            } else {
                let mut cmd = std::process::Command::new("where.exe");
                cmd.arg("pwsh");
                crate::tailscale::configure_hidden_command(&mut cmd);
                cmd.output().map(|o| o.status.success()).unwrap_or(false)
            }
        };
        if has_pwsh {
            profiles.push(LocalShellProfile {
                id: "pwsh".to_string(),
                label: "PowerShell 7".to_string(),
                program: "pwsh.exe".to_string(),
                args: vec!["-NoLogo".to_string()],
                kind: "pwsh".to_string(),
            });
        }

        profiles.push(LocalShellProfile {
            id: "powershell".to_string(),
            label: "Windows PowerShell".to_string(),
            program: "powershell.exe".to_string(),
            args: vec!["-NoLogo".to_string()],
            kind: "powershell".to_string(),
        });

        profiles.push(LocalShellProfile {
            id: "cmd".to_string(),
            label: "Command Prompt".to_string(),
            program: "cmd.exe".to_string(),
            args: Vec::new(),
            kind: "cmd".to_string(),
        });

        let mut wsl_cmd = std::process::Command::new("wsl.exe");
        wsl_cmd.args(["-l", "-q"]);
        crate::tailscale::configure_hidden_command(&mut wsl_cmd);
        if let Ok(out) = wsl_cmd.output() {
            if out.status.success() {
                for distro in decode_wsl_list_output(&out.stdout) {
                    profiles.push(LocalShellProfile {
                        id: format!("wsl:{}", distro),
                        label: format!("WSL: {}", distro),
                        program: "wsl.exe".to_string(),
                        args: vec!["-d".to_string(), distro],
                        kind: "wsl".to_string(),
                    });
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut seen = Vec::<String>::new();
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim().to_string();
            if !trimmed.is_empty() && std::path::Path::new(&trimmed).exists() {
                let name = std::path::Path::new(&trimmed)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("shell")
                    .to_string();
                seen.push(trimmed.clone());
                profiles.push(LocalShellProfile {
                    id: format!("shell:{}", name),
                    label: name,
                    program: trimmed,
                    args: vec!["-l".to_string()],
                    kind: "posix".to_string(),
                });
            }
        }
        for candidate in ["/bin/bash", "/bin/zsh", "/bin/sh"] {
            if !seen.iter().any(|s| s == candidate) && std::path::Path::new(candidate).exists() {
                let name = std::path::Path::new(candidate)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("sh")
                    .to_string();
                profiles.push(LocalShellProfile {
                    id: format!("shell:{}", name),
                    label: name,
                    program: candidate.to_string(),
                    args: if candidate == "/bin/sh" {
                        Vec::new()
                    } else {
                        vec!["-l".to_string()]
                    },
                    kind: "posix".to_string(),
                });
            }
        }
    }

    profiles
}

impl LocalShellManager {
    pub fn start(
        &self,
        app: AppHandle,
        req: LocalShellStartRequest,
    ) -> Result<LocalShellStartResponse, String> {
        let profiles = list_local_shell_profiles();
        let (program, args, label) = if let Some(pid) = req.profile_id.as_deref() {
            let p = profiles
                .iter()
                .find(|x| x.id == pid)
                .ok_or_else(|| format!("Local shell profile not found: {}", pid))?;
            (p.program.clone(), p.args.clone(), p.label.clone())
        } else if let Some(prog) = req.program.as_deref().filter(|s| !s.trim().is_empty()) {
            let label = std::path::Path::new(prog)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Local Shell")
                .to_string();
            (prog.to_string(), req.args.unwrap_or_default(), label)
        } else if let Some(first) = profiles.first() {
            (first.program.clone(), first.args.clone(), first.label.clone())
        } else {
            return Err("No local shell available on this system.".to_string());
        };

        let pty_system = native_pty_system();
        let size = PtySize {
            rows: req.rows.clamp(5, 200),
            cols: req.cols.clamp(20, 400),
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = pty_system
            .openpty(size)
            .map_err(|e| format!("Failed to allocate local PTY: {}", e))?;

        let mut cmd = CommandBuilder::new(&program);
        cmd.args(&args);
        cmd.env("TERM", "xterm-256color");
        if let Some(cwd) = req
            .cwd
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(std::path::PathBuf::from)
            .or_else(dirs::home_dir)
        {
            if cwd.is_dir() {
                cmd.cwd(cwd);
            }
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to start '{}': {}", program, e))?;
        // Drop slave side immediately so reader receives EOF when the child exits.
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {}", e))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to acquire PTY writer: {}", e))?;

        let seq = self.next_id.fetch_add(1, Ordering::SeqCst);
        let session_id = format!("local-{}-{}", std::process::id(), seq);
        let closed = Arc::new(AtomicBool::new(false));

        {
            let mut guard = self
                .sessions
                .lock()
                .map_err(|_| "Local shell manager lock poisoned.".to_string())?;
            guard.insert(
                session_id.clone(),
                LocalShellSession {
                    writer,
                    master: pair.master,
                    child,
                    closed: closed.clone(),
                },
            );
        }

        let sid_thread = session_id.clone();
        let closed_thread = closed;
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let _ = app.emit(
                            "local-shell-output",
                            LocalShellOutputEvent {
                                session_id: sid_thread.clone(),
                                data_b64: BASE64.encode(&buf[..n]),
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
            closed_thread.store(true, Ordering::SeqCst);
            let _ = app.emit(
                "local-shell-closed",
                LocalShellClosedEvent {
                    session_id: sid_thread,
                    reason: "Shell exited.".to_string(),
                },
            );
        });

        Ok(LocalShellStartResponse { session_id, label })
    }

    pub fn write(&self, session_id: &str, data: &str) -> Result<(), String> {
        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| "Local shell manager lock poisoned.".to_string())?;
        let sess = guard
            .get_mut(session_id)
            .ok_or_else(|| format!("Local shell session not found: {}", session_id))?;
        if sess.closed.load(Ordering::SeqCst) {
            return Err("Local shell session is already closed.".to_string());
        }
        sess.writer
            .write_all(data.as_bytes())
            .map_err(|e| format!("Write failed: {}", e))?;
        let _ = sess.writer.flush();
        Ok(())
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let guard = self
            .sessions
            .lock()
            .map_err(|_| "Local shell manager lock poisoned.".to_string())?;
        let sess = guard
            .get(session_id)
            .ok_or_else(|| format!("Local shell session not found: {}", session_id))?;
        sess.master
            .resize(PtySize {
                rows: rows.clamp(5, 200),
                cols: cols.clamp(20, 400),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Resize failed: {}", e))
    }

    pub fn close(&self, session_id: &str) -> Result<(), String> {
        let removed = {
            let mut guard = self
                .sessions
                .lock()
                .map_err(|_| "Local shell manager lock poisoned.".to_string())?;
            guard.remove(session_id)
        };
        if let Some(mut sess) = removed {
            sess.closed.store(true, Ordering::SeqCst);
            let _ = sess.child.kill();
        }
        Ok(())
    }

    pub fn close_all(&self) {
        let drained: Vec<LocalShellSession> = {
            let Ok(mut guard) = self.sessions.lock() else {
                return;
            };
            guard.drain().map(|(_, v)| v).collect()
        };
        for mut sess in drained {
            sess.closed.store(true, Ordering::SeqCst);
            let _ = sess.child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf16le_wsl_distro_list() {
        let sample = "\u{feff}Ubuntu-22.04\r\ndebian\r\n\r\n";
        let bytes: Vec<u8> = sample.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let distros = decode_wsl_list_output(&bytes);
        assert_eq!(distros, vec!["Ubuntu-22.04", "debian"]);
    }

    #[test]
    fn decodes_utf8_wsl_distro_list_fallback() {
        let distros = decode_wsl_list_output(b"Ubuntu\r\nAlpine\n");
        assert_eq!(distros, vec!["Ubuntu", "Alpine"]);
    }
}
