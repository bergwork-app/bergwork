//! Serialise saves per destination. Whole files and streamed chunks share the
//! same commit point. Only our own receipts authorize post-crash cleanup.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, Metadata};
use std::io::{self, Error, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::SystemTime;
use tempfile::NamedTempFile;

#[derive(Default)]
pub struct Saves {
    chosen: Arc<Queue>,
    resolved: Arc<Queue>,
}

#[derive(Default)]
struct Queue {
    tickets: Mutex<HashMap<PathBuf, (usize, usize)>>,
    ready: Condvar,
}

/// Held across IPC calls by a streaming writer. Aborting also releases the next turn.
pub struct Turn {
    _resolved: Ticket,
    _chosen: Ticket,
}

impl Saves {
    pub fn reserve(&self, path: &Path) -> Turn {
        // Queue before the first network access. The second queue also serialises
        // different paths to the same file, such as a symlink and its target.
        let chosen = self.chosen.take(path.to_owned());
        let target = fs::canonicalize(path).unwrap_or_else(|_| {
            let parent = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(Path::new("."));
            match (fs::canonicalize(parent), path.file_name()) {
                (Ok(parent), Some(name)) => parent.join(name),
                _ => path.to_owned(),
            }
        });
        Turn {
            _resolved: self.resolved.take(target),
            _chosen: chosen,
        }
    }

    /// Include the caller's final stat in the turn.
    pub fn in_turn<T>(&self, path: &Path, work: impl FnOnce() -> T) -> T {
        let _turn = self.reserve(path);
        work()
    }
}

struct Ticket {
    queue: Arc<Queue>,
    path: PathBuf,
}

impl Queue {
    fn take(self: &Arc<Self>, path: PathBuf) -> Ticket {
        let mut tickets = self.tickets.lock().unwrap();
        let entry = tickets.entry(path.clone()).or_default();
        let ticket = entry.1;
        entry.1 += 1;
        while tickets[&path].0 != ticket {
            tickets = self.ready.wait(tickets).unwrap();
        }
        Ticket {
            queue: self.clone(),
            path,
        }
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let mut tickets = self.queue.tickets.lock().unwrap();
        let entry = tickets.get_mut(&self.path).unwrap();
        entry.0 += 1;
        if entry.0 == entry.1 {
            tickets.remove(&self.path);
        }
        self.queue.ready.notify_all();
    }
}

#[cfg(windows)]
fn windows_identity(path: &Path) -> io::Result<(u64, u64)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_READ_ATTRIBUTES,
    };
    let file = File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the live file owns the handle and the output has the required layout.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(Error::last_os_error());
    }
    let index = u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow);
    if index == 0 {
        return Err(ErrorKind::Unsupported.into());
    }
    Ok((u64::from(info.dwVolumeSerialNumber), index))
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    path: PathBuf,
    created: SystemTime,
    #[cfg(any(unix, windows))]
    identity: (u64, u64),
}

impl Receipt {
    fn new(path: &Path, meta: &Metadata) -> io::Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Ok(Self {
            path: path.to_owned(),
            created: meta.created()?,
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino()),
            #[cfg(windows)]
            identity: windows_identity(path)?,
        })
    }

    fn record(path: &Path, directory: &Path) -> io::Result<PathBuf> {
        let receipt = Self::new(path, &fs::metadata(path)?)?;
        fs::create_dir_all(directory)?;
        let marker = directory.join(path.file_name().unwrap());
        let mut file = File::create_new(&marker)?;
        let result = serde_json::to_writer(&mut file, &receipt)
            .map_err(Error::from)
            .and_then(|()| file.sync_all());
        drop(file);
        if let Err(error) = result {
            let _ = fs::remove_file(marker);
            return Err(error);
        }
        Ok(marker)
    }
}

/// Run once before accepting writes. A network volume can take a long time to answer, so only
/// enumerate the local receipts here. Never scan a user's folder for similar-looking names.
pub fn clean_after_crash(directory: &Path) {
    let Ok(files) = fs::read_dir(directory) else {
        return;
    };
    let markers: Vec<_> = files.flatten().map(|file| file.path()).collect();
    if !markers.is_empty() {
        std::thread::spawn(move || {
            for marker in markers {
                let _ = clean_one(&marker);
            }
        });
    }
}

fn clean_one(marker: &Path) -> io::Result<()> {
    let Some(name) = marker.file_name().and_then(|n| n.to_str()) else {
        return Ok(());
    };
    if !name.starts_with(".bergwork-")
        || !name.ends_with(".part")
        || !fs::symlink_metadata(marker)?.is_file()
    {
        return Ok(());
    }
    let old: Receipt = serde_json::from_reader(File::open(marker)?)?;
    if old.path.file_name() != marker.file_name() || !old.path.is_absolute() {
        return Ok(());
    }
    match fs::symlink_metadata(&old.path) {
        Ok(meta) if meta.is_file() => {
            let now = Receipt::new(&old.path, &meta)?;
            #[cfg(any(unix, windows))]
            if old.identity != now.identity {
                return Ok(());
            }
            if old.created != now.created {
                return Ok(());
            }
            fs::remove_file(old.path)?;
        }
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        _ => return Ok(()),
    }
    fs::remove_file(marker)
}

/// A receipt outlives the temporary file. Leave it for startup if removing
/// the part failed, for example because a virus scanner still has it open.
struct Marker {
    path: PathBuf,
    part: PathBuf,
}

impl Drop for Marker {
    fn drop(&mut self) {
        if matches!(fs::symlink_metadata(&self.part), Err(e) if e.kind() == ErrorKind::NotFound) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn writable(path: &Path) -> io::Result<File> {
    let current = fs::symlink_metadata(path)?;
    if !current.is_file() || current.permissions().readonly() {
        return Err(Error::new(
            ErrorKind::PermissionDenied,
            "Choose a writable regular file.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Atomic replacement would silently detach this name from the other links.
        if current.nlink() > 1 {
            return Err(Error::new(
                ErrorKind::PermissionDenied,
                "This file has hard links. Save a copy instead.",
            ));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM,
        };
        // tempfile publishes with FILE_ATTRIBUTE_NORMAL. Do not silently drop these bits.
        if current.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0 {
            return Err(Error::new(
                ErrorKind::PermissionDenied,
                "Hidden or system file. Save a copy instead.",
            ));
        }
    }
    // A writable parent does not grant permission to overwrite the file (ACLs, other owners).
    File::options().write(true).open(path)
}

fn new_destination(path: &Path) -> io::Result<PathBuf> {
    let name = path
        .file_name()
        .ok_or_else(|| Error::other("Missing file name."))?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    Ok(fs::canonicalize(parent)?.join(name))
}

pub struct AtomicFile {
    chosen: PathBuf,
    target: PathBuf,
    original: Option<Metadata>,
    #[cfg(windows)]
    original_id: Option<(u64, u64)>,
    temp: NamedTempFile,
    _marker: Option<Marker>,
}

impl AtomicFile {
    pub fn begin(path: &Path, overwrite: bool, receipts: &Path) -> io::Result<Self> {
        let (target, original) = match fs::symlink_metadata(path) {
            Ok(_) if !overwrite => return Err(ErrorKind::AlreadyExists.into()),
            Ok(_) => {
                // Follow an existing link, including a relative one. A broken link
                // fails here instead of being silently replaced by a regular file.
                let target = retry_sharing_violation(|| fs::canonicalize(path))?;
                let info = retry_sharing_violation(|| writable(&target))?.metadata()?;
                (target, Some(info))
            }
            Err(error) if error.kind() == ErrorKind::NotFound => (new_destination(path)?, None),
            Err(error) => return Err(error),
        };
        // Random, exclusive creation: a crash remnant or a second app instance
        // can never turn into the next stream. Do not sweep lookalikes on a share.
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        if original.is_none() {
            // New files honour the directory's default ACL and the caller's umask.
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o666));
        }
        let temp = builder
            .prefix(".bergwork-")
            .suffix(".part")
            .rand_bytes(20)
            .tempfile_in(target.parent().unwrap())?;
        #[cfg(windows)]
        if original.is_some() {
            retry_sharing_violation(|| copy_dacl(&target, temp.path()))
                .or_else(|error| dacl_failure(error, is_remote(temp.as_file())))?;
        }
        // Creation time and identity can be unavailable on network shares.
        // Leave an orphan there after a crash rather than deleting by name.
        let marker = Receipt::record(temp.path(), receipts)
            .ok()
            .map(|path| Marker {
                path,
                part: temp.path().to_owned(),
            });
        Ok(Self {
            chosen: path.to_owned(),
            #[cfg(windows)]
            original_id: original
                .as_ref()
                .and_then(|_| windows_identity(&target).ok()),
            target,
            original,
            temp,
            _marker: marker,
        })
    }

    pub fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.temp.write_all(bytes)
    }

    /// For hosts that verify the staged bytes before publication. Sync before
    /// reading and do not resume writing after moving the shared file cursor.
    pub fn staged_file(&self) -> &File {
        self.temp.as_file()
    }

    pub fn abort(self) -> io::Result<()> {
        self.temp.close()
    }

    pub fn publish(self) -> io::Result<()> {
        self.publish_unless(|| false)
    }

    pub fn publish_unless(self, cancelled: impl Fn() -> bool) -> io::Result<()> {
        self.publish_owned(
            cancelled,
            #[cfg(unix)]
            keep_owner,
            #[cfg(unix)]
            overwrite,
        )
    }

    fn publish_owned(
        self,
        cancelled: impl Fn() -> bool,
        #[cfg(unix)] keep_owner: impl Fn(&File, &Metadata) -> io::Result<bool>,
        #[cfg(unix)] overwrite: impl FnOnce(&File, &File) -> io::Result<()>,
    ) -> io::Result<()> {
        let Self {
            _marker,
            chosen,
            target,
            original,
            #[cfg(windows)]
            original_id,
            temp,
        } = self;
        #[cfg(unix)]
        if let Some(before) = &original {
            let old = writable(&target)?;
            if !copy_permissions(&old, temp.as_file(), before, keep_owner)? {
                if cancelled() {
                    return Err(ErrorKind::Interrupted.into());
                }
                return write_in_place(temp, &old, &target, overwrite);
            }
        }
        temp.as_file().sync_all()?;
        // Closing the handle before rename also works on shares denying rename of an open file.
        let mut path = Some(temp.into_temp_path());
        retry_sharing_violation(|| {
            // Sync can take a long time. Check again immediately before each rename attempt.
            if let Some(before) = &original {
                let current = writable(&target)?.metadata()?;
                #[cfg(unix)]
                let replaced = {
                    use std::os::unix::fs::MetadataExt;
                    (before.dev(), before.ino()) != (current.dev(), current.ino())
                };
                #[cfg(windows)]
                let replaced = match original_id {
                    Some(id) => windows_identity(&target)? != id,
                    None => false,
                };
                #[cfg(not(any(unix, windows)))]
                let replaced = false;
                if replaced
                    || current.len() != before.len()
                    || current.modified()? != before.modified()?
                {
                    return Err(Error::other(
                        "The file changed while saving. Save a copy instead.",
                    ));
                }
            }
            // The chosen file or a parent directory may be a symlink that was
            // redirected while we wrote the stream. Never publish to its old target.
            let resolved = if original.is_some() {
                fs::canonicalize(&chosen)?
            } else {
                new_destination(&chosen)?
            };
            if resolved != target {
                return Err(Error::other(
                    "The destination changed while saving. Save a copy instead.",
                ));
            }
            if cancelled() {
                return Err(ErrorKind::Interrupted.into());
            }
            let from = path.take().unwrap();
            let result = if original.is_some() {
                from.persist(&target)
            } else {
                from.persist_noclobber(&target)
            };
            result.map_err(|failed| {
                path = Some(failed.path);
                failed.error
            })
        })?;
        // The rename is the commit point. Some shares cannot sync directories,
        // and reporting a failed save after publication would be misleading.
        #[cfg(unix)]
        let _ = File::open(target.parent().unwrap()).and_then(|dir| dir.sync_all());
        Ok(())
    }
}

/// Gives the new file the owner and group of the old one. `false`: only root may do that. Without it the colleague a file
/// belongs to could lose it to whoever saved last, up to the right to read it.
#[cfg(unix)]
fn keep_owner(new: &File, current: &Metadata) -> io::Result<bool> {
    use std::os::unix::fs::{fchown, MetadataExt};
    let fresh = new.metadata()?;
    if (current.uid(), current.gid()) == (fresh.uid(), fresh.gid()) {
        return Ok(true);
    }
    match fchown(new, Some(current.uid()), Some(current.gid())) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::PermissionDenied => Ok(false),
        Err(error) => Err(error),
    }
}

/// A file of someone else that may be written (a team folder): its contents are replaced, owner, group and rights stay. That
/// takes a moment in which the old contents are gone and the new ones not complete, so the whole new version lies beside it
/// first, under a name a person understands and no cleanup touches. It goes only when the file is safely written.
#[cfg(unix)]
fn write_in_place(
    new: NamedTempFile,
    old: &File,
    target: &Path,
    overwrite: impl FnOnce(&File, &File) -> io::Result<()>,
) -> io::Result<()> {
    new.as_file().sync_all()?;
    reserve(old, new.as_file().metadata()?.len())?; // a full disk ends the save before anything is lost
    let (new, rescued) = keep_beside(new, target)?;
    let folder = target.parent().unwrap();
    // The name must be on the disk before the old contents go.
    let _ = File::open(folder).and_then(|dir| dir.sync_all());
    if let Err(error) = overwrite(&new, old) {
        return Err(Error::other(format!(
            "The file could not be written completely ({error}). Your whole version is beside it: {}",
            rescued.file_name().unwrap_or_default().to_string_lossy()
        )));
    }
    let _ = fs::remove_file(rescued);
    Ok(())
}

#[cfg(unix)]
fn reserve(file: &File, length: u64) -> io::Result<()> {
    #[cfg(target_os = "linux")]
    {
        use rustix::{
            fs::{fallocate, FallocateFlags},
            io::Errno,
        };
        match fallocate(file, FallocateFlags::KEEP_SIZE, 0, length.max(1)) {
            Ok(()) | Err(Errno::OPNOTSUPP | Errno::NOSYS | Errno::INVAL) => (),
            Err(error) => return Err(error.into()),
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (file, length);
    Ok(())
}

/// Names the finished file "Plan (rescued).pdf", never over an existing one.
#[cfg(unix)]
fn keep_beside(mut new: NamedTempFile, target: &Path) -> io::Result<(File, PathBuf)> {
    let german = std::env::var("LANG").is_ok_and(|lang| lang.starts_with("de"));
    let word = if german { "gerettet" } else { "rescued" };
    let stem = target.file_stem().unwrap_or_default().to_string_lossy();
    let extension = target.extension().map_or_else(String::new, |e| format!(".{}", e.to_string_lossy()));
    for number in 1..100 {
        let count = if number == 1 { String::new() } else { format!(" {number}") };
        let path = target.with_file_name(format!("{stem} ({word}{count}){extension}"));
        match new.persist_noclobber(&path) {
            Ok(file) => return Ok((file, path)),
            Err(failed) if failed.error.kind() == ErrorKind::AlreadyExists => new = failed.file,
            Err(failed) => return Err(failed.error),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

#[cfg(unix)]
fn overwrite(new: &File, old: &File) -> io::Result<()> {
    use std::io::{Seek, SeekFrom};
    let (mut from, mut to) = (new, old);
    from.seek(SeekFrom::Start(0))?;
    to.seek(SeekFrom::Start(0))?;
    let length = io::copy(&mut from, &mut to)?;
    old.set_len(length)?;
    old.sync_all()
}

/// `false`: the owner cannot be kept, so this file must not take the place of the old one.
#[cfg(unix)]
fn copy_permissions(
    old: &File,
    new: &File,
    before: &Metadata,
    keep_owner: impl Fn(&File, &Metadata) -> io::Result<bool>,
) -> io::Result<bool> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let current = old.metadata()?;
    if (before.dev(), before.ino()) != (current.dev(), current.ino()) {
        return Err(Error::other(
            "The file was replaced while saving. Save a copy instead.",
        ));
    }
    if !keep_owner(new, &current)? {
        return Ok(false);
    }
    #[cfg(target_os = "linux")]
    {
        use rustix::{
            fs::{fgetxattr, fremovexattr, fsetxattr, XattrFlags},
            io::Errno,
        };
        const ACL: &str = "system.posix_acl_access";
        let mut bytes = vec![0; 65_536];
        match fgetxattr(old, ACL, bytes.as_mut_slice()) {
            Ok(n) => fsetxattr(new, ACL, &bytes[..n], XattrFlags::empty())?,
            Err(Errno::NODATA) => match fremovexattr(new, ACL) {
                Ok(()) | Err(Errno::NODATA | Errno::NOTSUP) => (),
                Err(error) => return Err(error.into()),
            },
            Err(Errno::NOTSUP) => (),
            Err(error) => return Err(error.into()),
        }
    }
    new.set_permissions(fs::Permissions::from_mode(current.mode() & 0o777))?;
    Ok(true)
}

#[cfg(windows)]
fn is_remote(file: &File) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileRemoteProtocolInfo, GetFileInformationByHandleEx, FILE_REMOTE_PROTOCOL_INFO,
    };
    // Query the actual sibling, including for mapped drives. Unknown is not remote.
    let mut info = FILE_REMOTE_PROTOCOL_INFO::default();
    // SAFETY: the live file owns the handle and the output matches FileRemoteProtocolInfo.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileRemoteProtocolInfo,
            std::ptr::addr_of_mut!(info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    };
    ok != 0 && info.Protocol != 0
}

#[cfg(any(windows, test))]
fn dacl_failure(error: Error, remote: bool) -> io::Result<()> {
    // SMB Change can allow replacement but deny WRITE_DAC. Only then or on a
    // share without ACL support may the sibling keep the directory's permissions.
    if remote && matches!(error.raw_os_error(), Some(1 | 5 | 50)) {
        Ok(())
    } else {
        Err(error)
    }
}

#[cfg(windows)]
fn copy_dacl(old: &Path, new: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Security::{
        GetFileSecurityW, SetFileSecurityW, DACL_SECURITY_INFORMATION,
    };
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let mut size = 0;
    let old = wide(old);
    // SAFETY: NUL-terminated paths and a DWORD-aligned buffer of the size queried
    // from Windows. Only the access list is copied, never audit policy or owner.
    unsafe {
        GetFileSecurityW(
            old.as_ptr(),
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            0,
            &mut size,
        );
        if size == 0 {
            return Err(Error::last_os_error());
        }
        let mut descriptor = vec![0u32; size.div_ceil(4) as usize];
        let ptr = descriptor.as_mut_ptr().cast();
        if GetFileSecurityW(
            old.as_ptr(),
            DACL_SECURITY_INFORMATION,
            ptr,
            size,
            &mut size,
        ) == 0
            || SetFileSecurityW(wide(new).as_ptr(), DACL_SECURITY_INFORMATION, ptr) == 0
        {
            return Err(Error::last_os_error());
        }
    }
    Ok(())
}

fn retry_sharing_violation<T>(mut op: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    #[cfg(windows)]
    for ms in [20, 50, 100, 200, 400] {
        match op() {
            Err(error) if matches!(error.raw_os_error(), Some(5 | 32 | 33)) => {
                std::thread::sleep(std::time::Duration::from_millis(ms));
            }
            result => return result,
        }
    }
    op()
}

#[cfg(test)]
pub fn replace_file(path: &Path, bytes: &[u8], receipts: &Path) -> io::Result<()> {
    let mut save = AtomicFile::begin(path, true, receipts)?;
    save.write(bytes)?;
    save.publish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_share_can_inherit_permissions_when_acl_copy_is_unavailable() {
        for code in [1, 5, 50, 32, 33, 112] {
            let error = || Error::from_raw_os_error(code);
            assert_eq!(
                dacl_failure(error(), false).unwrap_err().raw_os_error(),
                Some(code)
            );
            assert_eq!(
                dacl_failure(error(), true).is_ok(),
                matches!(code, 1 | 5 | 50)
            );
        }
    }

    #[test]
    fn validation_reads_only_the_pending_bytes_before_publish() {
        use std::io::{Read, Seek};
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("drawing");
        fs::write(&target, b"old").unwrap();
        let mut save = AtomicFile::begin(&target, true, &dir.path().join("receipts")).unwrap();
        save.write(b"new").unwrap();
        let mut reader = save.staged_file();
        reader.sync_all().unwrap();
        reader.rewind().unwrap();
        let mut bytes = [0; 3];
        reader.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"new");
        assert_eq!(fs::read(&target).unwrap(), b"old");
        save.abort().unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"old");
    }

    #[test]
    fn overlapping_saves_publish_in_arrival_order_and_leave_neighbours_alone() {
        let dir = tempfile::tempdir().unwrap();
        let receipts = dir.path().join("receipts");
        let target = dir.path().join("a.pdf");
        let neighbour = dir.path().join(".a.pdf.bergwork-part");
        fs::write(&neighbour, b"unrelated").unwrap();
        let saves = Saves::default();
        let (entered, started) = std::sync::mpsc::channel();
        let (go, wait) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let first = &saves;
            let file = &target;
            let markers = &receipts;
            scope.spawn(move || {
                first.in_turn(file, || {
                    entered.send(()).unwrap();
                    wait.recv().unwrap();
                    replace_file(file, b"AAAAAA", markers).unwrap();
                })
            });
            started.recv().unwrap();
            scope.spawn(|| {
                saves.in_turn(&target, || {
                    assert_eq!(fs::read(&target).unwrap(), b"AAAAAA");
                    replace_file(&target, b"BBBBBBBBB", &receipts).unwrap();
                })
            });
            saves.in_turn(&neighbour, || go.send(()).unwrap());
        });
        assert_eq!(fs::read(&target).unwrap(), b"BBBBBBBBB");
        assert_eq!(fs::read(&neighbour).unwrap(), b"unrelated");
    }

    #[test]
    fn failed_chunk_can_be_aborted_without_touching_the_target() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drawing.fwimg");
        fs::write(&file, b"old").unwrap();
        let receipts = dir.path().join("receipts");
        let mut save = AtomicFile::begin(&file, true, &receipts).unwrap();
        save.write(b"partial").unwrap();
        // Force a real write_all error without filling the machine's disk.
        *save.temp.as_file_mut() = File::open(save.temp.path()).unwrap();
        assert!(save.write(b"more").is_err());
        save.abort().unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        assert_eq!(fs::read_dir(receipts).unwrap().count(), 0);
    }

    #[test]
    fn cancellation_during_sync_still_prevents_publication() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("export.png");
        let receipts = dir.path().join("receipts");
        fs::write(&file, b"old").unwrap();
        let mut save = AtomicFile::begin(&file, true, &receipts).unwrap();
        save.write(b"complete but cancelled").unwrap();
        assert_eq!(
            save.publish_unless(|| true).unwrap_err().kind(),
            ErrorKind::Interrupted
        );
        assert_eq!(fs::read(&file).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        assert_eq!(fs::read_dir(receipts).unwrap().count(), 0);
    }

    #[test]
    fn a_file_locked_after_the_first_chunk_is_not_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("drawing.pdf");
        let receipts = dir.path().join("receipts");
        fs::write(&file, b"old").unwrap();
        let mut save = AtomicFile::begin(&file, true, &receipts).unwrap();
        save.write(b"complete").unwrap();
        let original = fs::metadata(&file).unwrap().permissions();
        let mut locked = original.clone();
        locked.set_readonly(true);
        fs::set_permissions(&file, locked).unwrap();
        let result = save.publish();
        fs::set_permissions(&file, original).unwrap();
        assert_eq!(result.unwrap_err().kind(), ErrorKind::PermissionDenied);
        assert_eq!(fs::read(&file).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        assert_eq!(fs::read_dir(receipts).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn redirected_link_keeps_both_targets_unchanged() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("chosen");
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        fs::write(&first, b"one").unwrap();
        fs::write(&second, b"two").unwrap();
        symlink("first", &link).unwrap();
        let mut save = AtomicFile::begin(&link, true, &dir.path().join("receipts")).unwrap();
        save.write(b"new").unwrap();
        fs::remove_file(&link).unwrap();
        symlink("second", &link).unwrap();
        assert!(save.publish().is_err());
        assert_eq!(fs::read(&first).unwrap(), b"one");
        assert_eq!(fs::read(&second).unwrap(), b"two");
        assert_eq!(fs::read_link(link).unwrap(), Path::new("second"));
    }

    #[cfg(unix)]
    #[test]
    fn new_files_follow_umask_and_hard_links_are_not_detached() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let control = dir.path().join("control");
        fs::write(&control, b"").unwrap();
        let target = dir.path().join("new");
        let receipts = dir.path().join("receipts");
        replace_file(&target, b"original", &receipts).unwrap();
        assert_eq!(
            fs::metadata(&target).unwrap().mode(),
            fs::metadata(control).unwrap().mode()
        );
        fs::hard_link(&target, dir.path().join("other")).unwrap();
        let result = replace_file(&target, b"changed", &receipts);
        assert_eq!(result.unwrap_err().kind(), ErrorKind::PermissionDenied);
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert_eq!(fs::metadata(&target).unwrap().nlink(), 2);
    }

    #[cfg(windows)]
    #[test]
    fn hidden_file_stays_hidden_and_unchanged() {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("hidden");
        File::options()
            .create_new(true)
            .write(true)
            .attributes(FILE_ATTRIBUTE_HIDDEN)
            .open(&target)
            .unwrap()
            .write_all(b"old")
            .unwrap();
        let result = replace_file(&target, b"changed", &dir.path().join("receipts"));
        assert_eq!(result.unwrap_err().kind(), ErrorKind::PermissionDenied);
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert_ne!(
            fs::metadata(&target).unwrap().file_attributes() & FILE_ATTRIBUTE_HIDDEN,
            0
        );
    }

    #[cfg(unix)]
    fn rescued(folder: &Path) -> Option<PathBuf> {
        fs::read_dir(folder).unwrap().flatten().map(|e| e.path()).find(|p| {
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            name.contains("(rescued") || name.contains("(gerettet")
        })
    }

    #[cfg(unix)]
    #[test]
    fn a_write_in_place_that_breaks_off_leaves_the_whole_new_version_beside_the_file() {
        // The old contents are half gone, then the write fails, or the program ends there (nothing is tidied up any more).
        let half = |old: &File| {
            use std::io::{Seek, SeekFrom};
            let mut old = old;
            old.seek(SeekFrom::Start(0)).unwrap();
            old.write_all(b"whole").unwrap();
        };
        for killed in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let receipts = dir.path().join("receipts");
            let path = dir.path().join("Plan 7.pdf");
            fs::write(&path, b"the contents of a colleague").unwrap();
            fs::write(dir.path().join("Plan 7 (rescued).pdf"), b"an older one").unwrap();
            fs::write(dir.path().join("Plan 7 (gerettet).pdf"), b"an older one").unwrap();
            let folder = dir.path().to_path_buf();
            let at = (path.clone(), receipts.clone());
            let save = move || {
                let mut save = AtomicFile::begin(&at.0, true, &at.1).unwrap();
                save.write(b"whole new version").unwrap();
                save.publish_owned(|| false, |_, _| Ok(false), |_, old| {
                    half(old);
                    if killed {
                        // The thread never comes back, as after a power cut: no destructor runs.
                        loop {
                            std::thread::park();
                        }
                    }
                    Err(ErrorKind::StorageFull.into())
                })
            };
            if killed {
                std::thread::spawn(save);
                let started = std::time::Instant::now();
                while !fs::read(&path).unwrap().starts_with(b"whole") {
                    assert!(started.elapsed().as_secs() < 20);
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            } else {
                let error = save().unwrap_err();
                assert_eq!(error.kind(), ErrorKind::Other); // not taken for a read-only file
                assert!(error.to_string().contains(" 2).pdf"), "{error}");
            }
            // The next start.
            for marker in fs::read_dir(&receipts).unwrap().flatten() {
                clean_one(&marker.path()).unwrap();
            }
            assert_eq!(fs::read_dir(&receipts).unwrap().count(), 0);
            let kept: Vec<_> = fs::read_dir(&folder).unwrap().flatten().map(|e| e.path())
                .filter(|p| p.is_file() && fs::read(p).unwrap() == b"whole new version").collect();
            assert_eq!(kept.len(), 1, "killed: {killed}");
            assert!(kept[0].file_name().unwrap().to_string_lossy().ends_with(" 2).pdf"));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_file_of_someone_else_is_written_in_place_and_stays_theirs() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        // Giving a file to root is what the kernel refuses to everyone but root.
        let new = File::create(dir.path().join("new")).unwrap();
        if new.metadata().unwrap().uid() != 0 {
            assert!(!keep_owner(&new, &fs::metadata("/").unwrap()).unwrap());
        }
        let receipts = dir.path().join("receipts");
        for contents in [&b"longer than the old contents"[..], b"short"] {
            let path = dir.path().join("team.pdf");
            fs::write(&path, b"old contents").unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o664)).unwrap();
            let before = fs::metadata(&path).unwrap();
            let mut save = AtomicFile::begin(&path, true, &receipts).unwrap();
            save.write(contents).unwrap();
            save.publish_owned(|| false, |_, _| Ok(false), overwrite).unwrap();
            let after = fs::metadata(&path).unwrap();
            assert_eq!(fs::read(&path).unwrap(), contents);
            assert_eq!((before.ino(), before.mode()), (after.ino(), after.mode()));
            assert_eq!(rescued(dir.path()), None);
        }
        // Cancelled in the last moment: nothing is touched.
        let path = dir.path().join("team.pdf");
        let mut save = AtomicFile::begin(&path, true, &receipts).unwrap();
        save.write(b"never").unwrap();
        assert!(save.publish_owned(|| true, |_, _| Ok(false), overwrite).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"short");
        let left: Vec<_> = fs::read_dir(dir.path()).unwrap().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "part")).collect();
        assert!(left.is_empty());
    }

    #[test]
    fn readonly_file_in_writable_directory_stays_readonly() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked.pdf");
        fs::write(&path, b"original").unwrap();
        let original = fs::metadata(&path).unwrap().permissions();
        let mut locked = original.clone();
        locked.set_readonly(true);
        fs::set_permissions(&path, locked).unwrap();
        let result = replace_file(&path, b"new", dir.path());
        fs::set_permissions(&path, original).unwrap();
        assert_eq!(result.unwrap_err().kind(), ErrorKind::PermissionDenied);
        assert_eq!(fs::read(path).unwrap(), b"original");
    }

    #[test]
    fn crash_cleanup_requires_a_matching_local_receipt_and_file_identity() {
        let dir = tempfile::tempdir().unwrap();
        let receipts = dir.path().join("receipts");
        let path = dir.path().join(".bergwork-unit.part");
        fs::write(&path, b"part").unwrap();
        let marker = Receipt::record(&path, &receipts).unwrap();
        clean_one(&marker).unwrap();
        assert!(!path.exists());
        fs::write(&path, b"part").unwrap();
        let marker = Receipt::record(&path, &receipts).unwrap();
        fs::rename(&path, dir.path().join("moved")).unwrap();
        fs::write(&path, b"foreign").unwrap();
        // Windows can reuse a creation time for a replacement with the same name.
        // Make the timestamps equal so this test also requires the file identity.
        let mut old: Receipt = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
        let other = Receipt::new(&path, &fs::metadata(&path).unwrap()).unwrap();
        assert_ne!(old.identity, other.identity);
        old.created = other.created;
        fs::write(&marker, serde_json::to_vec(&old).unwrap()).unwrap();
        clean_one(&marker).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"foreign");
    }
}
