use crate::models::{LocalFsEntry, LocalFsListResult, LocalFsRoot};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

fn clean_display_path(p: &Path) -> String {
    let raw = p.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{}", rest);
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    raw
}

pub fn list_roots() -> Vec<LocalFsRoot> {
    let mut roots = Vec::new();
    let mut push_unique = |label: &str, p: PathBuf| {
        if !p.exists() {
            return;
        }
        let s = clean_display_path(&p);
        if !roots.iter().any(|r: &LocalFsRoot| r.path.eq_ignore_ascii_case(&s)) {
            roots.push(LocalFsRoot {
                label: label.to_string(),
                path: s,
            });
        }
    };

    if let Some(home) = dirs::home_dir() {
        push_unique("Home", home);
    }
    if let Some(desk) = dirs::desktop_dir() {
        push_unique("Desktop", desk);
    }
    if let Some(dl) = dirs::download_dir() {
        push_unique("Downloads", dl);
    }

    #[cfg(target_os = "windows")]
    {
        for letter in b'A'..=b'Z' {
            let drive = format!("{}:\\", letter as char);
            let p = PathBuf::from(&drive);
            if p.exists() {
                roots.push(LocalFsRoot {
                    label: format!("{}:", letter as char),
                    path: drive,
                });
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        push_unique("/", PathBuf::from("/"));
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(rd) = fs::read_dir("/Volumes") {
            for item in rd.flatten() {
                let p = item.path();
                if p.is_dir() {
                    let name = item.file_name().to_string_lossy().to_string();
                    push_unique(&name, p);
                }
            }
        }
    }

    roots
}

pub fn list_dir(path: Option<&str>) -> Result<LocalFsListResult, String> {
    let target = match path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => PathBuf::from(raw),
        None => dirs::desktop_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from(".")),
    };

    let resolved = fs::canonicalize(&target).unwrap_or(target);
    if !resolved.is_dir() {
        return Err(format!(
            "Local directory not found: {}",
            clean_display_path(&resolved)
        ));
    }

    let read_dir = fs::read_dir(&resolved)
        .map_err(|e| format!("Failed to read {}: {}", clean_display_path(&resolved), e))?;

    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let Ok(meta) = item.metadata() else {
            continue;
        };
        let name = item.file_name().to_string_lossy().to_string();
        let entry_path = clean_display_path(&item.path());
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs());
        entries.push(LocalFsEntry {
            name,
            path: entry_path,
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            mtime,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    let parent = resolved.parent().map(clean_display_path);
    Ok(LocalFsListResult {
        cwd: clean_display_path(&resolved),
        parent,
        entries,
    })
}

pub fn mkdir(path: &str) -> Result<(), String> {
    fs::create_dir_all(path.trim()).map_err(|e| format!("Failed to create folder: {}", e))
}

pub fn delete(path: &str, is_dir: bool) -> Result<(), String> {
    let trimmed = path.trim();
    if is_dir {
        fs::remove_dir_all(trimmed).map_err(|e| format!("Failed to delete folder: {}", e))
    } else {
        fs::remove_file(trimmed).map_err(|e| format!("Failed to delete file: {}", e))
    }
}

pub fn rename(old_path: &str, new_path: &str) -> Result<(), String> {
    fs::rename(old_path.trim(), new_path.trim()).map_err(|e| format!("Failed to rename: {}", e))
}

pub fn exists(path: &str) -> bool {
    Path::new(path.trim()).exists()
}

pub fn get_default_download_dir() -> String {
    let dir = dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir);
    clean_display_path(&dir)
}

pub fn pick_local_folder(initial_dir: Option<&str>) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let mut script = String::from(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.FolderBrowserDialog; \
             $d.ShowNewFolderButton = $true; ",
        );
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let escaped = init.replace('\'', "''");
            script.push_str(&format!(
                "if (Test-Path -LiteralPath '{0}') {{ $d.SelectedPath = '{0}' }}; ",
                escaped
            ));
        }
        script.push_str(
            "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { \
               [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
               Write-Output $d.SelectedPath \
             }",
        );
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-STA", "-Command", &script]);
        crate::tailscale::configure_hidden_command(&mut cmd);
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() {
            None
        } else {
            Some(picked)
        }
    }
    #[cfg(target_os = "linux")]
    {
        let mut zenity = std::process::Command::new("zenity");
        zenity.args(["--file-selection", "--directory"]);
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let arg = if init.ends_with('/') {
                init.to_string()
            } else {
                format!("{}/", init)
            };
            zenity.arg(format!("--filename={}", arg));
        }
        if let Ok(out) = zenity.output() {
            if out.status.success() {
                let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !picked.is_empty() {
                    return Some(picked);
                }
            }
            return None;
        }
        let mut kdialog = std::process::Command::new("kdialog");
        kdialog.arg("--getexistingdirectory");
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            kdialog.arg(init);
        }
        let out = kdialog.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() {
            None
        } else {
            Some(picked)
        }
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("osascript");
        cmd.args(["-e", "POSIX path of (choose folder)"]);
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() {
            None
        } else {
            Some(picked)
        }
    }
}

pub fn pick_save_file(default_name: Option<&str>, initial_dir: Option<&str>) -> Option<String> {
    let fname = default_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("rustdesk-tailscale-vault.rtvault");
    #[cfg(target_os = "windows")]
    {
        let mut script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.SaveFileDialog; \
             $d.Filter = 'RustDeskTailscale Vault Backup (*.rtvault)|*.rtvault|All Files (*.*)|*.*'; \
             $d.DefaultExt = 'rtvault'; \
             $d.AddExtension = $true; \
             $d.OverwritePrompt = $true; \
             $d.FileName = '{}'; ",
            fname.replace('\'', "''")
        );
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let escaped = init.replace('\'', "''");
            script.push_str(&format!(
                "if (Test-Path -LiteralPath '{0}') {{ $d.InitialDirectory = '{0}' }}; ",
                escaped
            ));
        }
        script.push_str(
            "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { \
               [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
               Write-Output $d.FileName \
             }",
        );
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-STA", "-Command", &script]);
        crate::tailscale::configure_hidden_command(&mut cmd);
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
    #[cfg(target_os = "linux")]
    {
        let mut zenity = std::process::Command::new("zenity");
        zenity.args([
            "--file-selection",
            "--save",
            "--confirm-overwrite",
            "--file-filter=*.rtvault",
        ]);
        let init_path = match initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Some(dir) => format!("{}/{}", dir.trim_end_matches('/'), fname),
            None => fname.to_string(),
        };
        zenity.arg(format!("--filename={}", init_path));
        if let Ok(out) = zenity.output() {
            if out.status.success() {
                let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !picked.is_empty() {
                    return Some(picked);
                }
            }
            return None;
        }
        let mut kdialog = std::process::Command::new("kdialog");
        kdialog.args(["--getsavefilename", &init_path, "*.rtvault"]);
        let out = kdialog.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "POSIX path of (choose file name default name \"{}\")",
            fname.replace('"', "\\\"")
        );
        let out = std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
}

pub fn pick_open_file(initial_dir: Option<&str>) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let mut script = String::from(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.OpenFileDialog; \
             $d.Filter = 'RustDeskTailscale Vault Backup (*.rtvault)|*.rtvault|All Files (*.*)|*.*'; \
             $d.CheckFileExists = $true; ",
        );
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let escaped = init.replace('\'', "''");
            script.push_str(&format!(
                "if (Test-Path -LiteralPath '{0}') {{ $d.InitialDirectory = '{0}' }}; ",
                escaped
            ));
        }
        script.push_str(
            "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { \
               [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
               Write-Output $d.FileName \
             }",
        );
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-STA", "-Command", &script]);
        crate::tailscale::configure_hidden_command(&mut cmd);
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
    #[cfg(target_os = "linux")]
    {
        let mut zenity = std::process::Command::new("zenity");
        zenity.args(["--file-selection", "--file-filter=*.rtvault"]);
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            zenity.arg(format!("--filename={}/", init.trim_end_matches('/')));
        }
        if let Ok(out) = zenity.output() {
            if out.status.success() {
                let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !picked.is_empty() {
                    return Some(picked);
                }
            }
            return None;
        }
        let mut kdialog = std::process::Command::new("kdialog");
        kdialog.arg("--getopenfilename");
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            kdialog.arg(init);
        } else {
            kdialog.arg(".");
        }
        kdialog.arg("*.rtvault");
        let out = kdialog.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("osascript")
            .args(["-e", "POSIX path of (choose file)"])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
}

pub fn pick_save_markdown_file(
    default_name: Option<&str>,
    initial_dir: Option<&str>,
) -> Option<String> {
    let fname = default_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("rustdesktailscale-diag.md");
    #[cfg(target_os = "windows")]
    {
        let mut script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.SaveFileDialog; \
             $d.Filter = 'Markdown Report (*.md)|*.md|Text File (*.txt)|*.txt|All Files (*.*)|*.*'; \
             $d.DefaultExt = 'md'; \
             $d.AddExtension = $true; \
             $d.OverwritePrompt = $true; \
             $d.FileName = '{}'; ",
            fname.replace('\'', "''")
        );
        if let Some(init) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            let escaped = init.replace('\'', "''");
            script.push_str(&format!(
                "if (Test-Path -LiteralPath '{0}') {{ $d.InitialDirectory = '{0}' }}; ",
                escaped
            ));
        }
        script.push_str(
            "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { \
               [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
               Write-Output $d.FileName \
             }",
        );
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-STA", "-Command", &script]);
        crate::tailscale::configure_hidden_command(&mut cmd);
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
    #[cfg(target_os = "linux")]
    {
        let mut zenity = std::process::Command::new("zenity");
        zenity.args([
            "--file-selection",
            "--save",
            "--confirm-overwrite",
            "--file-filter=*.md",
        ]);
        let init_path = match initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
            Some(dir) => format!("{}/{}", dir.trim_end_matches('/'), fname),
            None => fname.to_string(),
        };
        zenity.arg(format!("--filename={}", init_path));
        if let Ok(out) = zenity.output() {
            if out.status.success() {
                let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !picked.is_empty() {
                    return Some(picked);
                }
            }
            return None;
        }
        let mut kdialog = std::process::Command::new("kdialog");
        kdialog.args(["--getsavefilename", &init_path, "*.md"]);
        let out = kdialog.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "POSIX path of (choose file name default name \"{}\")",
            fname.replace('"', "\\\"")
        );
        let out = std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_download_dir_is_non_empty() {
        let dir = get_default_download_dir();
        assert!(!dir.trim().is_empty());
    }

    #[test]
    fn local_fs_list_mkdir_rename_delete() {
        let base = std::env::temp_dir().join(format!("rt_local_fs_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        mkdir(&base.to_string_lossy()).unwrap();

        let sub = base.join("folder_a");
        mkdir(&sub.to_string_lossy()).unwrap();
        let file = base.join("sample.txt");
        fs::write(&file, b"hello").unwrap();

        assert!(exists(&file.to_string_lossy()));
        let listed = list_dir(Some(&base.to_string_lossy())).unwrap();
        assert_eq!(listed.entries.len(), 2);
        assert!(listed.entries[0].is_dir);
        assert_eq!(listed.entries[0].name, "folder_a");
        assert_eq!(listed.entries[1].name, "sample.txt");
        assert_eq!(listed.entries[1].size, 5);

        let renamed = base.join("sample_renamed.txt");
        rename(&file.to_string_lossy(), &renamed.to_string_lossy()).unwrap();
        assert!(!exists(&file.to_string_lossy()));
        assert!(exists(&renamed.to_string_lossy()));

        delete(&renamed.to_string_lossy(), false).unwrap();
        delete(&sub.to_string_lossy(), true).unwrap();
        let _ = fs::remove_dir_all(&base);
    }
}
