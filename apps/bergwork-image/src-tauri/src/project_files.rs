//! One owner per project across the app's windows. The canonical name survives atomic replacement.
use crate::host::FileReference;
use serde::Serialize;
use std::{collections::HashMap, fs, io, path::Path, sync::Mutex, time::UNIX_EPOCH};
use tauri::{Emitter, Manager, State, WebviewWindow};

#[derive(Serialize)]
pub struct FileState {
    key: String,
    stamp: Option<String>,
}

fn inspect(path: &Path) -> io::Result<FileState> {
    let (canonical, stamp) = match fs::canonicalize(path) {
        Ok(canonical) => {
            let metadata = fs::metadata(&canonical)?;
            let modified = metadata
                .modified()?
                .duration_since(UNIX_EPOCH)
                .map_err(io::Error::other)?
                .as_nanos();
            let stamp = format!("{modified}:{}", metadata.len());
            #[cfg(unix)]
            let stamp = {
                use std::os::unix::fs::MetadataExt;
                format!(
                    "{stamp}:{}:{}:{}:{}",
                    metadata.dev(),
                    metadata.ino(),
                    metadata.ctime(),
                    metadata.ctime_nsec()
                )
            };
            (canonical, Some(stamp))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let Some((parent, name)) = path.parent().zip(path.file_name()) else {
                return Err(error);
            };
            (fs::canonicalize(parent)?.join(name), None)
        }
        Err(error) => return Err(error),
    };
    let key = canonical.to_string_lossy().into_owned();
    #[cfg(windows)]
    let key = key.to_lowercase();
    Ok(FileState { key, stamp })
}

#[tauri::command(async)]
pub fn project_file_state(path: String) -> Result<FileState, String> {
    inspect(Path::new(&path)).map_err(|error| error.to_string())
}

#[derive(Default)]
pub struct Owners(Mutex<HashMap<String, String>>);

#[tauri::command]
pub fn claim_project(
    window: WebviewWindow,
    state: State<'_, Owners>,
    key: String,
    activate: Option<FileReference>,
) -> Result<bool, String> {
    let mut owners = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(owner) = owners.get(&key).filter(|label| *label != window.label()) {
        if let Some(other) = window.get_webview_window(owner) {
            drop(owners);
            if let Some(file) = activate {
                other
                    .emit_to(other.label(), "fernwork-open-files", [file])
                    .map_err(|error| error.to_string())?;
                let _ = other.unminimize();
                let _ = other.set_focus();
            }
            return Ok(false);
        }
    }
    owners.insert(key, window.label().to_owned());
    Ok(true)
}

#[tauri::command]
pub fn release_project(
    window: WebviewWindow,
    state: State<'_, Owners>,
    key: String,
) -> Result<(), String> {
    let mut owners = state.0.lock().map_err(|error| error.to_string())?;
    if owners
        .get(&key)
        .is_some_and(|label| label == window.label())
    {
        owners.remove(&key);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aliases_and_replacements_share_a_key_but_not_a_stamp() {
        let dir = std::env::temp_dir().join(format!("image-file-state-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("map.fwimg");
        let before = inspect(&path).unwrap();
        assert!(before.stamp.is_none());
        fs::write(&path, "first").unwrap();
        let first = inspect(&dir.join("./map.fwimg")).unwrap();
        assert_eq!(first.key, before.key);
        assert!(first.stamp.is_some());
        #[cfg(unix)]
        {
            let alias = dir.join("link.fwimg");
            std::os::unix::fs::symlink(&path, &alias).unwrap();
            let linked = inspect(&alias).unwrap();
            assert_eq!(linked.key, first.key);
            assert_eq!(linked.stamp, first.stamp);
            fs::remove_file(alias).unwrap();
        }
        fs::write(&path, "new contents").unwrap();
        let second = inspect(&path).unwrap();
        assert_eq!(second.key, first.key);
        assert_ne!(second.stamp, first.stamp);
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
