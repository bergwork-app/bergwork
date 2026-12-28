//! Files cross between the page and the host in blocks of at most 1 MiB. `WebView2` keeps several copies of every message: a
//! PDF of 100 MB in one call took 2.6 GB, never got an answer and was not saved (measured 2026-12-28, Windows, 8 GB).
//!
//! To the host: [`begin_transfer`], [`send_block`] for each block, then the command that uses the whole contents
//! ([`Transfers::contents`]). To the page: a command that offers an open file ([`Transfers::offer`]), then
//! [`receive_block`] until it is empty. [`end_transfer`] ends both.
//!
//! What arrives is collected in a file without a name, so nothing can stay behind, not even after a crash. The destination is
//! not touched before everything is here.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Error, Read, Seek, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State, WebviewWindow};

pub const BLOCK: usize = 1024 * 1024;

struct Transfer {
    file: File,
    collected: u64,
}

/// The transfers under way, by (window, id).
type Open = HashMap<(String, u32), Arc<Mutex<Transfer>>>;

/// The transfers under way, by window: a window never reaches those of another one.
#[derive(Default)]
pub struct Transfers {
    next: AtomicU32,
    open: Mutex<Open>,
}

fn gone() -> Error {
    Error::other("This file transfer is no longer active.")
}

impl Transfers {
    fn all(&self) -> MutexGuard<'_, Open> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn get(&self, window: &str, id: u32) -> io::Result<Arc<Mutex<Transfer>>> {
        self.all().get(&(window.to_owned(), id)).cloned().ok_or_else(gone)
    }

    /// Work on one transfer. The others go on meanwhile, however slow the disk is.
    fn with<T>(&self, window: &str, id: u32, work: impl FnOnce(&mut Transfer) -> io::Result<T>) -> io::Result<T> {
        let transfer = self.get(window, id)?;
        let mut transfer = transfer.lock().map_err(|_| gone())?;
        work(&mut transfer)
    }

    /// A file the page may read, from where it stands.
    pub fn offer(&self, window: &str, file: File) -> u32 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.all().insert((window.to_owned(), id), Arc::new(Mutex::new(Transfer { file, collected: 0 })));
        id
    }

    fn collect(&self, window: &str, directory: &Path) -> io::Result<u32> {
        std::fs::create_dir_all(directory)?;
        Ok(self.offer(window, tempfile::tempfile_in(directory)?))
    }

    fn append(&self, window: &str, id: u32, offset: u64, block: &[u8]) -> io::Result<()> {
        let result = self.with(window, id, |transfer| {
            if block.len() > BLOCK || offset != transfer.collected {
                return Err(Error::other("A part of the file is missing."));
            }
            transfer.file.write_all(block)?;
            transfer.collected += block.len() as u64;
            Ok(())
        });
        if result.is_err() {
            self.end(window, id); // incomplete contents can never be used
        }
        result
    }

    fn next_block(&self, window: &str, id: u32) -> io::Result<Vec<u8>> {
        self.with(window, id, |transfer| {
            let mut block = Vec::with_capacity(BLOCK);
            (&mut transfer.file).take(BLOCK as u64).read_to_end(&mut block)?;
            Ok(block)
        })
    }

    /// The whole contents, from the start. They stay: a save that has to ask first uses them again.
    /// `sent` is the header `x-bergwork-transfer`: `"<transfer> <size>"`, the size as the page knows it.
    pub fn contents<T>(&self, window: &str, sent: &str, work: impl FnOnce(&File) -> T) -> io::Result<T> {
        let (id, size) = sent
            .split_once(' ')
            .and_then(|(id, size)| Some((id.parse().ok()?, size.parse::<u64>().ok()?)))
            .ok_or_else(|| Error::other("Missing file contents."))?;
        self.with(window, id, |transfer| {
            if transfer.collected != size {
                return Err(Error::other("The file did not arrive completely."));
            }
            transfer.file.rewind()?;
            Ok(work(&transfer.file))
        })
    }

    fn end(&self, window: &str, id: u32) {
        self.all().remove(&(window.to_owned(), id));
    }

    /// The page of this window is gone. A save that already writes keeps its contents until it is done.
    #[allow(dead_code)] // The hidden window of crates/agent-mcp lives as long as its program.
    pub fn forget(&self, window: &str) {
        self.all().retain(|(owner, _), _| owner != window);
    }

    fn busy(&self, window: &str, id: u32) -> bool {
        self.get(window, id).is_ok_and(|transfer| matches!(transfer.try_lock(), Err(TryLockError::WouldBlock)))
    }
}

pub fn header<'a>(request: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    request.headers().get(name).and_then(|value| value.to_str().ok()).ok_or_else(|| format!("Missing {name}."))
}

/// Begins to collect a file from the page.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)] // Tauri hands command arguments over by value.
pub fn begin_transfer(app: AppHandle, window: WebviewWindow, transfers: State<'_, Transfers>) -> Result<u32, String> {
    // Not the folder for temporary files: under Linux it often lies in memory.
    let directory = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    transfers.collect(window.label(), &directory).map_err(|error| error.to_string())
}

/// The next block as raw body; header `x-bergwork-transfer`: `"<transfer> <offset>"`.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn send_block(window: WebviewWindow, request: Request<'_>, transfers: State<'_, Transfers>) -> Result<(), String> {
    let (id, offset) = header(&request, "x-bergwork-transfer")?
        .split_once(' ')
        .and_then(|(id, offset)| Some((id.parse().ok()?, offset.parse().ok()?)))
        .ok_or("Invalid x-bergwork-transfer.")?;
    let numbers;
    let block: &[u8] = match request.body() {
        InvokeBody::Raw(block) => block,
        // Android has no IPC protocol of its own: Tauri sends the page's bytes as a JSON array of numbers
        // (tauri scripts/ipc-protocol.js, postMessage).
        InvokeBody::Json(serde_json::Value::Array(values)) => {
            numbers = bytes_of(values).ok_or("Expected the block as bytes.")?;
            &numbers
        }
        InvokeBody::Json(_) => return Err("Expected the block as raw bytes.".into()),
    };
    transfers.append(window.label(), id, offset, block).map_err(|error| error.to_string())
}

/// A block that came as JSON numbers (Android); `None` when one of them is not a byte.
fn bytes_of(values: &[serde_json::Value]) -> Option<Vec<u8>> {
    if values.len() > BLOCK {
        return None;
    }
    values.iter().map(|value| value.as_u64().and_then(|byte| u8::try_from(byte).ok())).collect()
}

/// Under Android the Kotlin side reads what the page sent from a file: `work` gets its path, and the contents stay
/// locked (`transfer_busy`) until it returns, however long a dialog of Android stays open.
#[cfg(target_os = "android")]
pub fn contents_as_file<T>(
    transfers: &Transfers,
    window: &str,
    sent: &str,
    directory: &Path,
    work: impl FnOnce(&Path) -> T,
) -> io::Result<T> {
    std::fs::create_dir_all(directory)?;
    let path = directory.join(format!("sent-{}-{}", std::process::id(), transfers.next.fetch_add(1, Ordering::Relaxed)));
    let result = transfers.contents(window, sent, |mut file| -> io::Result<T> {
        let mut copy = File::create(&path)?;
        io::copy(&mut file, &mut copy)?;
        copy.sync_all()?;
        drop(copy);
        Ok(work(&path))
    });
    let _ = std::fs::remove_file(&path);
    result?
}

/// The next block of an offered file; empty at its end.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn receive_block(window: WebviewWindow, transfers: State<'_, Transfers>, transfer: u32) -> Result<Response, String> {
    transfers.next_block(window.label(), transfer).map(Response::new).map_err(|error| error.to_string())
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn end_transfer(window: WebviewWindow, transfers: State<'_, Transfers>, transfer: u32) {
    transfers.end(window.label(), transfer);
}

/// Whether the host is still at work with these contents: a slow network drive, or an answer that got lost.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn transfer_busy(window: WebviewWindow, transfers: State<'_, Transfers>, transfer: u32) -> bool {
    transfers.busy(window.label(), transfer)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(mut file: &File) -> Vec<u8> {
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn a_block_as_json_numbers_is_read_as_bytes() {
        let values: Vec<serde_json::Value> = [0, 7, 255].iter().map(|n| serde_json::json!(n)).collect();
        assert_eq!(bytes_of(&values), Some(vec![0, 7, 255]));
        assert_eq!(bytes_of(&[serde_json::json!(256)]), None);
        assert_eq!(bytes_of(&[serde_json::json!("a")]), None);
    }

    #[test]
    fn blocks_become_the_whole_file_and_can_be_used_twice() {
        let directory = tempfile::tempdir().unwrap();
        let transfers = Transfers::default();
        let id = transfers.collect("main", directory.path()).unwrap();
        let whole: Vec<u8> = (0..BLOCK * 2 + 7).map(|at| u8::try_from(at % 251).unwrap()).collect();
        for (index, block) in whole.chunks(BLOCK).enumerate() {
            transfers.append("main", id, (index * BLOCK) as u64, block).unwrap();
        }
        for _ in 0..2 {
            assert!(transfers.contents("main", &format!("{id} {}", whole.len()), read).unwrap() == whole);
        }
        transfers.end("main", id);
        assert!(transfers.contents("main", &format!("{id} {}", whole.len()), read).is_err());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 0, "nothing stays behind");
    }

    #[test]
    fn a_wrong_size_a_gap_or_too_large_a_block_is_refused() {
        let directory = tempfile::tempdir().unwrap();
        let transfers = Transfers::default();
        let id = transfers.collect("main", directory.path()).unwrap();
        transfers.append("main", id, 0, b"abc").unwrap();
        for sent in ["2", "4", "x", ""] {
            assert!(transfers.contents("main", &format!("{id} {sent}"), |_| panic!("used")).is_err());
        }
        assert_eq!(transfers.contents("main", &format!("{id} 3"), read).unwrap(), b"abc");
        for (offset, block) in [(4, vec![0; 1]), (0, vec![0; 1]), (0, vec![0; BLOCK + 1])] {
            let id = transfers.collect("main", directory.path()).unwrap();
            if offset == 0 && block.len() == 1 {
                transfers.append("main", id, 0, b"a").unwrap();
            }
            assert!(transfers.append("main", id, offset, &block).is_err());
            assert!(transfers.append("main", id, 0, b"a").is_err(), "the transfer has ended");
        }
    }

    #[test]
    fn two_at_once_stay_apart_and_a_closed_window_takes_only_its_own() {
        let directory = tempfile::tempdir().unwrap();
        let transfers = Transfers::default();
        let ids = ["main", "main", "doc-1"].map(|window| (window, transfers.collect(window, directory.path()).unwrap()));
        std::thread::scope(|scope| {
            for (index, (window, id)) in ids.into_iter().enumerate() {
                let transfers = &transfers;
                scope.spawn(move || {
                    for at in 0..50 {
                        transfers.append(window, id, at * 1000, &[u8::try_from(index).unwrap(); 1000]).unwrap();
                    }
                });
            }
        });
        for (index, (window, id)) in ids.into_iter().enumerate() {
            let bytes = transfers.contents(window, &format!("{id} 50000"), read).unwrap();
            assert!(bytes.iter().all(|byte| usize::from(*byte) == index));
        }
        assert!(transfers.contents("doc-1", &format!("{} 50000", ids[0].1), read).is_err());
        transfers.forget("main");
        assert!(transfers.append("main", ids[0].1, 50000, b"a").is_err());
        assert!(transfers.contents("doc-1", &format!("{} 50000", ids[2].1), read).is_ok());
    }

    #[test]
    fn an_offered_file_arrives_in_blocks_even_when_it_is_replaced_meanwhile() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("a.pdf");
        let whole = vec![7; BLOCK + 5];
        std::fs::write(&path, &whole).unwrap();
        let transfers = Transfers::default();
        let id = transfers.offer("main", File::open(&path).unwrap());
        let mut arrived = transfers.next_block("main", id).unwrap();
        assert_eq!(arrived.len(), BLOCK);
        let other = directory.path().join("b.pdf");
        std::fs::write(&other, vec![8; BLOCK * 3]).unwrap();
        std::fs::rename(other, &path).unwrap();
        arrived.extend(transfers.next_block("main", id).unwrap());
        assert!(arrived == whole);
        assert!(transfers.next_block("main", id).unwrap().is_empty());
        assert!(transfers.append("main", id, 0, b"x").is_err(), "an opened document is never written this way");
    }

    #[test]
    fn work_under_way_is_busy_and_survives_the_end_of_its_window() {
        let directory = tempfile::tempdir().unwrap();
        let transfers = Transfers::default();
        let id = transfers.collect("main", directory.path()).unwrap();
        transfers.append("main", id, 0, b"abc").unwrap();
        assert!(!transfers.busy("main", id));
        let bytes = transfers.contents("main", &format!("{id} 3"), |file| {
            assert!(transfers.busy("main", id));
            transfers.forget("main");
            read(file)
        });
        assert_eq!(bytes.unwrap(), b"abc");
        assert!(!transfers.busy("main", id));
    }
}
