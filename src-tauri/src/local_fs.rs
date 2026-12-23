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

#[cfg(test)]
mod tests {
    use super::*;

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
