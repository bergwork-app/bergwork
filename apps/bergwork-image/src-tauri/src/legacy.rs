//! The app's identifier changed before the first release: `de.fernwork.bildeditor` → `app.bergwork.image`. Tauri puts
//! settings (recent files), caches (models, scratch) and the WebView's storage (localStorage, IndexedDB) under folders
//! named after the identifier, so a test installation of the old name would start empty. On the first start under the
//! new name, [`migrate`] moves each old folder to the new place, unless the new one exists already (then the old one
//! stays untouched).

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};

pub const OLD_IDENTIFIER: &str = "de.fernwork.bildeditor";

/// Moves `old` to `new` for every pair whose `old` exists and `new` does not; returns the moved pairs.
pub fn migrate_dirs(pairs: &[(PathBuf, PathBuf)]) -> Vec<(PathBuf, PathBuf)> {
    let mut moved = Vec::new();
    for (old, new) in pairs {
        if old == new || !old.is_dir() || new.exists() {
            continue;
        }
        if let Some(parent) = new.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        match std::fs::rename(old, new) {
            Ok(()) => moved.push((old.clone(), new.clone())),
            Err(error) => eprintln!("[legacy] {} → {}: {error}", old.display(), new.display()),
        }
    }
    moved
}

/// The old folder next to a new one (same parent, old identifier as name)
fn sibling(new: &Path) -> Option<PathBuf> {
    Some(new.parent()?.join(OLD_IDENTIFIER))
}

/// Before anything opens a file or a webview: move the old identifier's folders (config, data, local data, cache).
pub fn migrate<R: Runtime>(app: &AppHandle<R>) {
    let path = app.path();
    let mut pairs: Vec<(PathBuf, PathBuf)> = Vec::new();
    for new in [path.app_config_dir(), path.app_data_dir(), path.app_local_data_dir(), path.app_cache_dir()].into_iter().flatten() {
        if pairs.iter().any(|(_, n)| *n == new) {
            continue; // Linux: data and local data are the same folder
        }
        if let Some(old) = sibling(&new) {
            pairs.push((old, new));
        }
    }
    for (old, new) in migrate_dirs(&pairs) {
        eprintln!("[legacy] moved {} → {}", old.display(), new.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_old_folders_once_and_never_over_new_ones() {
        let root = std::env::temp_dir().join(format!("bw-image-legacy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (config, cache) = (root.join("config"), root.join("cache"));
        std::fs::create_dir_all(config.join(OLD_IDENTIFIER)).unwrap();
        std::fs::write(config.join(OLD_IDENTIFIER).join("recent-files.json"), "[1]").unwrap();
        std::fs::create_dir_all(cache.join(OLD_IDENTIFIER)).unwrap();
        std::fs::create_dir_all(cache.join("app.bergwork.image")).unwrap();
        let pairs = vec![
            (config.join(OLD_IDENTIFIER), config.join("app.bergwork.image")),
            (cache.join(OLD_IDENTIFIER), cache.join("app.bergwork.image")),
            (root.join("none").join(OLD_IDENTIFIER), root.join("none").join("app.bergwork.image")),
        ];
        let moved = migrate_dirs(&pairs);
        assert_eq!(moved.len(), 1);
        assert_eq!(std::fs::read_to_string(config.join("app.bergwork.image/recent-files.json")).unwrap(), "[1]");
        assert!(!config.join(OLD_IDENTIFIER).exists());
        // the new cache existed: the old one stays as it was
        assert!(cache.join(OLD_IDENTIFIER).exists());
        assert!(migrate_dirs(&pairs).is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
}
