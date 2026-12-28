//! Ort-Register: welche physischen Ordner die App einliest und beobachtet.
//!
//! Die Seite meldet Ablage-Wurzeln nach **Rolle** an (Projektordner, Unternehmensablage, persönliche Ablage, Dieser PC,
//! später Downloads und Datei-Auslöser). Mehrere Rollen können denselben Ort meinen oder ineinander liegen: Seit 0.1.15
//! ist die Unternehmensablage ohne eigenen Ort die Hauptablage, die Projektordner liegen darin. Bis hierhin hatte jede
//! Rolle ihren eigenen Index-Baum, Dateiwächter und Volltext-Eintrag – derselbe Baum wurde zweimal eingelesen,
//! beobachtet und gelesen, und Änderungen landeten nur bei der tiefsten Rolle (die Unternehmensansicht veraltete).
//!
//! Hier wird jede Rolle auf einen **Ort** abgebildet (kanonische Identität: echter Pfad mit aufgelösten Verknüpfungen,
//! Junctions, `subst` und Netzlaufwerk-Buchstaben, auf Windows/macOS ohne Groß-/Kleinschreibung). Liegt eine Rolle in
//! oder auf einer anderen, teilt sie deren Ort und ist dort nur ein Unterordner (`prefix`). Index, Wächter und Volltext
//! arbeiten je Ort; Rollen sind Ansichten darüber. Ein Ort lebt, solange mindestens eine Rolle auf ihn zeigt
//! (Referenzzählung über [`Place::roles`]).
//!
//! Kanonisch aufgelöst wird nur, was lexikalisch nicht schon in einer anderen Rolle liegt (300 Projektordner unter
//! derselben Hauptablage: ein Systemaufruf statt 300, wichtig auf Netzlaufwerken).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Wie Pfade gelesen und verglichen werden (Tests prüfen Windows-Pfade auch unter Linux)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Style {
    /// `\` und `/` trennen, Laufwerksbuchstaben und UNC-Pfade (`\\server\freigabe`)
    pub windows: bool,
    /// Groß-/Kleinschreibung egal (Windows, macOS)
    pub fold: bool,
}

impl Style {
    pub const HOST: Style = Style { windows: cfg!(windows), fold: cfg!(any(windows, target_os = "macos")) };
}

/// Bestandteile eines absoluten Pfads (Anzeige-Schreibweise). Windows: `\\?\`-Vorsätze entfernt, UNC beginnt mit
/// `\\server`, sonst mit dem Laufwerk (`C:`).
fn parts(path: &str, style: Style) -> Vec<String> {
    if !style.windows {
        return path.split('/').filter(|s| !s.is_empty() && *s != ".").map(str::to_string).collect();
    }
    let p = path.replace('/', "\\");
    let p = if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = p.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        p
    };
    let unc = p.starts_with(r"\\");
    let mut out: Vec<String> = p.split('\\').filter(|s| !s.is_empty() && *s != ".").map(str::to_string).collect();
    if unc {
        if let Some(first) = out.first_mut() {
            *first = format!(r"\\{first}");
        }
    } else if let Some(first) = out.first_mut() {
        // Laufwerk einheitlich groß
        *first = first.to_uppercase();
    }
    out
}

fn fold_part(s: &str, style: Style) -> String {
    if style.fold {
        s.to_lowercase()
    } else {
        s.to_string()
    }
}

fn is_prefix(prefix: &[String], of: &[String], style: Style) -> bool {
    prefix.len() <= of.len() && prefix.iter().zip(of).all(|(a, b)| fold_part(a, style) == fold_part(b, style))
}

/// Echter Pfad: Verknüpfungen, Junctions, `subst` und Netzlaufwerke aufgelöst. Fehlt der Ordner (noch), wird der
/// nächste vorhandene Vorfahre aufgelöst und der Rest angehängt.
pub fn real_path(path: &Path) -> PathBuf {
    let mut missing = Vec::new();
    let mut cur = path.to_path_buf();
    loop {
        if let Ok(real) = std::fs::canonicalize(&cur) {
            return missing.iter().rev().fold(real, |acc: PathBuf, name: &std::ffi::OsString| acc.join(name));
        }
        match (cur.file_name().map(std::ffi::OsStr::to_os_string), cur.parent()) {
            (Some(name), Some(parent)) => {
                missing.push(name);
                cur = parent.to_path_buf();
            }
            _ => return path.to_path_buf(),
        }
    }
}

/// Ein physischer Ort: ein Index-Baum, ein Dateiwächter, ein Volltext-Bereich
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    /// Kanonische Identität (gefaltet), stabil für denselben Ordner unter jedem Namen
    pub key: String,
    /// Pfad für Zugriffe (wie die erste, äußerste Rolle ihn angemeldet hat)
    pub path: PathBuf,
    /// Rollen auf diesem Ort (mindestens eine)
    pub roles: Vec<String>,
}

/// Wo eine Rolle liegt
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleAt {
    pub place: String,
    /// Unterordner im Ort mit „/“ ("" = der Ort selbst)
    pub prefix: String,
    /// wie angemeldet
    pub path: PathBuf,
}

/// Antwort von `files_set_roots`
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct RolePlace {
    pub id: String,
    pub place: String,
    pub prefix: String,
}

#[derive(Debug, Clone, Default)]
pub struct Layout {
    places: Vec<Place>,
    roles: HashMap<String, RoleAt>,
    fold: bool,
}

impl Layout {
    /// Rollen dieses Rechners → Orte (echte Pfade, Schreibweise des Systems)
    pub fn of(roles: &[(String, PathBuf)]) -> Self {
        Self::with(roles, &real_path, Style::HOST)
    }

    /// Wie [`Layout::of`] mit eigener Auflösung (Tests: Netzlaufwerk ↔ UNC, Verknüpfung)
    pub fn with(roles: &[(String, PathBuf)], resolve: &dyn Fn(&Path) -> PathBuf, style: Style) -> Self {
        // 1. lexikalisch: äußerste Rollen zuerst, gleiche Länge nach ID (stabile Reihenfolge)
        let mut given: Vec<(&String, &PathBuf, Vec<String>)> = roles.iter().map(|(id, p)| (id, p, parts(&p.to_string_lossy(), style))).collect();
        given.sort_by(|a, b| a.2.len().cmp(&b.2.len()).then_with(|| a.0.cmp(b.0)));
        // 2. nur lexikalisch äußerste Rollen kanonisch auflösen, die anderen hängen an ihnen
        let mut tops: Vec<(Vec<String>, Vec<String>)> = Vec::new(); // (angemeldet, kanonisch)
        let mut canon: Vec<(&String, &PathBuf, Vec<String>)> = Vec::with_capacity(given.len());
        for (id, path, g) in given {
            let real = match tops.iter().find(|(tg, _)| is_prefix(tg, &g, style)) {
                Some((tg, tc)) => tc.iter().cloned().chain(g[tg.len()..].iter().cloned()).collect(),
                None => {
                    let c = parts(&resolve(path).to_string_lossy(), style);
                    tops.push((g, c.clone()));
                    c
                }
            };
            canon.push((id, path, real));
        }
        // 3. kanonisch gruppieren: liegt eine Rolle in oder auf einem Ort, teilt sie ihn
        canon.sort_by(|a, b| a.2.len().cmp(&b.2.len()).then_with(|| a.0.cmp(b.0)));
        let mut places: Vec<(Vec<String>, Place)> = Vec::new();
        let mut out = HashMap::new();
        for (id, path, c) in canon {
            let at = match places.iter_mut().find(|(pc, _)| is_prefix(pc, &c, style)) {
                Some((pc, place)) => {
                    place.roles.push(id.clone());
                    RoleAt { place: place.key.clone(), prefix: c[pc.len()..].join("/"), path: path.clone() }
                }
                None => {
                    let key = c.iter().map(|s| fold_part(s, style)).collect::<Vec<_>>().join("/");
                    let key = if style.windows { key } else { format!("/{key}") };
                    places.push((c, Place { key: key.clone(), path: path.clone(), roles: vec![id.clone()] }));
                    RoleAt { place: key, prefix: String::new(), path: path.clone() }
                }
            };
            out.insert(id.clone(), at);
        }
        Self { places: places.into_iter().map(|(_, p)| p).collect(), roles: out, fold: style.fold }
    }

    pub fn places(&self) -> &[Place] {
        &self.places
    }

    pub fn place(&self, key: &str) -> Option<&Place> {
        self.places.iter().find(|p| p.key == key)
    }

    pub fn role(&self, id: &str) -> Option<&RoleAt> {
        self.roles.get(id)
    }

    pub fn role_ids(&self) -> impl Iterator<Item = &String> {
        self.roles.keys()
    }

    /// Für die Seite: jede Rolle mit Ort und Unterordner (die Seite bildet daraus „Ordner zeigt auf innere Rolle“)
    pub fn role_places(&self) -> Vec<RolePlace> {
        let mut out: Vec<RolePlace> = self.roles.iter().map(|(id, r)| RolePlace { id: id.clone(), place: r.place.clone(), prefix: r.prefix.clone() }).collect();
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }

    /// Rollen eines Orts mit ihrem Unterordner
    pub fn roles_in<'a>(&'a self, key: &'a str) -> impl Iterator<Item = (&'a str, &'a str)> + 'a {
        self.place(key).into_iter().flat_map(move |p| p.roles.iter().filter_map(move |id| self.roles.get(id).map(|r| (id.as_str(), r.prefix.as_str()))))
    }

    /// Pfade ohne Groß-/Kleinschreibung vergleichen (Windows, macOS)
    pub fn folds(&self) -> bool {
        self.fold
    }

    /// `rel` (im Ort) relativ zu `prefix`: Some("") = der Unterordner selbst, None = liegt nicht darin
    pub fn strip<'a>(&self, rel: &'a str, prefix: &str) -> Option<&'a str> {
        strip(rel, prefix, self.fold)
    }
}

/// Siehe [`Layout::strip`]
pub fn strip<'a>(rel: &'a str, prefix: &str, fold: bool) -> Option<&'a str> {
    if prefix.is_empty() {
        return Some(rel);
    }
    let eq = |a: &str, b: &str| if fold { a.to_lowercase() == b.to_lowercase() } else { a == b };
    if rel.len() == prefix.len() {
        return eq(rel, prefix).then_some("");
    }
    let head = rel.get(..prefix.len())?;
    (rel.as_bytes().get(prefix.len()) == Some(&b'/') && eq(head, prefix)).then(|| &rel[prefix.len() + 1..])
}

/// Unterordner und relativer Pfad zusammen
pub fn join(prefix: &str, rel: &str) -> String {
    match (prefix.is_empty(), rel.trim_matches('/')) {
        (true, rel) => rel.to_string(),
        (false, "") => prefix.to_string(),
        (false, rel) => format!("{prefix}/{rel}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN: Style = Style { windows: true, fold: true };
    const LINUX: Style = Style { windows: false, fold: false };

    fn roles(list: &[(&str, &str)]) -> Vec<(String, PathBuf)> {
        list.iter().map(|(id, p)| ((*id).to_string(), PathBuf::from(p))).collect()
    }

    /// Netzlaufwerk Z: = \\server\ablage, Verknüpfung C:\Ablage → \\server\ablage\Projekte
    fn win_resolve(path: &Path) -> PathBuf {
        let s = path.to_string_lossy().to_string();
        let lower = s.to_lowercase();
        if let Some(rest) = lower.strip_prefix("z:") {
            return PathBuf::from(format!(r"\\?\UNC\server\ablage{}", &s[2..2 + rest.len()]));
        }
        if lower.starts_with(r"c:\ablage") {
            return PathBuf::from(format!(r"\\?\UNC\server\ablage\Projekte{}", &s[r"c:\ablage".len()..]));
        }
        PathBuf::from(s)
    }

    #[test]
    fn same_place_shares_one_place() {
        let l = Layout::with(&roles(&[("company", r"Z:\Projekte"), ("main", r"\\server\ablage\Projekte")]), &win_resolve, WIN);
        assert_eq!(l.places().len(), 1, "Laufwerksbuchstabe und UNC sind derselbe Ort");
        assert_eq!(l.role("company").unwrap().prefix, "");
        assert_eq!(l.role("main").unwrap().prefix, "");
        assert_eq!(l.places()[0].roles.len(), 2);
    }

    #[test]
    fn nested_roles_share_the_outer_place() {
        let l = Layout::with(
            &roles(&[("p1", r"Z:\Projekte\26-001 Neubau"), ("company", r"Z:\Projekte"), ("p2", r"\\SERVER\Ablage\projekte\26-002 Umbau\"), ("p3", r"C:\Ablage\26-003 Halle")]),
            &win_resolve,
            WIN,
        );
        assert_eq!(l.places().len(), 1);
        let place = &l.places()[0];
        assert_eq!(place.path, PathBuf::from(r"Z:\Projekte"), "Zugriff über die äußerste Rolle");
        assert_eq!(l.role("p1").unwrap().prefix, "26-001 Neubau");
        assert_eq!(l.role("p2").unwrap().prefix, "26-002 Umbau", "UNC, andere Schreibweise, Schrägstrich am Ende");
        assert_eq!(l.role("p3").unwrap().prefix, "26-003 Halle", "über eine Verknüpfung");
        assert_eq!(l.roles_in(&place.key).count(), 4);
    }

    #[test]
    fn overlapping_but_separate_places_stay_separate() {
        let l = Layout::with(&roles(&[("a", "/srv/ablage/Projekte"), ("b", "/srv/ablage/Projekte-alt"), ("c", "/srv/ablage/projekte/x")]), &|p| p.to_path_buf(), LINUX);
        assert_eq!(l.places().len(), 3, "Präfix im Namen ist kein Unterordner; Linux unterscheidet Groß/klein");
        let w = Layout::with(&roles(&[("a", r"C:\Ablage\Projekte"), ("c", r"c:\ablage\PROJEKTE\x")]), &|p| p.to_path_buf(), WIN);
        assert_eq!(w.places().len(), 1, "Windows: Groß-/Kleinschreibung egal");
        assert_eq!(w.role("c").unwrap().prefix, "x");
    }

    #[test]
    fn removing_the_outer_role_splits_the_place() {
        let all = roles(&[("company", "/a/Projekte"), ("p1", "/a/Projekte/P1"), ("p2", "/a/Projekte/P2")]);
        assert_eq!(Layout::with(&all, &|p| p.to_path_buf(), LINUX).places().len(), 1);
        let l = Layout::with(&all[1..], &|p| p.to_path_buf(), LINUX);
        assert_eq!(l.places().len(), 2, "ohne die Unternehmensablage hat jedes Projekt wieder seinen Ort");
        assert!(l.places().iter().all(|p| p.roles.len() == 1));
    }

    #[test]
    fn resolves_only_lexically_outer_roles() {
        use std::cell::Cell;
        let calls = Cell::new(0);
        let resolve = |p: &Path| {
            calls.set(calls.get() + 1);
            p.to_path_buf()
        };
        let mut list = vec![("company".to_string(), PathBuf::from("/a/Projekte"))];
        list.extend((0..300).map(|i| (format!("p{i}"), PathBuf::from(format!("/a/Projekte/P{i}")))));
        let l = Layout::with(&list, &resolve, LINUX);
        assert_eq!(calls.get(), 1, "300 Projektordner unter der Hauptablage: ein Systemaufruf");
        assert_eq!(l.places().len(), 1);
    }

    #[test]
    fn strips_and_joins() {
        assert_eq!(strip("P1/01", "P1", false), Some("01"));
        assert_eq!(strip("P1", "P1", false), Some(""));
        assert_eq!(strip("P10/01", "P1", false), None);
        assert_eq!(strip("p1/01", "P1", true), Some("01"));
        assert_eq!(strip("x", "", false), Some("x"));
        assert_eq!(join("P1", ""), "P1");
        assert_eq!(join("", "a/b"), "a/b");
        assert_eq!(join("P1", "a"), "P1/a");
    }

    #[test]
    fn real_path_resolves_missing_tails_and_symlinks() {
        let dir = std::env::temp_dir().join(format!("bergwork-places-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("echt/P1")).unwrap();
        let real = std::fs::canonicalize(dir.join("echt")).unwrap();
        assert_eq!(real_path(&dir.join("echt/fehlt/tiefer")), real.join("fehlt").join("tiefer"));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("echt"), dir.join("link")).unwrap();
            assert_eq!(real_path(&dir.join("link/P1")), real.join("P1"));
            let l = Layout::of(&roles(&[("company", &dir.join("echt").to_string_lossy()), ("p1", &dir.join("link/P1").to_string_lossy())]));
            assert_eq!(l.places().len(), 1, "Verknüpfung auf denselben Ort");
            assert_eq!(l.role("p1").unwrap().prefix, "P1");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
