use memmap2::{Mmap, MmapOptions};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Manager, State};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Segment {
    offset: u64,
    length: usize,
}

#[derive(Default, Serialize, Deserialize)]
struct ScratchIndex {
    entries: HashMap<String, Vec<Segment>>,
    /// Counts the stored versions, so the newest index file wins.
    #[serde(default)]
    generation: u64,
}

impl ScratchIndex {
    /// Before 0.1.4 there was only the durable index, without a generation. Whoever went back to such a version and worked on
    /// has copies in it that the quick indexes, left behind and never read by that version, do not know. Which of the two is
    /// newer cannot be told, so both count: rather an old copy is offered once more than a new one is lost. No version writes
    /// into a used part of the data file, all of them add to its end, so the entries of both stay true.
    fn joined_with(mut self, earlier: Self) -> Self {
        for (key, segments) in earlier.entries {
            let known = self.entries.get(&key);
            let key = match known {
                // A tile lies under the hash of its content: either entry will do.
                Some(_) if !key.starts_with("recovery/") => key,
                // A journal only grows. The longer one holds the shorter one.
                Some(known) if known.starts_with(&segments) => continue,
                Some(known) if !segments.starts_with(known) => {
                    format!("{}-earlier.fwj", key.trim_end_matches(".fwj"))
                }
                _ => key,
            };
            self.entries.insert(key, segments);
        }
        self
    }
}

/// Written at once, without waiting for the disk: enough to find everything again when the program ends abruptly.
/// Only `INDEX` promises that the data itself has reached the disk, which matters after a power cut.
/// Two files taken in turn, so the one before stays whole while the next is written. They stay open and are overwritten in
/// place: creating or renaming a file waited up to 2.8 s on a busy btrfs disk, writing into an open one 0.3 ms.
const QUICK_INDEXES: [&str; 2] = ["scratch-index.quick-0", "scratch-index.quick-1"];
/// Mark, generation, length and checksum of the index that follows.
const QUICK_HEADER: usize = 32;
const QUICK_MARK: &[u8; 8] = b"FWQUICK1";
const INDEX: &str = "scratch-index.json";
/// One file at most, and not for ever: while it lies there, the data file does not shrink.
const UNREADABLE_INDEX: &str = "scratch-index.unreadable.json";
const KEEP_UNREADABLE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

struct ScratchFile {
    directory: PathBuf,
    file: File,
    index: ScratchIndex,
    /// Counts writes and removals, so a flush knows whether an earlier one has covered it.
    changes: u64,
}

/// What one flush stores, taken while nobody writes. Waiting for the disk happens without the lock.
struct Snapshot {
    directory: PathBuf,
    file: File,
    index: Vec<u8>,
    generation: u64,
    changes: u64,
    empty: bool,
}

pub struct ScratchManager {
    scratch: Mutex<ScratchFile>,
    /// Held while a quick index is written, so an older one never follows a newer one.
    published: Mutex<QuickIndex>,
    /// One flush after the other, so an older index never replaces a newer one.
    /// Holds the changes the durable index covers: of many windows waiting, one flush serves all.
    flushing: Mutex<u64>,
}

fn checksum(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |value, byte| {
        (value ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

struct QuickIndex {
    files: [Option<File>; 2],
    /// The file that does not hold the newest index.
    next: usize,
    generation: u64,
}

impl QuickIndex {
    /// A file that cannot be used counts as empty: the durable index still works.
    fn open(directory: &Path) -> (Self, Option<ScratchIndex>) {
        let mut found: [Option<ScratchIndex>; 2] = [None, None];
        let files = [0, 1].map(|slot| {
            let mut file = OpenOptions::new()
                .create(true)
                .truncate(false)
                .read(true)
                .write(true)
                .open(directory.join(QUICK_INDEXES[slot]))
                .ok()?;
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).ok()?;
            found[slot] = Self::parse(&bytes);
            Some(file)
        });
        let generation = |slot: usize| found[slot].as_ref().map_or(0, |index| index.generation);
        let next = usize::from(generation(0) > generation(1));
        let quick = Self {
            files,
            next,
            generation: generation(1 - next),
        };
        let newest = found[1 - next].take();
        (quick, newest)
    }

    fn parse(bytes: &[u8]) -> Option<ScratchIndex> {
        let number = |at: usize| Some(u64::from_le_bytes(bytes.get(at..at + 8)?.try_into().ok()?));
        if bytes.get(..8)? != QUICK_MARK {
            return None;
        }
        let length = usize::try_from(number(16)?).ok()?;
        let index = bytes.get(QUICK_HEADER..QUICK_HEADER.checked_add(length)?)?;
        if checksum(index) != number(24)? {
            return None;
        }
        let index: ScratchIndex = serde_json::from_slice(index).ok()?;
        (index.generation == number(8)?).then_some(index)
    }

    fn store(&mut self, snapshot: &Snapshot) -> Result<(), String> {
        let mut bytes = Vec::with_capacity(QUICK_HEADER + snapshot.index.len());
        bytes.extend_from_slice(QUICK_MARK);
        bytes.extend_from_slice(&snapshot.generation.to_le_bytes());
        bytes.extend_from_slice(&(snapshot.index.len() as u64).to_le_bytes());
        bytes.extend_from_slice(&checksum(&snapshot.index).to_le_bytes());
        bytes.extend_from_slice(&snapshot.index);
        // After an error the same file is tried again; the other one still holds the newest whole index.
        let file = self.files[self.next]
            .as_mut()
            .ok_or("the quick index is not available")?;
        let size = bytes.len() as u64;
        file.metadata()
            .and_then(|metadata| {
                // Growing takes as long as creating, so it happens in large steps.
                if metadata.len() < size {
                    file.set_len(size.next_power_of_two().max(1 << 16))?;
                }
                file.seek(SeekFrom::Start(0))?;
                file.write_all(&bytes)
            })
            .map_err(|error| error.to_string())?;
        self.generation = snapshot.generation;
        self.next = 1 - self.next;
        Ok(())
    }
}

impl Snapshot {
    fn store_durable(&self) -> Result<(), String> {
        self.file.sync_data().map_err(|error| error.to_string())?;
        let temporary = self.directory.join(format!("{INDEX}.tmp"));
        fs::write(&temporary, &self.index).map_err(|error| error.to_string())?;
        // Windows: FlushFileBuffers needs a handle with write access (a read-only handle fails with os error 5).
        OpenOptions::new()
            .write(true)
            .open(&temporary)
            .and_then(|file| file.sync_all())
            .map_err(|error| error.to_string())?;
        fs::rename(temporary, self.directory.join(INDEX)).map_err(|error| error.to_string())
    }
}

/// An index that cannot be read is set aside instead of being overwritten, and the data it names is kept (`flush`).
fn read_index(path: PathBuf) -> Result<Option<ScratchIndex>, String> {
    match fs::read(&path) {
        Ok(bytes) => {
            let index = serde_json::from_slice(&bytes).ok();
            if index.is_none() && !bytes.is_empty() {
                fs::write(path.with_file_name(UNREADABLE_INDEX), &bytes)
                    .map_err(|error| error.to_string())?;
            }
            Ok(index)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 512
        && !key.starts_with('/')
        && !key.contains('\\')
        && !key.chars().any(|character| character.is_control())
        && key
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

impl ScratchFile {
    fn open(directory: PathBuf) -> Result<(Self, QuickIndex), String> {
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(directory.join("scratch.bin"))
            .map_err(|error| error.to_string())?;
        let set_aside = directory.join(UNREADABLE_INDEX);
        let age = fs::metadata(&set_aside).and_then(|file| file.modified());
        if age.is_ok_and(|time| time.elapsed().is_ok_and(|age| age > KEEP_UNREADABLE)) {
            let _ = fs::remove_file(&set_aside);
        }
        let durable = read_index(directory.join(INDEX))?.unwrap_or_default();
        let (quick, newest) = QuickIndex::open(&directory);
        let index = match newest {
            Some(quick) if durable.generation == 0 => quick.joined_with(durable),
            Some(quick) if quick.generation > durable.generation => quick,
            _ => durable,
        };
        let size = file.metadata().map_err(|error| error.to_string())?.len();
        // After a power cut the end of the file may be missing. A journal keeps its earlier, complete records then.
        let generation = index.generation;
        let entries = index
            .entries
            .into_iter()
            .filter_map(|(key, segments)| {
                let complete: Vec<_> = segments
                    .into_iter()
                    .take_while(|part| {
                        part.offset
                            .checked_add(part.length as u64)
                            .is_some_and(|end| end <= size)
                    })
                    .collect();
                (!complete.is_empty()).then_some((key, complete))
            })
            .collect();
        let index = ScratchIndex {
            entries,
            generation,
        };
        let scratch = Self {
            directory,
            file,
            index,
            changes: 1,
        };
        Ok((scratch, quick))
    }

    fn write(&mut self, key: &str, bytes: &[u8], append: bool) -> Result<(), String> {
        if !valid_key(key) {
            return Err("invalid scratch key".into());
        }
        // The same bytes again, from a new session: the safely stored ones stay where the previous copy expects them.
        // A damaged file under this name is written anew.
        let unchanged = |parts: &Vec<Segment>| {
            parts.iter().map(|part| part.length).sum::<usize>() == bytes.len()
        };
        if !append
            && self.index.entries.get(key).is_some_and(unchanged)
            && self.read_response(key).is_ok_and(|old| old[1..] == *bytes)
        {
            return Ok(());
        }
        let offset = self
            .file
            .metadata()
            .map_err(|error| error.to_string())?
            .len();
        // Plain writes, not a mapping: on a full disk a mapped page cannot be filled and the system ends the program,
        // while a write returns the error. Durability is established by scratch_flush before a copy counts as stored.
        let written = self
            .file
            .seek(SeekFrom::Start(offset))
            .and_then(|_| self.file.write_all(bytes));
        if let Err(error) = written {
            let _ = self.file.set_len(offset);
            return Err(error.to_string());
        }
        self.changes += 1;
        let segment = Segment {
            offset,
            length: bytes.len(),
        };
        if append {
            self.index
                .entries
                .entry(key.to_string())
                .or_default()
                .push(segment);
        } else {
            self.index.entries.insert(key.to_string(), vec![segment]);
        }
        Ok(())
    }

    #[cfg(test)]
    fn read(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        if !valid_key(key) {
            return Err("invalid scratch key".into());
        }
        let Some(segments) = self.index.entries.get(key) else {
            return Ok(None);
        };
        let length = segments
            .iter()
            .try_fold(0usize, |sum, part| sum.checked_add(part.length))
            .ok_or_else(|| "scratch entry is too large".to_string())?;
        let mut result = Vec::with_capacity(length);
        for part in segments {
            if part.length == 0 {
                continue;
            }
            // SAFETY: open() removes index segments beyond EOF and scratch.bin is append-only.
            let map: Mmap = unsafe {
                MmapOptions::new()
                    .offset(part.offset)
                    .len(part.length)
                    .map(&self.file)
            }
            .map_err(|error| error.to_string())?;
            result.extend_from_slice(&map);
        }
        Ok(Some(result))
    }

    fn read_response(&self, key: &str) -> Result<Vec<u8>, String> {
        if !valid_key(key) {
            return Err("invalid scratch key".into());
        }
        let Some(segments) = self.index.entries.get(key) else {
            return Ok(vec![0]);
        };
        let length = segments
            .iter()
            .try_fold(1usize, |sum, part| sum.checked_add(part.length))
            .ok_or_else(|| "scratch entry is too large".to_string())?;
        let mut response = Vec::with_capacity(length);
        response.push(1);
        for part in segments {
            if part.length == 0 {
                continue;
            }
            // Copy each temporary mmap directly into the response allocation. The old path first
            // built a second complete Vec, doubling every WebKit-to-native scratch read.
            let map: Mmap = unsafe {
                MmapOptions::new()
                    .offset(part.offset)
                    .len(part.length)
                    .map(&self.file)
            }
            .map_err(|error| error.to_string())?;
            response.extend_from_slice(&map);
        }
        Ok(response)
    }

    fn remove(&mut self, key: &str) -> Result<(), String> {
        if !valid_key(key) {
            return Err("invalid scratch key".into());
        }
        self.index.entries.remove(key);
        self.changes += 1;
        Ok(())
    }

    fn list(&self, prefix: &str) -> Vec<String> {
        let mut keys: Vec<_> = self
            .index
            .entries
            .keys()
            .filter(|key| key.starts_with(prefix))
            .cloned()
            .collect();
        keys.sort();
        keys
    }

    fn snapshot(&mut self) -> Result<Snapshot, String> {
        self.index.generation += 1;
        Ok(Snapshot {
            directory: self.directory.clone(),
            file: self.file.try_clone().map_err(|error| error.to_string())?,
            index: serde_json::to_vec(&self.index).map_err(|error| error.to_string())?,
            generation: self.index.generation,
            changes: self.changes,
            empty: self.index.entries.is_empty(),
        })
    }
}

impl ScratchManager {
    pub fn open(directory: PathBuf) -> Result<Self, String> {
        let (scratch, quick) = ScratchFile::open(directory)?;
        Ok(Self {
            scratch: Mutex::new(scratch),
            published: Mutex::new(quick),
            flushing: Mutex::new(0),
        })
    }

    fn scratch(&self) -> Result<MutexGuard<'_, ScratchFile>, String> {
        self.scratch
            .lock()
            .map_err(|_| "scratch lock is poisoned".to_string())
    }

    fn published(&self) -> Result<MutexGuard<'_, QuickIndex>, String> {
        self.published
            .lock()
            .map_err(|_| "scratch publish lock is poisoned".to_string())
    }

    /// Stores the quick index: from here on everything written so far is found again when the program ends abruptly.
    fn publish(&self) -> Result<(Snapshot, Result<(), String>), String> {
        let mut published = self.published()?;
        let snapshot = self.scratch()?.snapshot()?;
        let stored = published.store(&snapshot);
        Ok((snapshot, stored))
    }

    /// The previous durable index and everything it names stay untouched until the new one is on the disk.
    fn flush(&self) -> Result<(), String> {
        let wanted = self.scratch()?.changes;
        let mut covered = self
            .flushing
            .lock()
            .map_err(|_| "scratch flush lock is poisoned".to_string())?;
        if *covered >= wanted {
            return Ok(());
        }
        // A quick index that cannot be written must not stop the durable one, which is worth more.
        let (snapshot, quick) = self.publish()?;
        // No lock is held while the disk is asked to finish: writes, reads and newer quick indexes go on meanwhile.
        snapshot.store_durable().map_err(|error| match quick {
            Ok(()) => error,
            Err(first) => format!("{error}; {first}"),
        })?;
        *covered = snapshot.changes;
        let published = self.published()?;
        if published.generation > snapshot.generation {
            return Ok(()); // A newer quick index is in use; the flush that follows it tidies up.
        }
        // The newest index on the disk has no entries now, so nothing refers to the data any more.
        let scratch = self.scratch()?;
        if snapshot.empty
            && scratch.index.entries.is_empty()
            && !scratch.directory.join(UNREADABLE_INDEX).exists()
        {
            scratch.file.set_len(0).map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

// None of these commands runs on the main thread: a write into a full queue can wait for seconds, everything else waits
// for its lock, and the window would stand still with it. The order within one key is kept by the caller, which waits for
// each answer before it sends the next command: journals are written and removed by one queue (RecoveryStore), and every
// tile is written once, under the hash of its content.
#[tauri::command(async)]
pub fn scratch_write(state: State<'_, ScratchManager>, request: Request<'_>) -> Result<(), String> {
    let body = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        _ => return Err("scratch_write needs a binary IPC body".into()),
    };
    if body.len() < 3 {
        return Err("truncated scratch request".into());
    }
    let append = body[0] != 0;
    let key_length = u16::from_le_bytes([body[1], body[2]]) as usize;
    if body.len() < 3 + key_length {
        return Err("truncated scratch key".into());
    }
    let key = std::str::from_utf8(&body[3..3 + key_length])
        .map_err(|_| "scratch key is not UTF-8".to_string())?;
    state.scratch()?.write(key, &body[3 + key_length..], append)
}

#[tauri::command(async)]
pub fn scratch_read(state: State<'_, ScratchManager>, key: String) -> Result<Response, String> {
    let response = state.scratch()?.read_response(&key)?;
    Ok(Response::new(response))
}

/// Takes effect on the disk with the next flush: the sweep at startup removes thousands of tiles in a row.
#[tauri::command(async)]
pub fn scratch_remove(state: State<'_, ScratchManager>, key: String) -> Result<(), String> {
    state.scratch()?.remove(&key)
}

#[tauri::command(async)]
pub fn scratch_list(
    state: State<'_, ScratchManager>,
    prefix: String,
) -> Result<Vec<String>, String> {
    Ok(state.scratch()?.list(&prefix))
}

/// Does not wait for the disk. The caller asks for `scratch_flush` as well, but need not wait for it.
#[tauri::command(async)]
pub fn scratch_publish(state: State<'_, ScratchManager>) -> Result<(), String> {
    state.publish()?.1
}

/// On a thread of its own: half a minute on a busy disk must not occupy one of the few threads that answer commands.
#[tauri::command]
pub async fn scratch_flush(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<ScratchManager>().flush())
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_directory() -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "fernwork-scratch-test-{}-{suffix}",
            std::process::id()
        ))
    }

    #[test]
    fn mmap_scratch_append_flush_and_reopen() {
        let directory = test_directory();
        {
            let mut scratch = open(&directory);
            scratch.write("journal/project", b"first", false).unwrap();
            scratch.write("journal/project", b"-second", true).unwrap();
            scratch.write("tiles/a", &[1, 2, 3, 4], false).unwrap();
            flush(&mut scratch);
            assert_eq!(
                scratch.read("journal/project").unwrap().unwrap(),
                b"first-second"
            );
        }
        let mut reopened = open(&directory);
        assert_eq!(reopened.read("tiles/a").unwrap().unwrap(), vec![1, 2, 3, 4]);
        assert_eq!(reopened.list("journal/"), vec!["journal/project"]);
        reopened.remove("tiles/a").unwrap();
        flush(&mut reopened);
        drop(reopened);
        assert!(open(&directory).read("tiles/a").unwrap().is_none());
        fs::remove_dir_all(directory).unwrap();
    }

    fn open(directory: &Path) -> ScratchFile {
        ScratchFile::open(directory.to_path_buf()).unwrap().0
    }

    fn publish(scratch: &mut ScratchFile) -> Snapshot {
        let snapshot = scratch.snapshot().unwrap();
        QuickIndex::open(&scratch.directory)
            .0
            .store(&snapshot)
            .unwrap();
        snapshot
    }

    fn flush(scratch: &mut ScratchFile) {
        publish(scratch).store_durable().unwrap();
    }

    /// A first copy that is safely stored, then a second one: its tile, its journal record.
    fn second_copy(directory: &Path) -> ScratchFile {
        let mut scratch = open(directory);
        scratch.write("tiles/one", &[1; 40], false).unwrap();
        scratch.write("recovery/tab", b"first", false).unwrap();
        flush(&mut scratch);
        scratch.write("tiles/two", &[2; 40], false).unwrap();
        scratch.write("recovery/tab", b"+second", true).unwrap();
        scratch
    }

    fn state(directory: &Path) -> (Option<Vec<u8>>, bool, bool) {
        let scratch = open(directory);
        (
            scratch.read("recovery/tab").unwrap(),
            scratch.read("tiles/one").unwrap() == Some(vec![1; 40]),
            scratch.read("tiles/two").unwrap() == Some(vec![2; 40]),
        )
    }

    #[test]
    fn an_abrupt_end_leaves_the_new_copy_or_the_previous_one() {
        // Before any index: the previous copy, complete.
        let directory = test_directory();
        drop(second_copy(&directory));
        assert_eq!(state(&directory), (Some(b"first".to_vec()), true, false));
        fs::remove_dir_all(&directory).unwrap();

        // After the quick index, before the disk confirmed anything: the new copy.
        let directory = test_directory();
        publish(&mut second_copy(&directory));
        assert_eq!(
            state(&directory),
            (Some(b"first+second".to_vec()), true, true)
        );
        fs::remove_dir_all(&directory).unwrap();

        // While the quick index of a third copy is being written: the half one is never read, the second copy counts.
        for written in [0, 1, 9, QUICK_HEADER, QUICK_HEADER + 1, usize::MAX] {
            let directory = test_directory();
            let mut scratch = second_copy(&directory);
            publish(&mut scratch);
            scratch.write("recovery/tab", b"+third", true).unwrap();
            let target = directory.join(QUICK_INDEXES[QuickIndex::open(&directory).0.next]);
            let before = fs::read(&target).unwrap();
            publish(&mut scratch);
            let mut half = fs::read(&target).unwrap();
            let whole = written >= half.len();
            let written = written.min(half.len());
            for (at, byte) in half.iter_mut().enumerate().skip(written) {
                *byte = before.get(at).copied().unwrap_or(0);
            }
            fs::write(&target, half).unwrap();
            let expected: &[u8] = if whole {
                b"first+second+third"
            } else {
                b"first+second"
            };
            assert_eq!(state(&directory), (Some(expected.to_vec()), true, true));
            fs::remove_dir_all(&directory).unwrap();
        }

        // After the durable index.
        let directory = test_directory();
        flush(&mut second_copy(&directory));
        assert_eq!(
            state(&directory),
            (Some(b"first+second".to_vec()), true, true)
        );
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn a_power_cut_after_the_quick_index_keeps_the_previous_copy() {
        for lost in [5, 7 + 20, 7 + 40] {
            let directory = test_directory();
            let mut scratch = second_copy(&directory);
            publish(&mut scratch);
            let length = scratch.file.metadata().unwrap().len();
            scratch.file.set_len(length - lost).unwrap();
            drop(scratch);
            let (journal, one, two) = state(&directory);
            assert_eq!((journal, one), (Some(b"first".to_vec()), true));
            assert_eq!(two, lost <= 7);
            fs::remove_dir_all(&directory).unwrap();
        }
        // The quick indexes themselves did not survive.
        let directory = test_directory();
        publish(&mut second_copy(&directory));
        for name in QUICK_INDEXES {
            fs::write(directory.join(name), b"").unwrap();
        }
        assert_eq!(state(&directory), (Some(b"first".to_vec()), true, false));
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn reads_the_index_of_earlier_versions() {
        let directory = test_directory();
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("scratch.bin"), b"old").unwrap();
        fs::write(
            directory.join(INDEX),
            br#"{"entries":{"recovery/tab":[{"offset":0,"length":3}]}}"#,
        )
        .unwrap();
        assert_eq!(state(&directory).0, Some(b"old".to_vec()));
        fs::remove_dir_all(&directory).unwrap();
    }

    /// What 0.1.3 does: it adds to the end of the same data file and writes the durable index only, without a generation.
    fn earlier_version_adds(directory: &Path, key: &str, bytes: &[u8]) {
        let data = directory.join("scratch.bin");
        let offset = fs::metadata(&data).unwrap().len();
        let mut file = OpenOptions::new().append(true).open(&data).unwrap();
        file.write_all(bytes).unwrap();
        let mut index: serde_json::Value =
            serde_json::from_slice(&fs::read(directory.join(INDEX)).unwrap()).unwrap();
        index.as_object_mut().unwrap().remove("generation");
        index["entries"][key] = serde_json::json!([{ "offset": offset, "length": bytes.len() }]);
        fs::write(directory.join(INDEX), serde_json::to_vec(&index).unwrap()).unwrap();
    }

    #[test]
    fn copies_survive_going_back_to_an_earlier_version_and_forth_again_and_again() {
        let directory = test_directory();
        flush(&mut second_copy(&directory));
        let mut expected = vec![("recovery/tab".to_string(), b"first+second".to_vec())];
        for round in 0..4 {
            // The user goes back to 0.1.3 and works on. It knows a tile already, and stores the same one once more.
            let old = (format!("recovery/old-{round}.fwj"), vec![100 + round; 30]);
            earlier_version_adds(&directory, &old.0, &old.1);
            earlier_version_adds(&directory, "tiles/one", &[1; 40]);
            expected.push(old);
            // Then 0.1.4 again: everything is there, and new work does not damage it.
            let mut scratch = open(&directory);
            let new = (format!("recovery/new-{round}.fwj"), vec![200 + round; 50]);
            scratch.write(&new.0, &new.1, false).unwrap();
            scratch.write("tiles/three", &[3; 40], false).unwrap();
            expected.push(new);
            if round % 2 == 0 {
                flush(&mut scratch);
            } else {
                publish(&mut scratch); // ended abruptly, before the disk confirmed it
                drop(scratch);
                flush(&mut open(&directory));
            }
            let scratch = open(&directory);
            for (key, bytes) in &expected {
                assert_eq!(scratch.read(key).unwrap().as_ref(), Some(bytes), "{key}");
            }
            assert_eq!(scratch.read("tiles/one").unwrap(), Some(vec![1; 40]));
            assert_eq!(scratch.list("recovery/").len(), expected.len());
        }
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn a_discarded_copy_does_not_come_back_with_every_start() {
        let directory = test_directory();
        flush(&mut second_copy(&directory));
        earlier_version_adds(&directory, "recovery/old.fwj", b"old");
        let mut scratch = open(&directory);
        scratch.remove("recovery/old.fwj").unwrap();
        scratch.remove("recovery/tab").unwrap();
        flush(&mut scratch);
        drop(scratch);
        assert!(open(&directory).list("recovery/").is_empty());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn two_indexes_with_the_same_journal_lose_neither() {
        const KEY: &str = "recovery/a.fwj";
        let index = |offsets: &[u64]| {
            let segment = |&offset: &u64| Segment { offset, length: 5 };
            ScratchIndex {
                entries: HashMap::from([(KEY.to_string(), offsets.iter().map(segment).collect())]),
                generation: 0,
            }
        };
        let joined = |quick: &[u64], durable: &[u64]| {
            let mut entries: Vec<_> = index(quick)
                .joined_with(index(durable))
                .entries
                .into_iter()
                .map(|(key, parts)| (key, parts.iter().map(|part| part.offset).collect()))
                .collect::<Vec<(String, Vec<u64>)>>();
            entries.sort();
            entries
        };
        // One continues the other, whichever it is.
        assert_eq!(joined(&[0, 9], &[0]), [(KEY.to_string(), vec![0, 9])]);
        assert_eq!(joined(&[0], &[0, 9]), [(KEY.to_string(), vec![0, 9])]);
        // Two different ones, also where they overlap: both are offered, and a journal checks its own bytes.
        assert_eq!(
            joined(&[0], &[3]),
            [
                ("recovery/a-earlier.fwj".to_string(), vec![3]),
                (KEY.to_string(), vec![0])
            ]
        );
    }

    #[test]
    fn an_index_that_cannot_be_read_is_set_aside_and_its_data_kept() {
        let directory = test_directory();
        flush(&mut second_copy(&directory));
        for name in QUICK_INDEXES {
            fs::write(directory.join(name), b"").unwrap();
        }
        let length = fs::metadata(directory.join("scratch.bin")).unwrap().len();
        fs::write(directory.join(INDEX), b"{\"entries\":{\"recov").unwrap();
        let manager = ScratchManager::open(directory.clone()).unwrap();
        manager.flush().unwrap();
        assert_eq!(
            fs::metadata(directory.join("scratch.bin")).unwrap().len(),
            length
        );
        assert_eq!(
            fs::read(directory.join(UNREADABLE_INDEX)).unwrap(),
            b"{\"entries\":{\"recov"
        );
        drop(manager);
        // After a month nobody will ask for it any more.
        let old = SystemTime::now() - 2 * KEEP_UNREADABLE;
        let set_aside = directory.join(UNREADABLE_INDEX);
        let file = OpenOptions::new().write(true).open(&set_aside).unwrap();
        file.set_modified(old).unwrap();
        drop(file);
        drop(ScratchManager::open(directory.clone()).unwrap());
        assert!(!set_aside.exists());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn a_failed_write_is_reported_and_leaves_nothing_behind() {
        let directory = test_directory();
        let mut scratch = second_copy(&directory);
        flush(&mut scratch);
        scratch.file = File::open(directory.join("scratch.bin")).unwrap();
        assert!(scratch.write("tiles/three", &[3; 40], false).is_err());
        assert!(scratch.read("tiles/three").unwrap().is_none());
        drop(scratch);
        assert_eq!(
            state(&directory),
            (Some(b"first+second".to_vec()), true, true)
        );
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn a_blocked_quick_index_does_not_stop_the_durable_one() {
        let directory = test_directory();
        for name in QUICK_INDEXES {
            fs::create_dir_all(directory.join(name)).unwrap();
        }
        let manager = ScratchManager::open(directory.clone()).unwrap();
        let write = |bytes: &[u8]| {
            manager
                .scratch()
                .unwrap()
                .write("recovery/tab", bytes, true)
        };
        write(b"first").unwrap();
        assert!(manager.publish().unwrap().1.is_err());
        manager.flush().unwrap();
        assert_eq!(state(&directory).0, Some(b"first".to_vec()));
        write(b"+second").unwrap();
        manager.flush().unwrap();
        assert_eq!(state(&directory).0, Some(b"first+second".to_vec()));
        drop(manager);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn a_copy_is_found_while_the_disk_still_confirms_the_one_before() {
        let directory = test_directory();
        let manager = ScratchManager::open(directory.clone()).unwrap();
        let write = |bytes: &[u8]| {
            let mut scratch = manager.scratch().unwrap();
            scratch.write("recovery/tab", bytes, true).unwrap();
        };
        write(b"first");
        // A flush that is still waiting for the disk while the second copy is stored.
        let (waiting, _) = manager.publish().unwrap();
        write(b"+second");
        manager.publish().unwrap().1.unwrap();
        assert_eq!(state(&directory).0, Some(b"first+second".to_vec()));
        waiting.store_durable().unwrap();
        assert_eq!(state(&directory).0, Some(b"first+second".to_vec()));
        // The next one makes the second copy durable, also without any quick index.
        manager.flush().unwrap();
        for name in QUICK_INDEXES {
            fs::write(directory.join(name), b"").unwrap();
        }
        assert_eq!(state(&directory).0, Some(b"first+second".to_vec()));
        drop(manager);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn one_flush_serves_every_window_that_waited_for_it() {
        let directory = test_directory();
        let manager = ScratchManager::open(directory.clone()).unwrap();
        manager
            .scratch()
            .unwrap()
            .write("recovery/a", b"a", false)
            .unwrap();
        manager.flush().unwrap();
        let generation = manager.scratch().unwrap().index.generation;
        manager.flush().unwrap();
        assert_eq!(manager.scratch().unwrap().index.generation, generation);
        manager
            .scratch()
            .unwrap()
            .write("recovery/b", b"b", false)
            .unwrap();
        manager.flush().unwrap();
        assert_eq!(manager.scratch().unwrap().index.generation, generation + 1);
        drop(manager);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn data_an_older_index_on_the_disk_still_names_is_never_cut_off() {
        let directory = test_directory();
        let manager = ScratchManager::open(directory.clone()).unwrap();
        manager
            .scratch()
            .unwrap()
            .write("recovery/tab", b"work", false)
            .unwrap();
        manager.flush().unwrap();
        manager.scratch().unwrap().remove("recovery/tab").unwrap();
        manager.publish().unwrap().1.unwrap();
        // The disk has confirmed nothing since, so the durable index must still find its copy after a power cut.
        for name in QUICK_INDEXES {
            fs::write(directory.join(name), b"").unwrap();
        }
        assert_eq!(state(&directory).0, Some(b"work".to_vec()));
        drop(manager);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn copies_and_confirmations_at_the_same_time_end_with_everything_stored() {
        let directory = test_directory();
        let manager = ScratchManager::open(directory.clone()).unwrap();
        std::thread::scope(|scope| {
            let manager = &manager;
            for window in 0..3u8 {
                scope.spawn(move || {
                    for step in 0..40u8 {
                        let journal = format!("recovery/{window}");
                        manager
                            .scratch()
                            .unwrap()
                            .write(&journal, &[step], true)
                            .unwrap();
                        manager.publish().unwrap().1.unwrap();
                    }
                });
            }
            scope.spawn(move || {
                for _ in 0..15 {
                    manager.flush().unwrap();
                }
            });
        });
        // Whatever the last confirmation covered, the newest state is found.
        for window in 0..3u8 {
            assert_eq!(
                open(&directory)
                    .read(&format!("recovery/{window}"))
                    .unwrap(),
                Some((0..40).collect())
            );
        }
        drop(manager);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn the_same_tile_again_keeps_its_safely_stored_bytes() {
        let directory = test_directory();
        let mut scratch = second_copy(&directory);
        flush(&mut scratch);
        let length = |scratch: &ScratchFile| scratch.file.metadata().unwrap().len();
        let before = length(&scratch);
        scratch.write("tiles/one", &[1; 40], false).unwrap();
        assert_eq!(length(&scratch), before);
        // Damaged on the disk: written anew.
        scratch.file.seek(SeekFrom::Start(3)).unwrap();
        scratch.file.write_all(&[9]).unwrap();
        scratch.write("tiles/one", &[1; 40], false).unwrap();
        assert_eq!(length(&scratch), before + 40);
        assert_eq!(scratch.read("tiles/one").unwrap(), Some(vec![1; 40]));
        drop(scratch);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn windows_write_remove_and_flush_at_the_same_time() {
        let directory = test_directory();
        let manager = ScratchManager::open(directory.clone()).unwrap();
        std::thread::scope(|scope| {
            for window in 0..4u8 {
                let manager = &manager;
                scope.spawn(move || {
                    for step in 0..25u8 {
                        let journal = format!("recovery/{window}");
                        let mut scratch = manager.scratch().unwrap();
                        scratch
                            .write(&format!("tiles/{window}-{step}"), &[step; 64], false)
                            .unwrap();
                        scratch.write(&journal, &[step], true).unwrap();
                        scratch
                            .write(&format!("other/{window}"), b"x", false)
                            .unwrap();
                        scratch.remove(&format!("other/{window}")).unwrap();
                        drop(scratch);
                        manager.flush().unwrap();
                    }
                });
            }
        });
        drop(manager);
        let reopened = open(&directory);
        for window in 0..4u8 {
            assert_eq!(
                reopened.read(&format!("recovery/{window}")).unwrap(),
                Some((0..25).collect())
            );
            for step in 0..25u8 {
                assert_eq!(
                    reopened.read(&format!("tiles/{window}-{step}")).unwrap(),
                    Some(vec![step; 64])
                );
            }
        }
        assert!(reopened.list("other/").is_empty());
        drop(reopened);

        // Without a copy left the file gives its space back, and works on.
        let manager = ScratchManager::open(directory.clone()).unwrap();
        let keys = manager.scratch().unwrap().list("");
        for key in keys {
            manager.scratch().unwrap().remove(&key).unwrap();
        }
        assert!(fs::metadata(directory.join("scratch.bin")).unwrap().len() > 0);
        manager.flush().unwrap();
        assert_eq!(
            fs::metadata(directory.join("scratch.bin")).unwrap().len(),
            0
        );
        manager
            .scratch()
            .unwrap()
            .write("tiles/new", b"new", false)
            .unwrap();
        manager.flush().unwrap();
        drop(manager);
        assert_eq!(
            open(&directory).read("tiles/new").unwrap(),
            Some(b"new".to_vec())
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_new_start_keeps_the_newest_quick_index_whole_until_its_own_is_written() {
        for copies in 1..=4 {
            let directory = test_directory();
            let mut scratch = open(&directory);
            for copy in 0..copies {
                scratch.write("recovery/tab", &[copy], true).unwrap();
                publish(&mut scratch);
            }
            drop(scratch);
            let (quick, newest) = QuickIndex::open(&directory);
            assert_eq!(newest.unwrap().generation, u64::from(copies));
            // What the next session writes first is the other file.
            fs::write(directory.join(QUICK_INDEXES[quick.next]), b"half").unwrap();
            assert_eq!(state(&directory).0, Some((0..copies).collect()));
            fs::remove_dir_all(&directory).unwrap();
        }
    }

    #[test]
    fn quick_indexes_that_grow_and_shrink_are_read_back() {
        let directory = test_directory();
        let mut scratch = open(&directory);
        let mut quick = QuickIndex::open(&directory).0;
        for keys in [1usize, 2_000, 3, 4_000, 1] {
            for key in scratch.list("") {
                scratch.remove(&key).unwrap();
            }
            for key in 0..keys {
                scratch.write(&format!("tiles/{key}"), b"x", false).unwrap();
            }
            quick.store(&scratch.snapshot().unwrap()).unwrap();
            assert_eq!(open(&directory).list("tiles/").len(), keys);
        }
        drop(scratch);
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn rejects_traversal_keys() {
        let directory = test_directory();
        let mut scratch = open(&directory);
        assert!(scratch.write("../outside", b"no", false).is_err());
        drop(scratch);
        fs::remove_dir_all(directory).unwrap();
    }
}
