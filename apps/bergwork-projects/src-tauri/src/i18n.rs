//! Texte der Desktop-App (Fehlermeldungen, Anmeldeseiten, Brücke) auf Deutsch oder Englisch.
//! Die Sprache setzt das Frontend (`set_locale`, auch bei jedem Umschalten); bis dahin gilt die Systemsprache.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);
/// 0 = noch nicht bestimmt, 1 = gesetzt (Systemsprache oder Frontend)
static STATE: AtomicU8 = AtomicU8::new(0);

pub fn english() -> bool {
    if STATE.compare_exchange(0, 1, Ordering::Relaxed, Ordering::Relaxed).is_ok() {
        // Tests laufen unabhängig vom Rechner auf Deutsch
        ENGLISH.store(!cfg!(test) && pick_english(&system_locales()), Ordering::Relaxed);
    }
    ENGLISH.load(Ordering::Relaxed)
}

/// Text je Sprache: `tr("Ungültiger Pfad.", "Invalid path.")`
pub fn tr(de: &'static str, en: &'static str) -> &'static str {
    if english() {
        en
    } else {
        de
    }
}

/// Wie `format!`, aber je Sprache: `trf!("{name} fehlt", "{name} missing")`
#[macro_export]
macro_rules! trf {
    ($de:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::i18n::english() { format!($en $(, $arg)*) } else { format!($de $(, $arg)*) }
    };
}

/// Erste unterstützte Sprache; ohne Deutsch oder Englisch: Englisch (wie das Frontend, `pickLang`)
fn pick_english(tags: &[String]) -> bool {
    tags.iter()
        .map(|t| t.to_ascii_lowercase())
        .find(|t| t.starts_with("de") || t.starts_with("en"))
        .is_none_or(|t| t.starts_with("en"))
}

/// Sprache vom Frontend („de“ / „en“)
#[tauri::command]
pub fn set_locale(lang: String) {
    STATE.store(1, Ordering::Relaxed);
    ENGLISH.store(lang.starts_with("en"), Ordering::Relaxed);
}

/// Sprachen des Betriebssystems als BCP-47 (de-DE, en-US …), bevorzugte zuerst
pub fn system_locales() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(desktop) = hkcu.open_subkey("Control Panel\\Desktop") {
            if let Ok(list) = desktop.get_value::<Vec<String>, _>("PreferredUILanguages") {
                out.extend(list);
            }
        }
        if let Ok(intl) = hkcu.open_subkey("Control Panel\\International") {
            if let Ok(name) = intl.get_value::<String, _>("LocaleName") {
                out.push(name);
            }
        }
    }
    #[cfg(not(windows))]
    {
        // LANGUAGE ist eine Liste („de:en“), die anderen je eine Kennung („de_DE.UTF-8“)
        for var in ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"] {
            if let Ok(v) = std::env::var(var) {
                out.extend(v.split(':').map(str::to_owned));
            }
        }
    }
    out.into_iter()
        .map(|t| t.split(['.', '@']).next().unwrap_or_default().replace('_', "-"))
        .filter(|t| !t.is_empty() && t != "C" && t != "POSIX")
        .fold(Vec::new(), |mut acc, t| {
            if !acc.contains(&t) {
                acc.push(t);
            }
            acc
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn erste_unterstuetzte_sprache() {
        assert!(pick_english(&["fr-FR".into(), "en-GB".into(), "de-DE".into()]));
        assert!(!pick_english(&["de-AT".into(), "en-US".into()]));
        assert!(pick_english(&["fr-FR".into()]), "sonst Englisch");
    }

    #[test]
    fn ohne_frontend_deutsch() {
        // (set_locale verändert den globalen Zustand und würde parallel laufende Tests stören)
        assert_eq!(tr("Ungültiger Pfad.", "Invalid path."), "Ungültiger Pfad.");
        assert_eq!(trf!("{} fehlt", "{} missing", "x"), "x fehlt");
    }
}
