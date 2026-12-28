//! Suchbereich: welche Ordner Index, Inhaltssuche und Texterkennung von selbst lesen.
//!
//! Gezeigt wird alles; Programm-, Cache- und Systemordner (Punkt-Ordner, versteckte/System-Ordner, Namen wie
//! `Programme`, `AppData`, `node_modules`, `Temp`) werden aber erst beim Öffnen gelesen, eine Ebene, nie ganz – wie
//! Windows Search und Everything sie ausnehmen (Rückmeldung 23.11.2026: VermCAD-Kartencache `Intern/Programme/VermCad/
//! resource/.maps` in der Firmenbibliothek). Die Regeln stehen einmal in `src/domain/search-exclude.json` und gelten
//! gleich auf der Seite (`domain/search-scope.ts`, Schalter „In Suche aufnehmen“).
//!
//! Je Ort: ausdrücklich aufgenommene bzw. ausgenommene Ordner (Pfade im Ort, „/“) aus den Einstellungen der Rollen,
//! dazu jede Rolle selbst als aufgenommen (eine Ablage wird nie wegen ihres Namens übergangen). Ein Eintrag gilt an
//! seinem Ordner und vererbt sich nach unten; ein aufgenommener Ordner nimmt seinen Inhalt mit, eigene Treffer darin
//! (`.git`) bleiben draußen.

use std::sync::OnceLock;

use serde::Deserialize;

use crate::fsops::attr;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rules {
    dot_folders: bool,
    hidden_folders: bool,
    folders: Vec<String>,
    executables: Vec<String>,
}

fn rules() -> &'static Rules {
    static RULES: OnceLock<Rules> = OnceLock::new();
    RULES.get_or_init(|| serde_json::from_str(include_str!("../../src/domain/search-exclude.json")).expect("search-exclude.json"))
}

/// Ordner nach den Standardregeln ausnehmen (Name, Attribute)?
pub fn default_excluded(name: &str, attrs: u32) -> bool {
    let r = rules();
    if r.dot_folders && name.starts_with('.') {
        return true;
    }
    if r.hidden_folders && attrs & (attr::HIDDEN | attr::SYSTEM) != 0 {
        return true;
    }
    let lower = name.to_lowercase();
    r.folders.contains(&lower)
}

/// Ausführbare bzw. Programmdatei (nie Inhaltssuche/Texterkennung)
pub fn executable(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else { return false };
    let ext = ext.to_lowercase();
    rules().executables.contains(&ext)
}

/// Entscheidung für einen Ordner
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Decision {
    /// nicht in Suche/Inhaltssuche (Inhalt nur beim Öffnen)
    pub excluded: bool,
    /// trotzdem hineingehen: darunter liegt ein aufgenommener Ordner
    pub descend: bool,
}

/// Suchbereich eines Orts
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Scope {
    /// (Pfad im Ort, gefaltet wie der Ort, aufgenommen?)
    entries: Vec<(String, bool)>,
    fold: bool,
    #[cfg(test)]
    off: bool,
}

impl Scope {
    /// `include`/`exclude`: Pfade im Ort („/“, "" = der Ort selbst)
    pub fn new(include: impl IntoIterator<Item = String>, exclude: impl IntoIterator<Item = String>, fold: bool) -> Self {
        let norm = |p: String| {
            let p = p.trim_matches('/').to_string();
            if fold {
                p.to_lowercase()
            } else {
                p
            }
        };
        let mut entries: Vec<(String, bool)> = include.into_iter().map(|p| (norm(p), true)).collect();
        // ausdrücklich ausgenommen schlägt die Rolle selbst nicht: gleiche Pfade bleiben aufgenommen
        for p in exclude.into_iter().map(norm) {
            if !entries.iter().any(|(e, _)| *e == p) {
                entries.push((p, false));
            }
        }
        entries.sort();
        entries.dedup();
        Self {
            entries,
            fold,
            #[cfg(test)]
            off: false,
        }
    }

    fn key(&self, rel: &str) -> String {
        let r = rel.trim_matches('/');
        if self.fold {
            r.to_lowercase()
        } else {
            r.to_string()
        }
    }

    /// Ohne Ausnahmen (Messung: Stand vor 0.1.20, alles wird gelesen)
    #[cfg(test)]
    pub fn off() -> Self {
        Self { entries: Vec::new(), fold: false, off: true }
    }

    /// Ordner `rel` (Pfad im Ort) mit Namen/Attributen; `parent_excluded` = Elternordner ist ausgenommen
    pub fn dir(&self, rel: &str, name: &str, attrs: u32, parent_excluded: bool) -> Decision {
        #[cfg(test)]
        if self.off {
            return Decision { excluded: false, descend: true };
        }
        let key = self.key(rel);
        // ein Eintrag gilt genau an seinem Ordner und erbt sich über `parent_excluded` nach unten fort
        let excluded = match self.entries.iter().find(|(e, _)| *e == key) {
            Some((_, inc)) => !inc,
            None => default_excluded(name, attrs) || parent_excluded,
        };
        let below = |entry: &str| if key.is_empty() { !entry.is_empty() } else { entry.len() > key.len() && entry.starts_with(key.as_str()) && entry.as_bytes()[key.len()] == b'/' };
        let descend = !excluded || self.entries.iter().any(|(e, inc)| *inc && below(e));
        Decision { excluded, descend }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: u32 = 0;

    #[test]
    fn standard_regeln_wie_windows_search() {
        for name in [".maps", ".git", "AppData", "Programme", "Program Files (x86)", "node_modules", "Temp", "$RECYCLE.BIN", "System Volume Information"] {
            assert!(default_excluded(name, D), "{name}");
        }
        for name in ["Extern", "Projekte", "01_Eingang", "Programmierung", "Templates", "Cache-Rechnung"] {
            assert!(!default_excluded(name, D), "{name}");
        }
        assert!(default_excluded("Ordner", attr::HIDDEN));
        assert!(default_excluded("Ordner", attr::SYSTEM));
        assert!(executable("VermCad.EXE") && executable("x.dll") && !executable("Plan.pdf") && !executable("exe"));
    }

    #[test]
    fn vermcad_cache_bleibt_draussen_projekte_drin() {
        let s = Scope::new(["Extern/Projekte".to_string()], [], false);
        let intern = s.dir("Intern", "Intern", D, false);
        assert_eq!(intern, Decision { excluded: false, descend: true });
        let prog = s.dir("Intern/Programme", "Programme", D, false);
        assert_eq!(prog, Decision { excluded: true, descend: false });
        // darunter alles ausgenommen, auch ohne eigenen Treffer
        assert!(s.dir("Intern/Programme/VermCad", "VermCad", D, true).excluded);
        assert!(!s.dir("Extern/Projekte", "Projekte", D, false).excluded);
    }

    #[test]
    fn rolle_wird_nie_wegen_ihres_namens_uebergangen() {
        let s = Scope::new(["Temp".to_string()], [], false);
        assert_eq!(s.dir("Temp", "Temp", D, false), Decision { excluded: false, descend: true });
        assert!(s.dir("Temp/.git", ".git", D, false).excluded, "eigene Treffer darin bleiben draußen");
        assert!(!s.dir("Temp/Plaene", "Plaene", D, false).excluded);
    }

    #[test]
    fn rolle_an_der_wurzel_hebt_den_ausschluss_darunter_nicht_auf() {
        let s = Scope::new([String::new(), "Extern/Projekte".to_string()], [], false);
        assert!(s.dir("Intern/Programme", "Programme", D, false).excluded);
        assert!(s.dir("Intern/Programme/VermCad", "VermCad", D, true).excluded);
    }

    #[test]
    fn einzeln_aufnehmen_und_ausnehmen() {
        let s = Scope::new(["Intern/Programme/VermCad/resource/.maps".to_string()], ["Extern/Alt".to_string()], true);
        // Weg zum aufgenommenen Ordner: ausgenommen, aber betreten
        assert_eq!(s.dir("Intern/Programme", "Programme", D, false), Decision { excluded: true, descend: true });
        assert_eq!(s.dir("Intern/Programme/Andere", "Andere", D, true), Decision { excluded: true, descend: false });
        assert_eq!(s.dir("intern/programme/vermcad/resource/.MAPS", ".maps", D, true), Decision { excluded: false, descend: true });
        assert!(!s.dir("Intern/Programme/VermCad/resource/.maps/12", "12", D, false).excluded);
        assert_eq!(s.dir("Extern/Alt", "Alt", D, false), Decision { excluded: true, descend: false });
        assert!(s.dir("Extern/Alt/2020", "2020", D, true).excluded);
        assert!(!s.dir("Extern/Altbau", "Altbau", D, false).excluded, "nur ganze Ordnernamen");
    }
}
