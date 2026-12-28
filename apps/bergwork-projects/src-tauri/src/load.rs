//! Wann und wie stark die Inhaltssuche im Hintergrund lesen darf (Konzept Suche, Rückmeldung 20.11.2026: nur wenn auf
//! dem Rechner gerade wenig läuft).
//!
//! - Während gearbeitet wird: **ein** Thread mit Hintergrund-Priorität (CPU und Platte).
//! - Nach 2 Minuten ohne Eingabe: zwei Threads.
//! - Pause auf Akku/Energiesparen, bei Vollbild/Präsentation und wenn andere Programme zusammen mehr als 60 % der CPU
//!   brauchen (die eigene Last zählt nicht mit, sonst schaukelt es sich auf).
//!
//! Die Sonde ([`probe`]) liefert nur Werte (Leerlauf, Akku, Vollbild, CPU der anderen), mit dem nötigen `unsafe` in
//! diesem einen Modul. Solange Projects der einzige Leser ist, bleibt sie hier; braucht eine zweite berg:work-App das
//! Signal, zieht sie mit genau diesen vier Werten unverändert nach `crates/bergwork-hardware-profile` (berg:work,
//! Rückmeldung 21.11.2026). Die Regeln ([`decide`]: Threads, Pausen, 60 %) bleiben in Projects.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

/// Messwerte des Rechners
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Signal {
    /// Sekunden seit der letzten Eingabe (unbekannt: `None`)
    pub idle_secs: Option<u64>,
    pub on_battery: bool,
    pub fullscreen: bool,
    /// CPU-Last der anderen Programme in Prozent (unbekannt: `None`)
    pub others_cpu: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Pause {
    Battery,
    Fullscreen,
    Busy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub threads: usize,
    pub pause: Option<Pause>,
}

pub const IDLE_AFTER: u64 = 120;
pub const BUSY_ABOVE: f32 = 60.0;

pub fn decide(s: &Signal) -> Policy {
    let pause = if s.on_battery {
        Some(Pause::Battery)
    } else if s.fullscreen {
        Some(Pause::Fullscreen)
    } else if s.others_cpu.is_some_and(|c| c > BUSY_ABOVE) {
        Some(Pause::Busy)
    } else {
        None
    };
    let threads = if s.idle_secs.is_some_and(|i| i >= IDLE_AFTER) { 2 } else { 1 };
    Policy { threads, pause }
}

/// Fragt höchstens alle 2 s neu (die CPU-Last ist ein Mittel über diese Zeit)
pub struct Load {
    last: Mutex<Option<(Instant, Policy, probe::Cpu)>>,
}

impl Default for Load {
    fn default() -> Self {
        Self { last: Mutex::new(None) }
    }
}

impl Load {
    pub fn policy(&self) -> Policy {
        let mut last = self.last.lock().expect("load poisoned");
        if let Some((at, p, _)) = *last {
            if at.elapsed() < Duration::from_secs(2) {
                return p;
            }
        }
        let cpu = probe::cpu();
        let others = match (&*last, cpu) {
            (Some((_, _, before)), Some(now)) => now.others_since(before),
            _ => None,
        };
        let signal = Signal { idle_secs: probe::idle_secs(), on_battery: probe::on_battery(), fullscreen: probe::fullscreen(), others_cpu: others };
        let p = decide(&signal);
        *last = Some((Instant::now(), p, cpu.unwrap_or_default()));
        p
    }

    /// Wartet, solange pausiert ist; `stop` bricht ab (true = weiter erlaubt)
    pub fn wait_turn(&self, stop: &dyn Fn() -> bool, on_pause: &dyn Fn(Option<Pause>)) -> bool {
        loop {
            if stop() {
                return false;
            }
            let p = self.policy();
            on_pause(p.pause);
            if p.pause.is_none() {
                return true;
            }
            std::thread::sleep(Duration::from_secs(5));
        }
    }
}

/// Aktuellen Thread niedrig stellen (CPU und E/A)
pub fn background_thread() {
    probe::background_thread();
}

mod probe {
    /// Summen der CPU-Zeit: gesamt beschäftigt, gesamt, eigener Prozess (gleiche Einheit)
    #[derive(Debug, Clone, Copy, Default)]
    pub struct Cpu {
        pub busy: u64,
        pub total: u64,
        pub own: u64,
    }

    impl Cpu {
        pub fn others_since(&self, before: &Cpu) -> Option<f32> {
            let total = self.total.checked_sub(before.total).filter(|t| *t > 0)?;
            let busy = self.busy.saturating_sub(before.busy);
            let own = self.own.saturating_sub(before.own);
            Some(busy.saturating_sub(own) as f32 * 100.0 / total as f32)
        }
    }

    #[cfg(windows)]
    mod os {
        use super::Cpu;
        use windows::Win32::Foundation::FILETIME;
        use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
        use windows::Win32::System::SystemInformation::GetTickCount;
        use windows::Win32::System::Threading::{GetCurrentProcess, GetCurrentThread, GetProcessTimes, GetSystemTimes, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN};

        fn ft(f: FILETIME) -> u64 {
            (u64::from(f.dwHighDateTime) << 32) | u64::from(f.dwLowDateTime)
        }

        pub fn cpu() -> Option<Cpu> {
            let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
            let (mut c, mut e, mut pk, mut pu) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
            // SAFETY: Ausgabezeiger auf lokale Variablen
            unsafe {
                GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).ok()?;
                GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut pk, &mut pu).ok()?;
            }
            // Kernzeit enthält die Leerlaufzeit
            let total = ft(kernel) + ft(user);
            Some(Cpu { busy: total.saturating_sub(ft(idle)), total, own: ft(pk) + ft(pu) })
        }

        pub fn idle_secs() -> Option<u64> {
            let mut info = LASTINPUTINFO { cbSize: u32::try_from(std::mem::size_of::<LASTINPUTINFO>()).ok()?, dwTime: 0 };
            // SAFETY: Ausgabe in lokale Struktur mit gesetzter Größe
            let ok = unsafe { GetLastInputInfo(&mut info) }.as_bool();
            // SAFETY: ohne Argumente
            let now = unsafe { GetTickCount() };
            ok.then(|| u64::from(now.wrapping_sub(info.dwTime)) / 1000)
        }

        pub fn on_battery() -> bool {
            let mut st = SYSTEM_POWER_STATUS::default();
            // SAFETY: Ausgabe in lokale Struktur
            if unsafe { GetSystemPowerStatus(&mut st) }.is_err() {
                return false;
            }
            // ACLineStatus 0 = Akku; SystemStatusFlag 1 = Energiesparen an
            st.ACLineStatus == 0 || st.SystemStatusFlag == 1
        }

        pub fn fullscreen() -> bool {
            // SAFETY: ohne Zeiger
            matches!(unsafe { SHQueryUserNotificationState() }, Ok(s) if s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE)
        }

        pub fn background_thread() {
            // SAFETY: Pseudo-Handle des eigenen Threads; Hintergrundmodus senkt CPU-, E/A- und Speicherpriorität
            let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
        }
    }

    #[cfg(not(windows))]
    mod os {
        use super::Cpu;

        #[cfg(target_os = "linux")]
        pub fn cpu() -> Option<Cpu> {
            let stat = std::fs::read_to_string("/proc/stat").ok()?;
            let nums: Vec<u64> = stat.lines().next()?.split_whitespace().skip(1).filter_map(|x| x.parse().ok()).collect();
            // user nice system idle iowait irq softirq steal
            let total: u64 = nums.iter().take(8).sum();
            let idle = nums.get(3).copied().unwrap_or(0) + nums.get(4).copied().unwrap_or(0);
            let own_stat = std::fs::read_to_string("/proc/self/stat").ok()?;
            // Felder nach dem Programmnamen in Klammern; utime und stime sind Feld 14 und 15
            let after = own_stat.rsplit_once(')')?.1;
            let f: Vec<u64> = after.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            let own = f.get(10).copied().unwrap_or(0) + f.get(11).copied().unwrap_or(0);
            Some(Cpu { busy: total.saturating_sub(idle), total, own })
        }

        #[cfg(not(target_os = "linux"))]
        pub fn cpu() -> Option<Cpu> {
            None
        }

        pub fn idle_secs() -> Option<u64> {
            None
        }

        #[cfg(target_os = "linux")]
        pub fn on_battery() -> bool {
            let Ok(dir) = std::fs::read_dir("/sys/class/power_supply") else { return false };
            let mut mains = None;
            for e in dir.flatten() {
                let p = e.path();
                if std::fs::read_to_string(p.join("type")).is_ok_and(|t| t.trim() == "Mains") {
                    let online = std::fs::read_to_string(p.join("online")).is_ok_and(|o| o.trim() == "1");
                    mains = Some(mains.unwrap_or(false) || online);
                }
            }
            mains == Some(false)
        }

        #[cfg(not(target_os = "linux"))]
        pub fn on_battery() -> bool {
            false
        }

        pub fn fullscreen() -> bool {
            false
        }

        pub fn background_thread() {
            #[cfg(target_os = "linux")]
            // SAFETY: setpriority für den eigenen Thread (Linux: Priorität gilt je Thread), ohne Zeiger
            unsafe {
                let tid = libc::gettid();
                let _ = libc::setpriority(libc::PRIO_PROCESS, u32::try_from(tid).unwrap_or(0), 19);
            }
        }
    }

    pub use os::{background_thread, cpu, fullscreen, idle_secs, on_battery};
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules() {
        let base = Signal { idle_secs: Some(5), on_battery: false, fullscreen: false, others_cpu: Some(10.0) };
        assert_eq!(decide(&base), Policy { threads: 1, pause: None });
        assert_eq!(decide(&Signal { idle_secs: Some(130), ..base }).threads, 2);
        assert_eq!(decide(&Signal { idle_secs: None, ..base }).threads, 1, "unbekannter Leerlauf: vorsichtig");
        assert_eq!(decide(&Signal { on_battery: true, ..base }).pause, Some(Pause::Battery));
        assert_eq!(decide(&Signal { fullscreen: true, ..base }).pause, Some(Pause::Fullscreen));
        assert_eq!(decide(&Signal { others_cpu: Some(75.0), ..base }).pause, Some(Pause::Busy));
        assert_eq!(decide(&Signal { others_cpu: None, ..base }).pause, None);
    }

    #[test]
    fn own_load_does_not_count() {
        let before = probe::Cpu { busy: 100, total: 1000, own: 50 };
        let now = probe::Cpu { busy: 800, total: 2000, own: 650 };
        // 700 beschäftigt, davon 600 eigene → andere 100 von 1000
        assert_eq!(now.others_since(&before), Some(10.0));
    }

    #[test]
    fn probes_do_not_fail() {
        let load = Load::default();
        let p = load.policy();
        assert!(p.threads >= 1);
        background_thread();
    }
}
