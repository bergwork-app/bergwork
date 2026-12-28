//! „Dieser PC“: Laufwerke dieses Rechners wie im Explorer (lokal, Wechseldatenträger/USB, Netzlaufwerke, CD/DVD).
//!
//! Die Seite zeigt sie unter „Meine Dateien“ und meldet geöffnete Laufwerke als Rollen **ohne Index** an
//! (`files_set_roots` mit `browse`, siehe [`crate::fsops::Roots`]): gelesen wird nur, was man öffnet – kein Volltext,
//! keine Texterkennung, kein Dateiwächter, außer der Nutzer nimmt das Laufwerk ausdrücklich in die Suche auf.
//!
//! Wiedererkannt wird ein Datenträger an seiner Kennung (Windows: Volume-Seriennummer, Linux: UUID des Dateisystems,
//! macOS: Name unter /Volumes), nicht am Laufwerksbuchstaben: Ein angehefteter Stick bleibt derselbe Eintrag, auch wenn
//! er beim nächsten Mal als F: statt E: kommt.
//!
//! Einstecken und Abziehen: [`start`] prüft alle zwei Sekunden einen billigen Fingerabdruck (Windows: Laufwerksmaske,
//! Seriennummern der Wechseldatenträger und Ziele von `subst`, Linux: mountinfo) und schickt bei Änderung `drives-changed` mit der neuen
//! Liste. Netzlaufwerke werden dabei nie angefasst (ein getrenntes Netzlaufwerk blockiert Abfragen sekundenlang).

use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Eingebaute Platte
    Fixed,
    /// USB-Stick, Speicherkarte, externe Platte
    Removable,
    /// Netzlaufwerk (verbundener Buchstabe bzw. eingehängte Freigabe)
    Network,
    /// CD/DVD
    Optical,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    /// Wurzel zum Öffnen (`E:\`, `/media/flo/STICK`)
    pub path: String,
    /// Bezeichnung des Datenträgers (leer = keine; die Seite zeigt dann „USB-Laufwerk“, „Lokaler Datenträger“ …)
    pub label: String,
    /// Windows: Laufwerksbuchstabe ohne Doppelpunkt
    #[serde(skip_serializing_if = "Option::is_none")]
    pub letter: Option<String>,
    pub kind: Kind,
    /// Systemlaufwerk (C: bzw. /)
    pub system: bool,
    /// Kennung des Datenträgers (Seriennummer/UUID); stabil über Buchstaben und Einhängepunkt hinweg
    pub volume: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fs: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free: Option<u64>,
    /// Windows `subst` (#406): der Buchstabe zeigt nur auf diesen Ordner (`C:\Projekte`). Ein solches Laufwerk hat die
    /// Seriennummer seines Ziel-Laufwerks – `volume` ist dann `subst:<ZIEL>`, sonst verwechselte die App beide
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subst: Option<String>,
}

/// Ziel eines `subst`-Laufwerks aus der Antwort von `QueryDosDevice` (#406): `\??\C:\Projekte` → `C:\Projekte`,
/// `\??\UNC\server\freigabe` → `\\server\freigabe`; ein echter Datenträger (`\Device\HarddiskVolume3`) → None
#[cfg_attr(not(windows), allow(dead_code))]
pub fn subst_ziel_aus(dos: &str) -> Option<String> {
    let rest = dos.strip_prefix(r"\??\")?;
    if rest.is_empty() {
        return None;
    }
    Some(match rest.strip_prefix(r"UNC\") {
        Some(unc) => format!(r"\\{unc}"),
        None => rest.to_string(),
    })
}

/// Kennung eines `subst`-Laufwerks: aus dem Ziel, groß geschrieben, ohne abschließenden Trenner (Windows-Pfade
/// unterscheiden keine Groß-/Kleinschreibung) – bleibt gleich, wenn derselbe Ordner unter anderem Buchstaben eingehängt wird
#[cfg_attr(not(windows), allow(dead_code))]
pub fn subst_volume(ziel: &str) -> String {
    format!("subst:{}", ziel.trim_end_matches(['\\', '/']).to_uppercase())
}

/// Höchstens so lange auf ein einzelnes Laufwerk warten (Netzlaufwerk ohne Verbindung)
#[cfg_attr(not(any(windows, target_os = "linux", target_os = "macos")), allow(dead_code))]
const SLOW: Duration = Duration::from_millis(1500);

/// Freier Platz und Größe, ohne zu hängen: eigener Faden, nach [`SLOW`] ohne Angabe weiter
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn space_bounded(path: std::path::PathBuf) -> Option<(u64, u64)> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(space(&path));
    });
    rx.recv_timeout(SLOW).ok().flatten()
}

// ---------------------------------------------------------------- Linux

/// Eine Zeile aus /proc/self/mountinfo
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
struct Mount {
    point: String,
    fs: String,
    source: String,
}

/// `\040` usw. in mountinfo
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn unescape(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() && bytes[i + 1..i + 4].iter().all(u8::is_ascii_digit) {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 4], 8) {
                out.push(v);
                i += 4;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn parse_mountinfo(text: &str) -> Vec<Mount> {
    text.lines()
        .filter_map(|line| {
            let (left, right) = line.split_once(" - ")?;
            let point = unescape(left.split(' ').nth(4)?);
            let mut r = right.split(' ');
            let fs = r.next()?.to_string();
            let source = unescape(r.next().unwrap_or(""));
            Some(Mount { point, fs, source })
        })
        .collect()
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
const NETWORK_FS: &[&str] = &["cifs", "smb3", "smbfs", "nfs", "nfs4", "fuse.sshfs", "afpfs", "9p", "davfs", "fuse.davfs2", "fuse.rclone"];
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
const DISK_FS: &[&str] = &["ext2", "ext3", "ext4", "btrfs", "xfs", "vfat", "exfat", "ntfs", "ntfs3", "fuseblk", "f2fs", "hfsplus", "apfs", "iso9660", "udf", "zfs", "bcachefs"];

/// Was der Dateimanager als Laufwerk zeigt: „/“, Wechseldatenträger unter /media, /run/media, /mnt und
/// Netzfreigaben. Unterbände desselben Geräts (btrfs-Subvolumes für /home, /var …) nur einmal.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn visible_mounts(mounts: Vec<Mount>) -> Vec<Mount> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for m in mounts {
        let network = NETWORK_FS.contains(&m.fs.as_str());
        let disk = DISK_FS.contains(&m.fs.as_str());
        let user_place = m.point.starts_with("/media/") || m.point.starts_with("/run/media/") || m.point.starts_with("/mnt/");
        if !(m.point == "/" || (user_place && (disk || network)) || (network && !m.point.starts_with("/proc") && !m.point.starts_with("/sys"))) {
            continue;
        }
        if !network && !seen.insert(m.source.clone()) {
            continue;
        }
        out.push(m);
    }
    out
}

#[cfg(target_os = "linux")]
fn by_link(dir: &str, device: &str) -> Option<String> {
    let real = std::fs::canonicalize(device).ok()?;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        if std::fs::canonicalize(entry.path()).ok().as_ref() == Some(&real) {
            return Some(unescape(&entry.file_name().to_string_lossy().replace("\\x20", " ")));
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn removable(device: &str) -> bool {
    let Ok(real) = std::fs::canonicalize(device) else { return false };
    let name = real.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    // Partition → Gerät (sdb1 → sdb, mmcblk0p1 → mmcblk0)
    let block = std::fs::canonicalize(format!("/sys/class/block/{name}")).ok();
    let disk = block.as_ref().and_then(|b| if b.join("partition").exists() { b.parent().map(std::path::Path::to_path_buf) } else { Some(b.clone()) });
    disk.and_then(|d| std::fs::read_to_string(d.join("removable")).ok()).is_some_and(|v| v.trim() == "1")
}

#[cfg(target_os = "linux")]
fn fingerprint() -> String {
    std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default()
}

#[cfg(target_os = "linux")]
pub fn list() -> Vec<Drive> {
    let mounts = visible_mounts(parse_mountinfo(&fingerprint()));
    mounts
        .into_iter()
        .map(|m| {
            let network = NETWORK_FS.contains(&m.fs.as_str());
            let optical = m.fs == "iso9660" || m.fs == "udf";
            let user_place = m.point.starts_with("/media/") || m.point.starts_with("/run/media/");
            let kind = if network {
                Kind::Network
            } else if optical {
                Kind::Optical
            } else if user_place || removable(&m.source) {
                Kind::Removable
            } else {
                Kind::Fixed
            };
            let uuid = if network { None } else { by_link("/dev/disk/by-uuid", &m.source) };
            let label = if network { m.source.clone() } else { by_link("/dev/disk/by-label", &m.source).unwrap_or_else(|| if m.point == "/" { String::new() } else { m.point.rsplit('/').next().unwrap_or("").to_string() }) };
            let volume = uuid.unwrap_or_else(|| if network { format!("net:{}", m.source) } else { format!("dev:{}", m.source) });
            let space = if network { space_bounded(std::path::PathBuf::from(&m.point)) } else { space(std::path::Path::new(&m.point)) };
            Drive { system: m.point == "/", path: m.point, label, letter: None, kind, volume, fs: Some(m.fs), total: space.map(|s| s.0), free: space.map(|s| s.1), subst: None }
        })
        .collect()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[allow(clippy::unnecessary_cast)]
fn space(path: &std::path::Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: `st` ist ein passend großer, beschreibbarer Puffer
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c` ist ein gültiger, nullterminierter Pfad
    if unsafe { libc::statvfs(c.as_ptr(), &raw mut st) } != 0 {
        return None;
    }
    let frag = st.f_frsize as u64;
    Some((st.f_blocks as u64 * frag, st.f_bavail as u64 * frag))
}

// ---------------------------------------------------------------- macOS

#[cfg(target_os = "macos")]
fn fingerprint() -> String {
    std::fs::read_dir("/Volumes").map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect::<Vec<_>>().join("\n")).unwrap_or_default()
}

#[cfg(target_os = "macos")]
pub fn list() -> Vec<Drive> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir("/Volumes").into_iter().flatten().flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        // Startvolume ist ein Verweis auf „/“
        let system = std::fs::canonicalize(&path).ok().as_deref() == Some(std::path::Path::new("/"));
        let space = space_bounded(path.clone());
        out.push(Drive { path: if system { "/".into() } else { path.to_string_lossy().into_owned() }, label: name.clone(), letter: None, kind: if system { Kind::Fixed } else { Kind::Removable }, system, volume: format!("vol:{name}"), fs: None, total: space.map(|s| s.0), free: space.map(|s| s.1), subst: None });
    }
    out
}

// ---------------------------------------------------------------- Netzlaufwerk → UNC-Pfad

/// UNC-Pfad eines Ordners auf einem Netzlaufwerk (`Z:\CAD` → `\\nas\cad\CAD`), damit ein Ort fürs Team auf jedem
/// Gerät gilt (`.bergwork/ablagen.json`, src/domain/ablagen.ts). Windows löst verbundene Laufwerke beim Auflösen des
/// endgültigen Pfads selbst auf (`\\?\UNC\server\freigabe\…`); `subst`-Laufwerke und lokale Ordner bleiben lokal →
/// `None`. Nie blockieren: ein getrenntes Netzlaufwerk antwortet erst nach Sekunden, daher eigener Faden mit Frist.
pub fn unc_of(path: &str) -> Option<String> {
    let p = path.to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(std::fs::canonicalize(&p).ok());
    });
    let real = rx.recv_timeout(SLOW).ok().flatten()?;
    unc_from_canonical(&real.to_string_lossy())
}

/// `\\?\UNC\server\freigabe\pfad` bzw. `\\server\freigabe\pfad` → `\\server\freigabe\pfad`; sonst `None`
fn unc_from_canonical(real: &str) -> Option<String> {
    let rest = if let Some(r) = real.strip_prefix(r"\\?\UNC\") {
        r
    } else if real.starts_with(r"\\?\") {
        return None;
    } else {
        real.strip_prefix(r"\\")?
    };
    let rest = rest.trim_end_matches('\\');
    let mut parts = rest.split('\\');
    let (server, share) = (parts.next()?, parts.next()?);
    if server.is_empty() || share.is_empty() {
        return None;
    }
    Some(format!(r"\\{rest}"))
}

/// Ziel im Netz (`\\server\freigabe`), keine Geräte- bzw. Langpfad-Präfixe (`\\?\`, `\\.\`)
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn is_unc(path: &str) -> bool {
    path.starts_with("\\\\") && !path.starts_with("\\\\?\\") && !path.starts_with("\\\\.\\") && path[2..].contains('\\')
}

// ---------------------------------------------------------------- Windows

#[cfg(windows)]
mod win {
    use super::{Drive, Kind};
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW, QueryDosDeviceW};

    // GetDriveTypeW (WinBase.h)
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;
    const DRIVE_CDROM: u32 = 5;

    pub fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn letters() -> Vec<char> {
        // SAFETY: keine Argumente
        let mask = unsafe { GetLogicalDrives() };
        (0..26u8).filter(|i| mask & (1 << i) != 0).map(|i| char::from(b'A' + i)).collect()
    }

    /// Ziel, wenn der Buchstabe per `subst` nur auf einen Ordner zeigt (#406)
    fn subst_ziel(l: char) -> Option<String> {
        let name = wide(&format!("{l}:"));
        let mut buf = [0u16; 1024];
        // SAFETY: `name` ist nullterminiert, der Puffer lokal
        let n = unsafe { QueryDosDeviceW(PCWSTR(name.as_ptr()), Some(&mut buf)) } as usize;
        if n == 0 {
            return None;
        }
        // mehrere nullgetrennte Einträge möglich; der erste ist die aktuelle Zuordnung
        let ende = buf[..n.min(buf.len())].iter().position(|&c| c == 0).unwrap_or(n.min(buf.len()));
        super::subst_ziel_aus(&String::from_utf16_lossy(&buf[..ende]))
    }

    pub fn drive_type(root: &[u16]) -> u32 {
        // SAFETY: `root` ist nullterminiert
        unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) }
    }

    /// Bezeichnung, Seriennummer, Dateisystem; None = kein Datenträger eingelegt
    pub fn volume(root: &[u16]) -> Option<(String, u32, String)> {
        let mut name = [0u16; 261];
        let mut fs = [0u16; 261];
        let mut serial = 0u32;
        // SAFETY: Puffer sind gültig und groß genug, `root` nullterminiert
        unsafe { GetVolumeInformationW(PCWSTR(root.as_ptr()), Some(&mut name), Some(&raw mut serial), None, None, Some(&mut fs)) }.ok()?;
        let text = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())]);
        Some((text(&name), serial, text(&fs)))
    }

    pub fn space(path: &std::path::Path) -> Option<(u64, u64)> {
        let root = wide(&path.to_string_lossy());
        let (mut free, mut total) = (0u64, 0u64);
        // SAFETY: Ausgaben zeigen auf gültige u64, `root` ist nullterminiert
        unsafe { GetDiskFreeSpaceExW(PCWSTR(root.as_ptr()), Some(&raw mut free), Some(&raw mut total), None) }.ok()?;
        Some((total, free))
    }

    /// Billiger Fingerabdruck: Maske, Typen, Seriennummern der Wechseldatenträger (Stick-Tausch am selben Buchstaben), Ziele
    /// von `subst`
    pub fn fingerprint() -> String {
        let mut out = String::new();
        for l in letters() {
            let root = wide(&format!("{l}:\\"));
            let t = drive_type(&root);
            out.push(l);
            out.push_str(&t.to_string());
            if t == DRIVE_REMOVABLE || t == DRIVE_CDROM {
                if let Some((_, serial, _)) = volume(&root) {
                    out.push_str(&format!("{serial:08X}"));
                }
            }
            // `subst` auf einen anderen Ordner umgehängt, derselbe Buchstabe (#406); fragt nur die Zuordnung ab, kein Laufwerk
            if let Some(ziel) = subst_ziel(l) {
                out.push('=');
                out.push_str(&ziel);
            }
            out.push(';');
        }
        out.push_str(&places_fingerprint());
        out
    }

    /// Ordner der Netzwerkadressen, die der Explorer unter „Dieser PC“ zeigt („Netzwerkadresse hinzufügen“)
    fn network_dir() -> Option<std::path::PathBuf> {
        std::env::var_os("APPDATA").map(|a| std::path::PathBuf::from(a).join("Microsoft").join("Windows").join("Network Shortcuts"))
    }

    /// Billig (ohne COM): Name und Stand jeder Verknüpfung
    fn places_fingerprint() -> String {
        let Some(dir) = network_dir() else { return String::new() };
        let mut parts: Vec<String> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| {
                let t = std::fs::metadata(e.path().join("target.lnk")).and_then(|m| m.modified()).ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                format!("{}@{t}", e.file_name().to_string_lossy())
            })
            .collect();
        parts.sort();
        format!("|net:{}", parts.join(","))
    }

    /// Netzwerkadressen als (Name, Ziel); nur Ziele im Netz (`\\server\freigabe`), Webordner/FTP nicht
    pub fn network_places() -> Vec<(String, String)> {
        let Some(dir) = network_dir() else { return Vec::new() };
        let links: Vec<(String, std::path::PathBuf)> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().join("target.lnk").is_file())
            .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path().join("target.lnk")))
            .collect();
        if links.is_empty() {
            return Vec::new();
        }
        crate::devices::win::sta(move || links.into_iter().filter_map(|(name, lnk)| link_target(&lnk).filter(|t| super::is_unc(t)).map(|t| (name, t))).collect())
    }

    /// Ziel einer Verknüpfung (.lnk) über IShellLinkW; COM ist im Faden eingerichtet
    fn link_target(lnk: &std::path::Path) -> Option<String> {
        use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ};
        use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
        use windows::core::Interface;
        // SAFETY: COM im Faden eingerichtet (devices::win::sta)
        let link: IShellLinkW = unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }.ok()?;
        let file: IPersistFile = link.cast().ok()?;
        let w = wide(&lnk.to_string_lossy());
        // SAFETY: nullterminierter Pfad
        unsafe { file.Load(PCWSTR(w.as_ptr()), STGM_READ) }.ok()?;
        let mut buf = [0u16; 1024];
        // SAFETY: Puffer lokal, keine Suchdaten
        unsafe { link.GetPath(&mut buf, std::ptr::null_mut(), 0) }.ok()?;
        let t = String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())]);
        (!t.is_empty()).then_some(t)
    }

    pub fn list() -> Vec<Drive> {
        let system = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()).trim_end_matches('\\').to_uppercase();
        let mut out = Vec::new();
        for l in letters() {
            let path = format!("{l}:\\");
            let root = wide(&path);
            let kind = match drive_type(&root) {
                DRIVE_REMOVABLE => Kind::Removable,
                DRIVE_FIXED => Kind::Fixed,
                DRIVE_REMOTE => Kind::Network,
                DRIVE_CDROM => Kind::Optical,
                _ => continue,
            };
            let (label, volume, fs, space) = if kind == Kind::Network {
                // nie blockieren: Bezeichnung und Platz in eigenem Faden mit Frist
                let p = path.clone();
                let (tx, rx) = std::sync::mpsc::channel();
                std::thread::spawn(move || {
                    let r = wide(&p);
                    let _ = tx.send((volume(&r), space(std::path::Path::new(&p))));
                });
                let (v, s) = rx.recv_timeout(super::SLOW).unwrap_or((None, None));
                (v.as_ref().map(|v| v.0.clone()).unwrap_or_default(), format!("net:{l}"), v.map(|v| v.2), s)
            } else {
                // leeres Kartenlesegerät/Laufwerk ohne Scheibe: wie der Explorer nicht als Ort anbieten
                let Some((label, serial, fs)) = volume(&root) else { continue };
                (label, format!("{serial:08X}"), Some(fs), space(std::path::Path::new(&path)))
            };
            // `subst` (#406): eigene Kennung aus dem Ziel statt der Seriennummer des Ziel-Laufwerks
            let subst = subst_ziel(l);
            let volume = subst.as_deref().map_or(volume, super::subst_volume);
            out.push(Drive { system: format!("{l}:") == system && subst.is_none(), path, label, letter: Some(l.to_string()), kind, volume, fs, total: space.map(|s| s.0), free: space.map(|s| s.1), subst });
        }
        // Netzwerkadressen unter „Dieser PC“ (#263): wie ein Netzlaufwerk, nur ohne Buchstaben
        for (name, target) in network_places() {
            let p = target.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = tx.send(space(std::path::Path::new(&p)));
            });
            let sp = rx.recv_timeout(super::SLOW).unwrap_or(None);
            out.push(Drive { system: false, volume: format!("net:{}", target.to_lowercase()), path: target, label: name, letter: None, kind: Kind::Network, fs: None, total: sp.map(|s| s.0), free: sp.map(|s| s.1), subst: None });
        }
        out
    }
}

#[cfg(windows)]
fn fingerprint() -> String {
    // tragbare Geräte ohne Buchstaben (src/devices.rs) am selben Takt: Einstecken des TSC5 ändert den Abdruck
    win::fingerprint() + &crate::devices::fingerprint()
}

#[cfg(windows)]
pub fn list() -> Vec<Drive> {
    win::list()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn fingerprint() -> String {
    String::new()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub fn list() -> Vec<Drive> {
    Vec::new()
}


// ---------------------------------------------------------------- Beobachten

/// Fingerabdruck alle zwei Sekunden; bei Änderung `on_change` mit der neuen Liste
pub fn start(on_change: impl Fn(Vec<Drive>) + Send + 'static) {
    std::thread::Builder::new()
        .name("laufwerke".into())
        .spawn(move || {
            let mut last = fingerprint();
            loop {
                std::thread::sleep(Duration::from_secs(2));
                let now = fingerprint();
                if now != last {
                    last = now;
                    on_change(list());
                }
            }
        })
        .ok();
}

// ---------------------------------------------------------------- Sicher entfernen

/// Wechseldatenträger auswerfen („Sicher entfernen“): Windows sperrt und trennt das Volume und wirft es aus, Linux über
/// udisks (aushängen, Strom aus), macOS über diskutil. Fehler, solange noch eine Datei darauf offen ist.
#[cfg(windows)]
pub fn eject(path: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE};
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows::Win32::System::IO::DeviceIoControl;
    // WinIoCtl.h
    const FSCTL_LOCK_VOLUME: u32 = 0x0009_0018;
    const FSCTL_DISMOUNT_VOLUME: u32 = 0x0009_0020;
    const IOCTL_STORAGE_MEDIA_REMOVAL: u32 = 0x002D_4804;
    const IOCTL_STORAGE_EJECT_MEDIA: u32 = 0x002D_4808;

    let letter = path.chars().next().filter(char::is_ascii_alphabetic).ok_or_else(|| crate::i18n::tr("Kein Laufwerk.", "Not a drive.").to_string())?;
    let device = win::wide(&format!(r"\\.\{letter}:"));
    // SAFETY: `device` ist nullterminiert; der Griff wird unten geschlossen
    let handle = unsafe { CreateFileW(PCWSTR(device.as_ptr()), (GENERIC_READ | GENERIC_WRITE).0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None) }.map_err(|e| e.to_string())?;
    let ioctl = |code: u32, input: Option<&[u8]>| {
        let mut returned = 0u32;
        // SAFETY: gültiger Griff; Eingabepuffer lebt bis zum Ende des Aufrufs
        unsafe { DeviceIoControl(handle, code, input.map(|b| b.as_ptr().cast()), input.map_or(0, |b| u32::try_from(b.len()).unwrap_or(0)), None, 0, Some(&raw mut returned), None) }
    };
    // Sperren klappt nicht, solange jemand eine Datei offen hat: ein paar Versuche wie der Explorer
    let mut locked = false;
    for _ in 0..10 {
        if ioctl(FSCTL_LOCK_VOLUME, None).is_ok() {
            locked = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    let result = if locked {
        ioctl(FSCTL_DISMOUNT_VOLUME, None).and_then(|()| ioctl(IOCTL_STORAGE_MEDIA_REMOVAL, Some(&[0u8]))).and_then(|()| ioctl(IOCTL_STORAGE_EJECT_MEDIA, None)).map_err(|e| e.to_string())
    } else {
        Err("busy".to_string())
    };
    // SAFETY: Griff aus CreateFileW
    let _ = unsafe { CloseHandle(handle) };
    result
}

#[cfg(target_os = "linux")]
pub fn eject(path: &str) -> Result<(), String> {
    let source = parse_mountinfo(&fingerprint()).into_iter().find(|m| m.point == path).map(|m| m.source).ok_or_else(|| crate::i18n::tr("Kein Laufwerk.", "Not a drive.").to_string())?;
    let run = |args: &[&str]| std::process::Command::new(args[0]).args(&args[1..]).output().map_err(|e| e.to_string()).and_then(|o| if o.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&o.stderr).trim().to_string()) });
    match run(&["udisksctl", "unmount", "-b", &source]) {
        Ok(()) => {
            // Strom aus (Stick darf gezogen werden); geht nicht bei jedem Gerät, ausgehängt ist er dann trotzdem
            let _ = run(&["udisksctl", "power-off", "-b", &source]);
            Ok(())
        }
        Err(e) if e.contains("busy") || e.contains("target is busy") => Err("busy".into()),
        Err(_) => run(&["gio", "mount", "-e", path]).map_err(|e| if e.contains("busy") { "busy".into() } else { e }),
    }
}

#[cfg(target_os = "macos")]
pub fn eject(path: &str) -> Result<(), String> {
    let out = std::process::Command::new("diskutil").args(["eject", path]).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        let e = String::from_utf8_lossy(&out.stderr).to_string();
        Err(if e.contains("in use") || e.contains("busy") { "busy".into() } else { e })
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub fn eject(_: &str) -> Result<(), String> {
    Err(crate::i18n::tr("Auf diesem Gerät nicht möglich.", "Not possible on this device.").into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Auf Windows: was „Dieser PC“ zeigt (Laufwerke, Netzwerkadressen, Geräte) – mit `Q263_NET` = Name einer
    /// Netzwerkadresse muss sie als Netzlaufwerk ohne Buchstaben dabei sein. `cargo test -- --ignored win_dieser_pc`
    #[cfg(windows)]
    #[test]
    #[ignore = "nur auf Windows"]
    fn win_dieser_pc() {
        let drives = list();
        for d in &drives {
            println!("Laufwerk: {:?} {:?} {} {}", d.kind, d.letter, d.path, d.label);
        }
        for d in crate::devices::list() {
            println!("Gerät: {} {}", d.name, d.id);
        }
        if let Ok(name) = std::env::var("Q263_NET") {
            let hit = drives.iter().find(|d| d.label == name).expect("Netzwerkadresse fehlt");
            assert_eq!(hit.kind, Kind::Network);
            assert!(hit.letter.is_none() && hit.path.starts_with("\\\\"), "{}", hit.path);
        }
    }

    #[test]
    fn netzwerkadresse_nur_mit_ziel_im_netz() {
        assert!(is_unc(r"\\server\freigabe"));
        assert!(is_unc(r"\\192.168.137.2\TSC"));
        assert!(!is_unc(r"\\?\C:\lang"));
        assert!(!is_unc(r"\\.\PhysicalDrive0"));
        assert!(!is_unc(r"C:\Users"));
        assert!(!is_unc(r"\\server"));
        assert!(!is_unc("https://server/webdav"));
    }

    const INFO: &str = "\
22 1 0:21 / / rw,relatime shared:1 - btrfs /dev/nvme0n1p2 rw,ssd
23 22 0:21 /@home /home rw,relatime shared:2 - btrfs /dev/nvme0n1p2 rw,ssd
24 22 0:5 / /proc rw - proc proc rw
25 22 0:22 / /sys rw - sysfs sysfs rw
26 22 0:23 / /tmp rw - tmpfs tmpfs rw
90 22 8:17 / /run/media/flo/AUSSEN\\040DIENST rw,nosuid - vfat /dev/sdb1 rw
91 22 0:60 / /mnt/ablage rw - cifs //server/ablage rw
92 22 259:5 / /mnt/daten rw - ext4 /dev/nvme1n1p1 rw
93 22 0:61 / /run/user/1000/doc rw - fuse.portal portal rw
";

    #[test]
    fn mountinfo_shows_what_a_file_manager_shows() {
        let m = visible_mounts(parse_mountinfo(INFO));
        let points: Vec<&str> = m.iter().map(|m| m.point.as_str()).collect();
        assert_eq!(points, vec!["/", "/run/media/flo/AUSSEN DIENST", "/mnt/ablage", "/mnt/daten"], "Unterbände, Pseudo-Dateisysteme und Portale nicht");
        assert_eq!(m[1].fs, "vfat");
        assert_eq!(m[2].source, "//server/ablage");
    }

    #[test]
    fn unescapes_octal() {
        assert_eq!(unescape(r"/media/a\040b"), "/media/a b");
        assert_eq!(unescape(r"x\\y"), r"x\\y");
    }

    #[test]
    fn unc_from_canonical_paths() {
        assert_eq!(super::unc_from_canonical(r"\\?\UNC\nas\cad\26-014"), Some(r"\\nas\cad\26-014".to_string()));
        assert_eq!(super::unc_from_canonical(r"\\nas\cad\"), Some(r"\\nas\cad".to_string()));
        assert_eq!(super::unc_from_canonical(r"\\?\C:\Daten\CAD"), None);
        assert_eq!(super::unc_from_canonical(r"C:\Daten"), None);
        assert_eq!(super::unc_from_canonical(r"\\nas"), None);
        assert_eq!(super::unc_from_canonical("/home/usr/cad"), None);
    }

    #[test]
    fn lists_at_least_the_system_drive() {
        let all = list();
        if cfg!(any(windows, target_os = "linux")) {
            assert!(all.iter().any(|d| d.system), "{all:?}");
            assert!(all.iter().all(|d| !d.volume.is_empty()));
        }
    }

    #[test]
    fn subst_laufwerk_bekommt_eine_eigene_kennung() {
        // #406: ein per subst eingehängter Ordner hat die Seriennummer seines Ziel-Laufwerks – nie dieselbe Kennung
        assert_eq!(subst_ziel_aus(r"\??\C:\Projekte").as_deref(), Some(r"C:\Projekte"));
        assert_eq!(subst_ziel_aus(r"\??\UNC\server\freigabe").as_deref(), Some(r"\\server\freigabe"));
        assert_eq!(subst_ziel_aus(r"\Device\HarddiskVolume3"), None);
        assert_eq!(subst_ziel_aus(r"\Device\LanmanRedirector\;Z:0000\server\freigabe"), None);
        assert_eq!(subst_ziel_aus(r"\??\"), None);
        // stabil über Schreibweise und Buchstaben hinweg, verschieden von jeder Seriennummer
        assert_eq!(subst_volume(r"C:\Projekte\"), subst_volume(r"c:\projekte"));
        assert_eq!(subst_volume(r"C:\Projekte"), "subst:C:\\PROJEKTE");
        assert_ne!(subst_volume(r"C:\Projekte"), subst_volume(r"C:\Andere"));
        assert!(!subst_volume(r"C:\").chars().all(|c| c.is_ascii_hexdigit()));
    }

    /// #406 auf echtem Windows: Ordner per `subst` einhängen (DefineDosDeviceW, wie `subst.exe`; gilt nur in der eigenen
    /// Anmeldesitzung, also auch über SSH), Laufwerksliste lesen, denselben Buchstaben auf einen zweiten Ordner umhängen,
    /// wieder aushängen. `cargo test -- --ignored win_subst_laufwerk`
    #[cfg(windows)]
    #[test]
    #[ignore = "nur auf Windows"]
    fn win_subst_laufwerk() {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{DefineDosDeviceW, DDD_EXACT_MATCH_ON_REMOVE, DDD_REMOVE_DEFINITION, DEFINE_DOS_DEVICE_FLAGS};
        /// Hängt beim Verlassen immer aus, auch wenn eine Prüfung scheitert
        struct Eingehaengt(Vec<u16>, Vec<u16>);
        impl Eingehaengt {
            fn neu(l: char, ziel: &str) -> Self {
                let e = Self(win::wide(&format!("{l}:")), win::wide(ziel));
                // SAFETY: beide Texte sind nullterminiert
                unsafe { DefineDosDeviceW(DEFINE_DOS_DEVICE_FLAGS(0), PCWSTR(e.0.as_ptr()), PCWSTR(e.1.as_ptr())) }.unwrap();
                e
            }
        }
        impl Drop for Eingehaengt {
            fn drop(&mut self) {
                // SAFETY: beide Texte sind nullterminiert und leben noch
                let _ = unsafe { DefineDosDeviceW(DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE, PCWSTR(self.0.as_ptr()), PCWSTR(self.1.as_ptr())) };
            }
        }
        /// Leerer Ordner im Temp-Ordner, am Ende immer wieder weg
        struct Ordner(std::path::PathBuf);
        impl Ordner {
            fn neu(name: &str) -> Self {
                let p = std::env::temp_dir().join(format!("bw subst {} {name}", std::process::id()));
                std::fs::create_dir_all(&p).unwrap();
                Self(p)
            }
            fn text(&self) -> String {
                self.0.to_string_lossy().into_owned()
            }
        }
        impl Drop for Ordner {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir(&self.0);
            }
        }
        let finde = |drives: &[Drive], l: char| drives.iter().find(|d| d.letter.as_deref() == Some(l.to_string().as_str())).cloned();

        // zuerst die Ordner: Rust räumt in umgekehrter Reihenfolge auf, die Laufwerke also vor ihren Ordnern
        let (ordner_a, ordner_b) = (Ordner::neu("A"), Ordner::neu("B"));
        let (ziel_a, ziel_b) = (ordner_a.text(), ordner_b.text());
        let frei = ('G'..='Z').rev().find(|l| !win::letters().contains(l)).expect("kein freier Buchstabe");
        let vorher = list();
        println!("vorher: {vorher:#?}");
        let abdruck = fingerprint();
        let platte = vorher.iter().find(|d| ziel_a.to_uppercase().starts_with(&d.path.to_uppercase())).expect("Platte des Ordners").clone();
        // die Platte des Ziels bleibt bei jedem Schritt, wie sie war
        let platte_wie_vorher = |drives: &[Drive]| {
            let d = drives.iter().find(|d| d.path == platte.path).expect("Platte fehlt");
            assert_eq!((&d.volume, &d.subst, d.system), (&platte.volume, &None, platte.system));
        };

        let ein_a = Eingehaengt::neu(frei, &ziel_a);
        let mit_a = list();
        let a = finde(&mit_a, frei).unwrap_or_else(|| panic!("subst-Laufwerk {frei}: fehlt: {mit_a:#?}"));
        println!("auf A: {a:?}");
        assert_eq!(a.subst.as_deref(), Some(ziel_a.as_str()), "{mit_a:#?}");
        assert_eq!(a.volume, subst_volume(&ziel_a));
        assert_ne!(a.volume, platte.volume);
        assert!(!a.system);
        platte_wie_vorher(&mit_a);
        let abdruck_a = fingerprint();
        assert_ne!(abdruck_a, abdruck, "Einhängen ändert den Fingerabdruck nicht");
        assert_eq!(crate::drives_ordner_da(vec![format!("{frei}:\\"), format!("{frei}:\\gibt es nicht"), "relativ".into()]), [true, false, false]);

        // derselbe Buchstabe auf einen anderen Ordner, wie `subst /d` und gleich wieder `subst`
        drop(ein_a);
        let ein_b = Eingehaengt::neu(frei, &ziel_b);
        let mit_b = list();
        let b = finde(&mit_b, frei).unwrap_or_else(|| panic!("umgehängtes Laufwerk {frei}: fehlt: {mit_b:#?}"));
        println!("auf B: {b:?}");
        assert_eq!(b.subst.as_deref(), Some(ziel_b.as_str()), "{mit_b:#?}");
        assert_eq!(b.volume, subst_volume(&ziel_b));
        assert_ne!(b.volume, a.volume, "Umhängen ändert die Kennung nicht");
        platte_wie_vorher(&mit_b);
        let abdruck_b = fingerprint();
        assert_ne!(abdruck_b, abdruck_a, "Umhängen ändert den Fingerabdruck nicht");
        assert_ne!(abdruck_b, abdruck);

        drop(ein_b);
        let danach = list();
        assert!(finde(&danach, frei).is_none(), "nach dem Aushängen noch da: {danach:#?}");
        assert_eq!(fingerprint(), abdruck);
        println!("nachher wieder wie vorher, {frei}: ist frei");
    }
}
