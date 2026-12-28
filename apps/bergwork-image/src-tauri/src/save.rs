//! Image sends bounded chunks. A save holds its turn for this destination from
//! begin until commit/abort, without keeping the registry locked between calls.
use crate::atomic_file::{self, AtomicFile, Turn};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{self, Error, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Mutex,
    },
};

/// Different webviews share the queue but never an IPC transaction. Reusing the
/// same label after reload creates a new owner with a fresh transaction map.
pub struct Windows {
    shared: Arc<Shared>,
    windows: Mutex<HashMap<String, Arc<Saves>>>,
}

struct Shared {
    receipts: PathBuf,
    queue: atomic_file::Saves,
    next: AtomicU32,
}

impl Windows {
    pub fn new(receipts: PathBuf) -> Self {
        atomic_file::clean_after_crash(&receipts);
        Self {
            shared: Arc::new(Shared {
                receipts,
                queue: atomic_file::Saves::default(),
                next: AtomicU32::new(0),
            }),
            windows: Mutex::default(),
        }
    }

    pub fn for_window(&self, label: &str) -> Arc<Saves> {
        self.windows
            .lock()
            .unwrap()
            .entry(label.to_owned())
            .or_insert_with(|| {
                Arc::new(Saves {
                    shared: self.shared.clone(),
                    active: Mutex::default(),
                    closed: AtomicBool::new(false),
                })
            })
            .clone()
    }

    pub fn detach(&self, label: &str) {
        let Some(owner) = self.windows.lock().unwrap().remove(label) else {
            return;
        };
        let mut active = owner.active.lock().unwrap();
        owner.closed.store(true, Ordering::Release);
        for pending in active.values() {
            pending.cancelled.store(true, Ordering::Release);
        }
        // Unlinking on a network drive must not hold up the window event loop.
        if !active.is_empty() {
            let orphaned = std::mem::take(&mut *active);
            std::thread::spawn(move || drop(orphaned));
        }
    }
}

pub struct Saves {
    shared: Arc<Shared>,
    active: Mutex<HashMap<u32, Arc<Pending>>>,
    closed: AtomicBool,
}

struct Stream {
    file: AtomicFile,
    sealed: bool,
}

struct Model {
    size: u64,
    sha256: String,
}

impl Model {
    fn verify(&self, mut file: &std::fs::File) -> io::Result<()> {
        file.sync_all()?;
        if file.metadata()?.len() != self.size {
            return Err(Error::other("Model size mismatch"));
        }
        file.rewind()?;
        let mut hash = Sha256::new();
        io::copy(&mut file, &mut hash)?;
        if format!("{:x}", hash.finalize()) != self.sha256 {
            return Err(Error::other("Model checksum mismatch"));
        }
        Ok(())
    }
}

struct Pending {
    model: Option<Model>,
    file: Mutex<Option<Stream>>,
    cancelled: AtomicBool,
    _turn: Turn,
}

fn inactive() -> Error {
    Error::other("This save is no longer active.")
}

impl Saves {
    pub fn begin(&self, path: &Path, overwrite: bool) -> io::Result<u32> {
        self.open(path, overwrite, None)
    }

    pub fn begin_model(&self, path: &Path, size: u64, sha256: String) -> io::Result<u32> {
        self.open(path, true, Some(Model { size, sha256 }))
    }

    fn open(&self, path: &Path, overwrite: bool, model: Option<Model>) -> io::Result<u32> {
        let turn = self.shared.queue.reserve(path);
        if self.closed.load(Ordering::Acquire) {
            return Err(inactive());
        }
        let file = AtomicFile::begin(path, overwrite, &self.shared.receipts)?;
        let mut active = self.active.lock().map_err(|_| inactive())?;
        // Closing may also have raced opening this file or creating its receipt.
        if self.closed.load(Ordering::Acquire) {
            return Err(inactive());
        }
        let id = self.shared.next.fetch_add(1, Ordering::Relaxed);
        active.insert(
            id,
            Arc::new(Pending {
                model,
                file: Mutex::new(Some(Stream { file, sealed: false })),
                cancelled: AtomicBool::new(false),
                _turn: turn,
            }),
        );
        Ok(id)
    }

    fn get(&self, id: u32) -> io::Result<Arc<Pending>> {
        self.active
            .lock()
            .map_err(|_| inactive())?
            .get(&id)
            .cloned()
            .ok_or_else(inactive)
    }

    fn remove(&self, id: u32) -> io::Result<Option<Arc<Pending>>> {
        Ok(self.active.lock().map_err(|_| inactive())?.remove(&id))
    }

    fn access<T>(&self, id: u32, work: impl FnOnce(&mut Stream) -> io::Result<T>) -> io::Result<T> {
        // A slow share must not hold up an unrelated writer or cancellation.
        let entry = self.get(id)?;
        let mut file = entry.file.lock().map_err(|_| inactive())?;
        let result = work(file.as_mut().ok_or_else(inactive)?);
        if result.is_err() {
            file.take(); // A failed read or write forbids publication, even on lost IPC.
            self.remove(id)?;
        }
        result
    }

    pub fn write(&self, id: u32, chunk: &[u8]) -> io::Result<()> {
        self.access(id, |stream| {
            if stream.sealed {
                return Err(Error::other("This save is already being verified."));
            }
            stream.file.write(chunk)
        })
    }

    pub fn staged_size(&self, id: u32) -> io::Result<u64> {
        self.access(id, |stream| {
            let file = stream.file.staged_file();
            file.sync_all()?;
            stream.sealed = true;
            Ok(file.metadata()?.len())
        })
    }

    pub fn read_staged(&self, id: u32, offset: u64, length: usize) -> io::Result<Vec<u8>> {
        self.access(id, |stream| {
            if !stream.sealed || length > 1024 * 1024 {
                return Err(Error::other("Invalid save verification request."));
            }
            let mut reader = stream.file.staged_file();
            reader.seek(SeekFrom::Start(offset))?;
            let mut bytes = vec![0; length];
            reader.read_exact(&mut bytes)?;
            Ok(bytes)
        })
    }

    pub fn abort(&self, id: u32) -> io::Result<()> {
        if let Some(entry) = self.remove(id)? {
            entry.cancelled.store(true, Ordering::Release);
            let mut file = entry.file.lock().map_err(|_| inactive())?;
            if let Some(stream) = file.take() {
                stream.file.abort()?;
            }
        }
        Ok(())
    }

    pub fn finish(&self, id: u32) -> io::Result<()> {
        let entry = self.get(id)?;
        let stream = entry
            .file
            .lock()
            .map_err(|_| inactive())?
            .take()
            .ok_or_else(inactive)?;
        // Keep the turn and cancellation flag alive through sync and any Windows retries.
        // Verify the actual temporary file. No other write can follow this check.
        let verified = entry.model.as_ref().map_or(Ok(()), |model| model.verify(stream.file.staged_file()));
        let result = verified.and_then(|()| stream.file.publish_unless(|| entry.cancelled.load(Ordering::Acquire)));
        self.remove(id)?;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[cfg(windows)]
    use std::fs::File;
    #[test]
    fn model_size_and_digest_are_checked_before_replacing_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("model.onnx");
        fs::write(&target, b"old").unwrap();
        let windows = Windows::new(dir.path().join("receipts"));
        let saves = windows.for_window("main");
        let hash = format!("{:x}", Sha256::digest(b"abcd"));
        for tail in [b"c".as_slice(), b"cx", b"cde"] {
            let id = saves.begin_model(&target, 4, hash.clone()).unwrap();
            saves.write(id, b"ab").unwrap();
            saves.write(id, tail).unwrap();
            assert!(saves.finish(id).is_err());
            assert_eq!(fs::read(&target).unwrap(), b"old");
            assert!(saves.write(id, b"d").is_err());
        }
        let id = saves.begin_model(&target, 4, hash.clone()).unwrap();
        saves.write(id, b"ab").unwrap();
        saves.abort(id).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"old");
        let id = saves.begin_model(&target, 4, hash).unwrap();
        saves.write(id, b"ab").unwrap();
        saves.write(id, b"cd").unwrap();
        saves.finish(id).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"abcd");
        assert_eq!(fs::read_dir(dir.path()).unwrap().filter(|e| e.as_ref().unwrap().path().is_file()).count(), 1);
    }

    #[test]
    fn staged_project_is_synced_and_sealed_before_bounded_readback() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("drawing.fwimg");
        let windows = Windows::new(dir.path().join("receipts"));
        let saves = windows.for_window("main");
        fs::write(&target, b"old").unwrap();
        for failure in ["early", "late", "oversize", "short", "invalid", "success"] {
            let id = saves.begin(&target, true).unwrap();
            saves.write(id, b"ab").unwrap();
            saves.write(id, b"cd").unwrap();
            if failure == "early" {
                assert!(saves.read_staged(id, 1, 2).is_err());
            } else {
                assert_eq!(saves.staged_size(id).unwrap(), 4);
                assert!(windows.for_window("other").read_staged(id, 0, 1).is_err());
                assert_eq!(saves.read_staged(id, 1, 2).unwrap(), b"bc");
                assert_eq!(saves.read_staged(id, 0, 1).unwrap(), b"a");
                assert_eq!(fs::read(&target).unwrap(), b"old");
                match failure {
                    "late" => assert!(saves.write(id, b"late").is_err()),
                    "oversize" => assert!(saves.read_staged(id, 0, 1024 * 1024 + 1).is_err()),
                    "short" => assert!(saves.read_staged(id, 2, 3).is_err()),
                    "invalid" => saves.abort(id).unwrap(),
                    _ => {
                        saves.finish(id).unwrap();
                        assert_eq!(fs::read(&target).unwrap(), b"abcd");
                        break;
                    }
                }
            }
            assert!(saves.finish(id).is_err());
            assert_eq!(fs::read(&target).unwrap(), b"old");
            assert!(!fs::read_dir(dir.path()).unwrap().any(|entry| {
                entry.unwrap().path().extension().is_some_and(|ext| ext == "part")
            }));
        }
    }

    #[test]
    fn interrupted_save_keeps_the_old_file_bit_for_bit() {
        let dir = std::env::temp_dir().join(format!("image-abort-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let target = dir.join("drawing.fwimg");
        let original = b"\0\xffprevious complete project\0";
        std::fs::write(&target, original).unwrap();
        let receipts = tempfile::tempdir().unwrap();
        let saves = Windows::new(receipts.path().to_owned()).for_window("main");
        let id = saves.begin(&target, true).unwrap();
        saves.write(id, b"partial").unwrap();
        let during = std::fs::read(&target).unwrap();
        saves.abort(id).unwrap();
        let after = std::fs::read(&target).unwrap();
        let files = std::fs::read_dir(&dir).unwrap().count();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(after, original);
        assert_eq!(during, original);
        assert_eq!(files, 1);
    }

    #[test]
    fn process_exit_mid_stream_keeps_the_old_file_and_restart_removes_the_part() {
        use std::{
            process,
            time::{Duration, Instant},
        };
        const CHILD: &str = "IMAGE_TEST_EXIT_MID_STREAM";
        let original = b"\0\xffcomplete project\0";
        if let Some(directory) = std::env::var_os(CHILD) {
            let directory = PathBuf::from(directory);
            let target = directory.join("project.fwimg");
            assert_eq!(fs::read(&target).unwrap(), original);
            let saves = Windows::new(directory.join("receipts")).for_window("main");
            let id = saves.begin(&target, true).unwrap();
            saves.write(id, b"partial").unwrap();
            process::exit(23); // Deliberately skip Rust destructors and the IPC abort command.
        }

        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("project.fwimg");
        let receipts = dir.path().join("receipts");
        fs::write(&target, original).unwrap();
        let status = process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "save::tests::process_exit_mid_stream_keeps_the_old_file_and_restart_removes_the_part"])
            .env(CHILD, dir.path())
            .status().unwrap();
        assert_eq!(status.code(), Some(23));
        assert_eq!(fs::read(&target).unwrap(), original);
        let receipt = fs::read_dir(&receipts).unwrap().next().unwrap().unwrap();
        let part = dir.path().join(receipt.file_name());
        assert_eq!(fs::read(&part).unwrap(), b"partial");

        let _restart = Windows::new(receipts);
        let deadline = Instant::now() + Duration::from_secs(5);
        while receipt.path().exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!part.exists() && !receipt.path().exists());
        assert_eq!(fs::read(target).unwrap(), original);
    }

    #[cfg(windows)]
    #[test]
    fn a_persistent_sharing_violation_does_not_destroy_the_original() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drawing.fwimg");
        fs::write(&file, b"old").unwrap();
        let receipts = tempfile::tempdir().unwrap();
        let saves = Windows::new(receipts.path().to_owned()).for_window("main");
        let id = saves.begin(&file, true).unwrap();
        saves.write(id, b"new").unwrap();
        // FILE_SHARE_READ | FILE_SHARE_WRITE, but no FILE_SHARE_DELETE.
        let lock = File::options()
            .read(true)
            .share_mode(3)
            .open(&file)
            .unwrap();
        assert!(saves.finish(id).is_err());
        drop(lock);
        assert_eq!(fs::read(&file).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn transient_scanner_lock_releases_before_the_final_attempt() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drawing.fwimg");
        fs::write(&file, b"old").unwrap();
        let receipts = tempfile::tempdir().unwrap();
        let saves = Windows::new(receipts.path().to_owned()).for_window("main");
        let id = saves.begin(&file, true).unwrap();
        saves.write(id, b"complete").unwrap();
        let lock = File::options()
            .read(true)
            .share_mode(3)
            .open(&file)
            .unwrap();
        std::thread::scope(|scope| {
            scope.spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(55));
                drop(lock);
            });
            saves.finish(id).unwrap();
        });
        assert_eq!(fs::read(&file).unwrap(), b"complete");
    }

    #[test]
    fn a_disappearing_window_releases_its_stream_and_cannot_reuse_the_label() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drawing.fwimg");
        fs::write(&file, b"old").unwrap();
        let windows = Windows::new(dir.path().join("receipts"));
        let first = windows.for_window("main");
        let second = windows.for_window("other");
        let id = first.begin(&file, true).unwrap();
        first.write(id, b"partial").unwrap();
        assert!(second.finish(id).is_err());
        windows.detach("main");
        let next = second.begin(&file, true).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"old");
        second.write(next, b"complete").unwrap();
        second.finish(next).unwrap();
        assert!(first.begin(&file, true).is_err());
        assert!(first.finish(id).is_err());
        let reload = windows.for_window("main");
        let last = reload.begin(&file, true).unwrap();
        assert!(reload.write(id, b"late").is_err());
        reload.abort(last).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"complete");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn concurrent_streams_get_separate_turns_and_never_mix() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drawing.fwimg");
        let receipts = tempfile::tempdir().unwrap();
        let saves = Windows::new(receipts.path().to_owned()).for_window("main");
        let id = saves.begin(&file, true).unwrap();
        saves.write(id, b"one").unwrap();
        let first = fs::read_dir(dir.path())
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        std::thread::scope(|scope| {
            let next = scope.spawn(|| {
                let second = saves.begin(&file, true).unwrap();
                assert_eq!(fs::read(&file).unwrap(), b"one complete");
                assert!(!first.exists());
                saves.write(second, b"two").unwrap();
                saves.finish(second).unwrap();
            });
            saves.write(id, b" complete").unwrap();
            saves.finish(id).unwrap();
            next.join().unwrap();
        });
        assert_eq!(fs::read(&file).unwrap(), b"two");
        assert_eq!(fs::read_dir(receipts.path()).unwrap().count(), 0);
    }

    #[test]
    fn only_a_complete_save_replaces_the_target() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("export.png");
        let remnant = dir.path().join(".bergwork-image-0123456789abcdef.part");
        fs::write(&remnant, b"unrelated").unwrap();
        fs::write(&file, b"old").unwrap();
        let receipts = tempfile::tempdir().unwrap();
        let saves = Windows::new(receipts.path().to_owned()).for_window("main");
        let first = saves.begin(&file, true).unwrap();
        saves.write(first, b"first").unwrap();
        saves.write(first, b" second").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"old");
        saves.finish(first).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"first second");
        let next = saves.begin(&file, true).unwrap();
        assert!(saves.write(first, b"late").is_err());
        saves.abort(first).unwrap();
        saves.write(next, b"next").unwrap();
        saves.finish(next).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"next");
        assert_eq!(fs::read(&remnant).unwrap(), b"unrelated");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn failed_commit_and_new_file_race_leave_only_the_original() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drawing.psd");
        let receipts = tempfile::tempdir().unwrap();
        let saves = Windows::new(receipts.path().to_owned()).for_window("main");
        let id = saves.begin(&file, false).unwrap();
        saves.write(id, b"new").unwrap();
        fs::write(&file, b"other").unwrap();
        assert!(saves.finish(id).is_err());
        assert!(saves.begin(&file, false).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"other");
        let id = saves.begin(&file, true).unwrap();
        saves.write(id, b"new").unwrap();
        fs::write(&file, b"changed while saving").unwrap();
        assert!(saves.finish(id).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"changed while saving");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn follows_links_preserves_permissions_and_refuses_dangling_links() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("data");
        let link = dir.path().join("drawing.fwimg");
        symlink("data", &link).unwrap();
        let receipts = tempfile::tempdir().unwrap();
        let saves = Windows::new(receipts.path().to_owned()).for_window("main");
        assert!(saves.begin(&link, true).is_err());
        fs::write(&target, b"old").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();
        let id = saves.begin(&link, true).unwrap();
        saves.write(id, b"new").unwrap();
        saves.finish(id).unwrap();
        assert!(link.is_symlink());
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o640
        );
        fs::set_permissions(&target, fs::Permissions::from_mode(0o440)).unwrap();
        assert!(saves.begin(&link, true).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
