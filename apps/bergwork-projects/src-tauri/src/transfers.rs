//! Übertragungen sichtbar machen (Rückmeldung 20.11.: beim Herunterladen ist nirgends zu sehen, wie weit die Datei ist):
//! - [`presence`]: wie viel einer Datei schon auf diesem Gerät liegt. Bei OneDrive-Platzhaltern („nur online“) wächst
//!   der belegte Platz, während der OneDrive-Client sie herunterlädt (Windows `GetCompressedFileSizeW`); das ist der
//!   Fortschritt, den Windows liefert. Liest nur Metadaten, lädt also selbst nichts herunter.
//! - [`save_download`]: heruntergeladene Datei in den Download-Ordner legen (eindeutiger Name wie im Browser:
//!   „Plan (2).pdf“), damit die Übertragungsliste danach „Öffnen“ und „Im Ordner zeigen“ anbieten kann.
//! - [`in_downloads`]: Öffnen/Zeigen nur für Dateien im Download-Ordner.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    /// Größe der Datei
    pub size: u64,
    /// davon auf diesem Gerät (Platzhalter: wächst beim Herunterladen)
    pub on_disk: u64,
    /// Inhalt fehlt noch (OneDrive „nur online“)
    pub remote: bool,
}

pub fn presence(path: &Path) -> std::io::Result<Presence> {
    let meta = std::fs::symlink_metadata(path)?;
    let size = meta.len();
    let remote = crate::fsops::attributes(&meta) & crate::fsops::attr::REMOTE != 0;
    let on_disk = if remote { allocated(path, &meta).min(size) } else { size };
    Ok(Presence { size, on_disk, remote })
}

#[cfg(windows)]
fn allocated(path: &Path, _meta: &std::fs::Metadata) -> u64 {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetCompressedFileSizeW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut high = 0u32;
    // SAFETY: Pfad nullterminiert, Ausgabe in eine lokale Variable; nur Metadaten
    let low = unsafe { GetCompressedFileSizeW(PCWSTR(wide.as_ptr()), Some(std::ptr::from_mut(&mut high))) };
    if low == u32::MAX {
        return 0;
    }
    (u64::from(high) << 32) | u64::from(low)
}

#[cfg(unix)]
fn allocated(_path: &Path, meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    meta.blocks() * 512
}

#[cfg(not(any(windows, unix)))]
fn allocated(_path: &Path, _meta: &std::fs::Metadata) -> u64 {
    0
}

/// Dateiname ohne Pfadteile und ohne Zeichen, die Windows nicht erlaubt
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base.chars().map(|c| if c.is_control() || r#"<>:"|?*"#.contains(c) { '_' } else { c }).collect();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']).to_owned();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." { "Download".to_owned() } else { cleaned }
}

/// Freier Name im Ordner: „Plan.pdf“, sonst „Plan (2).pdf“, „Plan (3).pdf“ …
pub fn unique_in(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..10_000).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap_or(first)
}

/// In den Download-Ordner schreiben (erst unter Temp-Namen, dann umbenennen: nie eine halbe Datei unter dem Namen)
#[cfg(any(test, not(target_os = "android")))]
pub fn save_download(dir: &Path, name: &str, write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let target = unique_in(dir, &safe_name(name));
    let part = target.with_extension(format!("{}bergwork-part", target.extension().map(|e| format!("{}.", e.to_string_lossy())).unwrap_or_default()));
    if let Err(e) = std::fs::File::create(&part).and_then(|mut file| write(&mut file)).and_then(|()| std::fs::rename(&part, &target)) {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    Ok(target)
}

/// Liegt der Pfad im Download-Ordner? (Öffnen/Zeigen aus der Übertragungsliste nur dort)
#[cfg(any(test, not(target_os = "android")))]
pub fn in_downloads(dir: &Path, path: &Path) -> bool {
    crate::fsops::inside(path, dir) && path != dir
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bergwork-transfers-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn names_are_safe() {
        assert_eq!(safe_name("Plan.pdf"), "Plan.pdf");
        assert_eq!(safe_name(r"..\..\Windows\evil.exe"), "evil.exe");
        assert_eq!(safe_name("a/b:c?.txt"), "b_c_.txt");
        assert_eq!(safe_name(".."), "Download");
        assert_eq!(safe_name("Bericht. "), "Bericht");
    }

    #[test]
    fn saves_with_browser_like_numbering() {
        let dir = temp("save");
        let a = save_download(&dir, "Plan.pdf", |f| f.write_all(b"1")).unwrap();
        let b = save_download(&dir, "Plan.pdf", |f| f.write_all(b"22")).unwrap();
        let c = save_download(&dir, "ohne", |f| f.write_all(b"3")).unwrap();
        let d = save_download(&dir, "ohne", |f| f.write_all(b"4")).unwrap();
        assert_eq!(a.file_name().unwrap(), "Plan.pdf");
        assert_eq!(b.file_name().unwrap(), "Plan (2).pdf");
        assert_eq!(std::fs::read(&b).unwrap(), b"22");
        assert_eq!(d.file_name().unwrap(), "ohne (2)");
        assert!(c.exists());
        // keine Teil-Dateien übrig
        assert!(std::fs::read_dir(&dir).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().contains("bergwork-part")));
        assert!(in_downloads(&dir, &a));
        assert!(!in_downloads(&dir, &dir));
        assert!(!in_downloads(&dir, Path::new("/etc/passwd")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_files_are_fully_present() {
        let dir = temp("presence");
        let f = dir.join("x.bin");
        std::fs::write(&f, vec![7u8; 5000]).unwrap();
        let p = presence(&f).unwrap();
        assert_eq!(p, Presence { size: 5000, on_disk: 5000, remote: false });
        let _ = std::fs::remove_dir_all(&dir);
    }
}
