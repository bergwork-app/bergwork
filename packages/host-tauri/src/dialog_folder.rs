//! The folder a file dialog starts in (Linux only).
//!
//! GTK starts in the working directory unless told otherwise. The start script of an `AppImage` changes that to the
//! program's own `usr` folder, and the bundled `WebKit` needs it to stay there. Unpacked in /tmp
//! (`APPIMAGE_EXTRACT_AND_RUN=1`) that folder is writable, and a document saved there is gone after a restart.
use std::path::{Component, Path, PathBuf};

use rustix::fs::{access, Access};
use tauri::{AppHandle, Manager, Runtime};

/// The first usable folder: the `wanted` ones in order, then the user's documents, then the home folder.
/// `writing` asks for a folder where a file can be created. Never a folder of the program itself.
pub fn dialog_folder<R: Runtime>(
    app: &AppHandle<R>,
    wanted: Vec<PathBuf>,
    writing: bool,
) -> PathBuf {
    let system = [app.path().document_dir().ok(), app.path().home_dir().ok()];
    first_usable(
        wanted.into_iter().chain(system.into_iter().flatten()),
        program_folder().as_deref(),
        writing,
    )
}

/// Without any usable folder the file system root: nothing can be saved there by accident.
fn first_usable(
    mut candidates: impl Iterator<Item = PathBuf>,
    program: Option<&Path>,
    writing: bool,
) -> PathBuf {
    candidates
        .find(|folder| {
            folder.is_dir()
                && folder
                    .canonicalize()
                    .is_ok_and(|real| !belongs_to_program(&real, program))
                && (!writing || access(folder, Access::WRITE_OK | Access::EXEC_OK).is_ok())
        })
        .unwrap_or_else(|| PathBuf::from("/"))
}

/// Where this `AppImage` is mounted or unpacked; `None` for an installed package.
fn program_folder() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?.canonicalize().ok()?;
    program
        .ancestors()
        .skip(1)
        .find(|folder| folder.join("AppRun").exists())
        .map(Path::to_path_buf)
}

/// Also true for the temporary folders of other `AppImage`s and of earlier runs.
fn belongs_to_program(folder: &Path, program: Option<&Path>) -> bool {
    program.is_some_and(|program| folder.starts_with(program))
        || folder.components().any(|part| match part {
            Component::Normal(name) => {
                let name = name.to_string_lossy();
                name.starts_with("appimage_extracted_") || name.starts_with(".mount_")
            }
            _ => false,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    fn folder(root: &Path, name: &str) -> PathBuf {
        let path = root.canonicalize().unwrap().join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn the_first_existing_folder_wins() {
        let root = tempfile::tempdir().unwrap();
        let (used, documents) = (
            folder(root.path(), "used"),
            folder(root.path(), "documents"),
        );
        let pick =
            |list: &[&PathBuf]| first_usable(list.iter().map(|path| (*path).clone()), None, true);
        assert_eq!(pick(&[&used, &documents]), used);
        assert_eq!(pick(&[&root.path().join("gone"), &documents]), documents);
        let file = root.path().join("file");
        fs::write(&file, b"x").unwrap();
        assert_eq!(pick(&[&file, &documents]), documents);
        assert_eq!(pick(&[]), Path::new("/"));
    }

    #[test]
    fn the_program_is_never_offered() {
        let root = tempfile::tempdir().unwrap();
        let program = folder(root.path(), "squashfs-root");
        let inside = folder(&program, "usr");
        let documents = folder(root.path(), "documents");
        let offered = |from: PathBuf| {
            first_usable([from, documents.clone()].into_iter(), Some(&program), true)
        };
        assert_eq!(offered(program.clone()), documents);
        assert_eq!(offered(inside.clone()), documents);
        assert_eq!(
            offered(folder(root.path(), "appimage_extracted_0a1b/usr")),
            documents
        );
        assert_eq!(
            offered(folder(root.path(), ".mount_berg1X2/usr/bin")),
            documents
        );
        let link = root.path().join("link");
        std::os::unix::fs::symlink(&inside, &link).unwrap();
        assert_eq!(offered(link), documents);
        let sibling = folder(root.path(), "squashfs-root-notes");
        assert_eq!(offered(sibling.clone()), sibling);
    }

    #[test]
    fn a_read_only_folder_is_offered_for_opening_only() {
        let root = tempfile::tempdir().unwrap();
        let (locked, documents) = (
            folder(root.path(), "locked"),
            folder(root.path(), "documents"),
        );
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
        // The super user may write everywhere.
        if access(&locked, Access::WRITE_OK).is_err() {
            assert_eq!(
                first_usable([locked.clone(), documents.clone()].into_iter(), None, true),
                documents
            );
        }
        assert_eq!(
            first_usable([locked.clone(), documents].into_iter(), None, false),
            locked
        );
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    }
}
