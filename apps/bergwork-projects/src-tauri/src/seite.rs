//! Nur die aktuelle Seite eines Fensters darf Befehle ausführen (#400) – **nur unter Android** ([`NUMMERN`]).
//!
//! Android erzeugt die Activity z. B. bei geänderten Asset-Pfaden neu; wry legt dann eine neue WebView an, die alte lief
//! (bis 0.1.100) unsichtbar weiter – mit demselben Fensternamen, also denselben Befehlen. Ihre überholte Warteschlange
//! (`durable_put`) überschrieb die geleerte der neuen Seite; nach dem nächsten Start gingen Aufträge doppelt hinaus. Am
//! Desktop gilt dasselbe für einen Aufruf, der beim Neuladen der Seite schon unterwegs ist und danach schreibt.
//!
//! Reihenfolge: Rust vergibt beim Ausliefern der App-Seite (`index.html`) eine fortlaufende Nummer und schreibt sie als
//! `<meta name="bergwork-seite">` in die Seite ([`mit_seitennummer`]); im selben Augenblick gilt sie als aktuelle Seite des
//! Fensters. Unabhängig von der Uhr und davon, welche Seite zuerst etwas aufruft: Eine ältere Seite löst eine jüngere nie
//! ab. Jeder Aufruf trägt die Nummer in der Kopfzeile [`KOPF`] (src/platform/seite.ts); [`pruefen`] weist kleinere
//! Nummern ab, [`Absender::noch_aktuell`] prüft schreibende Befehle kurz vor dem Schreiben noch einmal. Ohne Nummer
//! (Entwicklungsserver, andere Seiten, Tests) gibt es keine Sperre. Mehrere Fenster (Projekt-Tabs) haben je eigene Namen.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

/// Kopfzeile mit der Nummer der Seite
pub const KOPF: &str = "x-bergwork-seite";
/// Antwort an eine abgelöste Seite (src/platform/seite.ts erkennt sie)
pub const ABGELOEST: &str = "bergwork:seite-abgeloest";
/// Name des Meta-Eintrags in der ausgelieferten Seite
const META: &str = "bergwork-seite";

/// Nummern vergeben (und damit sperren) nur unter Android (Rückmeldung 22.12.2026). Dort ist der Fehler belegt (alte WebView
/// läuft nach dem Neuerzeugen der Activity weiter) und es gibt nur ein Fenster. **Am Desktop nicht wieder einschalten:**
/// WebKitGTK registriert das App-Protokoll `tauri://` nur einmal je Web-Kontext (tauri-runtime-wry `lib.rs` um Zeile 5188),
/// der Handler des Hauptfensters lieferte auch die Seiten der Projektfenster aus und vergab deren Nummer unter `main` –
/// das echte Hauptfenster galt als abgelöst und speicherte nichts mehr (f7095a598 unter Linux, Datenverlust). Eine Sperre,
/// die das Speichern abschalten kann, ist dort gefährlicher als der Fehler; doppeltes Senden fängt #401 ab.
/// Ohne Nummer gibt es keine Sperre, keine zweite Prüfung und keine Meldung „ohne Seitennummer“.
pub const NUMMERN: bool = cfg!(target_os = "android");
/// Schon das Übersetzen scheitert, falls jemand sie am Desktop einschaltet
#[cfg(not(target_os = "android"))]
const _: () = assert!(!NUMMERN, "Seitennummern nur unter Android (WebKitGTK, #400)");

#[derive(Debug, PartialEq, Eq)]
pub enum Urteil {
    /// Aktuelle Seite oder ohne Nummer
    Annehmen,
    /// Jüngere Seite meldet sich zuerst über einen Aufruf (ohne vorherige Auslieferung, z. B. Tests): ab jetzt aktuell
    Uebernommen,
    /// Ältere Seite: nichts ausführen
    Abweisen,
}

#[derive(Default)]
pub struct Seiten {
    /// je Fenster die Nummer der aktuellen Seite
    aktuell: HashMap<String, u64>,
    gemeldet: HashSet<(u64, String)>,
}

fn nummer(kennung: Option<&str>) -> Option<u64> {
    kennung.and_then(|k| k.trim().parse::<u64>().ok())
}

impl Seiten {
    /// Seite mit dieser Nummer wurde dem Fenster ausgeliefert: sie ist ab jetzt die aktuelle (nie zurück auf eine ältere)
    pub fn ausgeliefert(&mut self, fenster: &str, n: u64) {
        let a = self.aktuell.entry(fenster.to_string()).or_insert(n);
        *a = (*a).max(n);
    }

    pub fn pruefen(&mut self, fenster: &str, kennung: Option<&str>) -> Urteil {
        let Some(n) = nummer(kennung) else { return Urteil::Annehmen };
        match self.aktuell.get_mut(fenster) {
            None => {
                self.aktuell.insert(fenster.to_string(), n);
                Urteil::Annehmen
            }
            Some(a) if n == *a => Urteil::Annehmen,
            Some(a) if n > *a => {
                *a = n;
                Urteil::Uebernommen
            }
            Some(_) => Urteil::Abweisen,
        }
    }

    /// Für schreibende Befehle kurz vor dem Schreiben: ist die Seite noch die aktuelle? (übernimmt nichts)
    pub fn noch_aktuell(&self, fenster: &str, kennung: Option<&str>) -> bool {
        match (nummer(kennung), self.aktuell.get(fenster)) {
            (Some(n), Some(a)) => n >= *a,
            _ => true,
        }
    }

    /// Aufruf ohne Nummer aus einem Fenster, dem eine nummerierte Seite ausgeliefert wurde: eine Stelle umgeht den
    /// Aufrufweg der Seite (src/platform/seite.ts) – einmal je Befehl melden (Abnahme), angenommen wird er trotzdem
    pub fn ohne_nummer_melden(&mut self, fenster: &str, kennung: Option<&str>, befehl: &str) -> bool {
        nummer(kennung).is_none() && self.aktuell.contains_key(fenster) && self.erstmals(0, &format!("ohne:{befehl}"))
    }

    /// Je abgelöster Seite und Befehl nur eine Protokollzeile
    fn erstmals(&mut self, n: u64, befehl: &str) -> bool {
        if self.gemeldet.len() > 256 {
            self.gemeldet.clear();
        }
        self.gemeldet.insert((n, befehl.to_string()))
    }
}

static SEITEN: LazyLock<Mutex<Seiten>> = LazyLock::new(|| Mutex::new(Seiten::default()));
/// Fortlaufend je Prozess, für alle Fenster gemeinsam
static NAECHSTE: AtomicU64 = AtomicU64::new(1);

fn art(fenster: &str) -> &'static str {
    if fenster == "main" { "Hauptfenster" } else { "Nebenfenster" }
}

/// Ist das die App-Seite selbst? Nur `/` und `/index.html` (auch mit Abfrage): Tauri liefert `index.html` auch für fehlende
/// Dateien aus – eine solche Anfrage aus der Seite darf die sichtbare Seite nicht ablösen.
fn ist_app_seite(pfad: &str) -> bool {
    matches!(pfad.trim_end_matches('/'), "" | "/index.html" | "index.html")
}

/// Nummer als Meta-Eintrag direkt hinter `<head>` (kein Skript: die CSP bleibt unberührt)
fn mit_meta(html: &[u8], n: u64) -> Option<Vec<u8>> {
    let pos = html.windows(6).position(|w| w.eq_ignore_ascii_case(b"<head>"))? + 6;
    let meta = format!("<meta name=\"{META}\" content=\"{n}\">");
    let mut out = Vec::with_capacity(html.len() + meta.len());
    out.extend_from_slice(&html[..pos]);
    out.extend_from_slice(meta.as_bytes());
    out.extend_from_slice(&html[pos..]);
    Some(out)
}

/// Auslieferung einer Antwort an ein Fenster: App-Seite → neue Nummer, eingetragen und als aktuelle Seite vermerkt
fn ausliefern(nummern: bool, fenster: &str, pfad: &str, antwort: &mut tauri::http::Response<Cow<'static, [u8]>>) {
    if !nummern {
        return;
    }
    let html = antwort.headers().get(tauri::http::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("text/html"));
    if !html || !ist_app_seite(pfad) || !antwort.status().is_success() {
        return;
    }
    let n = NAECHSTE.fetch_add(1, Ordering::SeqCst);
    let Some(neu) = mit_meta(antwort.body(), n) else { return };
    *antwort.body_mut() = Cow::Owned(neu);
    if let Ok(mut s) = SEITEN.lock() {
        s.ausgeliefert(fenster, n);
    }
}

/// Fenster mit Seitennummer bauen (Hauptfenster in `setup`, Projekt-Tabs in src/fenster.rs)
/// (nur Android, siehe [`NUMMERN`]; am Desktop unverändert)
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn mit_seitennummer<'a, R: tauri::Runtime, M: tauri::Manager<R>>(builder: tauri::WebviewWindowBuilder<'a, R, M>, fenster: &str) -> tauri::WebviewWindowBuilder<'a, R, M> {
    if !NUMMERN {
        return builder;
    }
    let fenster = fenster.to_string();
    builder.on_web_resource_request(move |anfrage, antwort| ausliefern(NUMMERN, &fenster, anfrage.uri().path(), antwort))
}

/// Befehls-Handler (`generate_handler!`) mit vorgeschalteter Prüfung; der Handler muss hier als Argument stehen, damit
/// sein Aufruftyp feststeht (als Variable fehlte der erwartete Typ, E0282)
pub fn mit_pruefung<R: tauri::Runtime, F>(befehle: F) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    move |invoke| pruefen(invoke, &befehle)
}

/// Prüft einen Befehlsaufruf und gibt ihn sonst weiter; abgewiesene Aufrufe sind schon beantwortet
pub fn pruefen<R: tauri::Runtime>(invoke: tauri::ipc::Invoke<R>, weiter: impl FnOnce(tauri::ipc::Invoke<R>) -> bool) -> bool {
    let kennung = invoke.message.headers().get(KOPF).and_then(|v| v.to_str().ok()).map(str::to_string);
    let fenster = invoke.message.webview_ref().label().to_string();
    let (urteil, ohne) = SEITEN
        .lock()
        .map(|mut s| (s.pruefen(&fenster, kennung.as_deref()), s.ohne_nummer_melden(&fenster, kennung.as_deref(), invoke.message.command())))
        .unwrap_or((Urteil::Annehmen, false));
    if ohne {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        crate::applog::write("warn", &format!("[seite] Aufruf ohne Seitennummer im {}: {} (Stelle umgeht den Aufrufweg der Seite)", art(&fenster), invoke.message.command()));
    }
    match urteil {
        Urteil::Annehmen => weiter(invoke),
        Urteil::Uebernommen => {
            // i18n-ignore (Protokoll, nicht für Nutzer)
            crate::applog::write("info", &format!("[seite] jüngere Seite im {} meldet sich, die vorige ist abgelöst", art(&fenster)));
            weiter(invoke)
        }
        Urteil::Abweisen => {
            abgewiesen(&fenster, kennung.as_deref(), invoke.message.command());
            invoke.resolver.reject(ABGELOEST);
            true
        }
    }
}

fn abgewiesen(fenster: &str, kennung: Option<&str>, befehl: &str) {
    let melden = SEITEN.lock().map(|mut s| s.erstmals(nummer(kennung).unwrap_or(0), befehl)).unwrap_or(false);
    if melden {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        crate::applog::write("warn", &format!("[seite] Aufruf einer abgelösten Seite im {} abgewiesen: {befehl}", art(fenster)));
    }
}

/// Aufrufer eines Befehls (Fenster und Seitennummer) – für die zweite Prüfung kurz vor dem Schreiben
pub struct Absender {
    fenster: String,
    kennung: Option<String>,
    befehl: &'static str,
}

impl<'de, R: tauri::Runtime> tauri::ipc::CommandArg<'de, R> for Absender {
    fn from_command(command: tauri::ipc::CommandItem<'de, R>) -> Result<Self, tauri::ipc::InvokeError> {
        Ok(Self {
            fenster: command.message.webview_ref().label().to_string(),
            kennung: command.message.headers().get(KOPF).and_then(|v| v.to_str().ok()).map(str::to_string),
            befehl: command.name,
        })
    }
}

impl Absender {
    /// Darf noch geschrieben werden? Sonst `Err(ABGELOEST)` (protokolliert); zwischen der Prüfung beim Aufruf und dem
    /// Schreiben kann eine neue Seite ausgeliefert worden sein (Neuladen am Desktop, langsames Schreiben)
    pub fn noch_aktuell(&self) -> Result<(), String> {
        let ok = SEITEN.lock().map(|s| s.noch_aktuell(&self.fenster, self.kennung.as_deref())).unwrap_or(true);
        if ok {
            return Ok(());
        }
        abgewiesen(&self.fenster, self.kennung.as_deref(), self.befehl);
        Err(ABGELOEST.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn juengere_seite_loest_die_aeltere_ab() {
        let mut s = Seiten::default();
        s.ausgeliefert("main", 1);
        assert_eq!(s.pruefen("main", Some("1")), Urteil::Annehmen);
        s.ausgeliefert("main", 2);
        // Befund 0.1.100: die alte Seite schreibt nach dem Neuaufbau ihre Warteschlange zurück
        assert_eq!(s.pruefen("main", Some("1")), Urteil::Abweisen);
        assert_eq!(s.pruefen("main", Some("2")), Urteil::Annehmen);
        s.ausgeliefert("main", 3);
        assert_eq!(s.pruefen("main", Some("1")), Urteil::Abweisen);
        assert_eq!(s.pruefen("main", Some("2")), Urteil::Abweisen);
        assert_eq!(s.pruefen("main", Some("3")), Urteil::Annehmen);
    }

    #[test]
    fn aeltere_seite_mit_spaetem_ersten_aufruf_sperrt_die_juengere_nicht_aus() {
        // Neuaufbau mitten im Start: die alte Seite (1) hatte noch nichts aufgerufen; ihr erster Aufruf kommt nach dem der
        // neuen (2). Mit „zuletzt aufgetauchte Kennung gilt“ (erster Stand von #400) übernahm sie – Rotprobe.
        let mut s = Seiten::default();
        s.ausgeliefert("main", 1);
        s.ausgeliefert("main", 2);
        assert_eq!(s.pruefen("main", Some("2")), Urteil::Annehmen);
        assert_eq!(s.pruefen("main", Some("1")), Urteil::Abweisen);
        assert_eq!(s.pruefen("main", Some("2")), Urteil::Annehmen);
        // auch ganz ohne Auslieferung (Reihenfolge nur aus den Aufrufen): die ältere übernimmt nie
        let mut t = Seiten::default();
        assert_eq!(t.pruefen("main", Some("7")), Urteil::Annehmen);
        assert_eq!(t.pruefen("main", Some("6")), Urteil::Abweisen);
        assert_eq!(t.pruefen("main", Some("8")), Urteil::Uebernommen);
        assert_eq!(t.pruefen("main", Some("7")), Urteil::Abweisen);
    }

    #[test]
    fn auslieferung_geht_nie_zurueck() {
        let mut s = Seiten::default();
        s.ausgeliefert("main", 5);
        s.ausgeliefert("main", 4);
        assert_eq!(s.pruefen("main", Some("4")), Urteil::Abweisen);
        assert_eq!(s.pruefen("main", Some("5")), Urteil::Annehmen);
    }

    #[test]
    fn fenster_sperren_sich_nicht_gegenseitig() {
        let mut s = Seiten::default();
        s.ausgeliefert("main", 1);
        s.ausgeliefert("projekt-1", 2);
        s.ausgeliefert("projekt-2", 3);
        assert_eq!(s.pruefen("main", Some("1")), Urteil::Annehmen);
        assert_eq!(s.pruefen("projekt-1", Some("2")), Urteil::Annehmen);
        assert_eq!(s.pruefen("projekt-2", Some("3")), Urteil::Annehmen);
        assert!(s.noch_aktuell("main", Some("1")));
    }

    #[test]
    fn ohne_nummer_keine_sperre() {
        let mut s = Seiten::default();
        s.ausgeliefert("main", 3);
        assert_eq!(s.pruefen("main", None), Urteil::Annehmen);
        assert_eq!(s.pruefen("main", Some("")), Urteil::Annehmen);
        assert_eq!(s.pruefen("main", Some("kein-wert")), Urteil::Annehmen);
        assert!(s.noch_aktuell("main", None));
        assert!(s.noch_aktuell("anderes", Some("1")));
    }

    #[test]
    fn zweite_pruefung_vor_dem_schreiben() {
        // Desktop: Aufruf der Seite 1 ist angenommen und schreibt noch, da wird Seite 2 ausgeliefert (Neuladen)
        let mut s = Seiten::default();
        s.ausgeliefert("main", 1);
        assert_eq!(s.pruefen("main", Some("1")), Urteil::Annehmen);
        assert!(s.noch_aktuell("main", Some("1")));
        s.ausgeliefert("main", 2);
        assert!(!s.noch_aktuell("main", Some("1")));
        assert!(s.noch_aktuell("main", Some("2")));
    }

    #[test]
    fn aufruf_ohne_nummer_einmal_melden() {
        let mut s = Seiten::default();
        // Fenster ohne nummerierte Seite (Entwicklungsserver): nichts zu melden
        assert!(!s.ohne_nummer_melden("main", None, "state_load"));
        s.ausgeliefert("main", 1);
        assert!(s.ohne_nummer_melden("main", None, "state_load"));
        assert!(!s.ohne_nummer_melden("main", None, "state_load"));
        assert!(s.ohne_nummer_melden("main", None, "durable_put"));
        assert!(!s.ohne_nummer_melden("main", Some("1"), "app_info"));
        // angenommen wird er trotzdem
        assert_eq!(s.pruefen("main", None), Urteil::Annehmen);
    }

    #[test]
    fn nur_die_app_seite_zaehlt() {
        assert!(ist_app_seite("/"));
        assert!(ist_app_seite("/index.html"));
        assert!(ist_app_seite(""));
        assert!(!ist_app_seite("/assets/fehlt.js"));
        assert!(!ist_app_seite("/irgendwas"));
    }

    #[test]
    fn meta_hinter_head() {
        let html = b"<!doctype html><html lang=\"en\"><head><meta charset=\"UTF-8\"/></head><body></body></html>";
        let neu = String::from_utf8(mit_meta(html, 42).unwrap()).unwrap();
        assert!(neu.contains("<head><meta name=\"bergwork-seite\" content=\"42\"><meta charset"));
        assert!(mit_meta(b"<html><body></body></html>", 1).is_none());
    }

    #[test]
    fn auslieferung_traegt_nummer_ein_und_loest_ab() {
        let seite = br#"<!doctype html><html><head></head><body></body></html>"#;
        let antwort = |body: &'static [u8], typ: &str| tauri::http::Response::builder().header(tauri::http::header::CONTENT_TYPE, typ).body(Cow::Borrowed(body)).unwrap();
        let mut a = antwort(seite, "text/html");
        ausliefern(true, "test-auslieferung", "/", &mut a);
        let n1: u64 = String::from_utf8_lossy(a.body()).split("content=\"").nth(1).unwrap().split('"').next().unwrap().parse().unwrap();
        let mut b = antwort(seite, "text/html; charset=utf-8");
        ausliefern(true, "test-auslieferung", "/index.html", &mut b);
        let n2: u64 = String::from_utf8_lossy(b.body()).split("content=\"").nth(1).unwrap().split('"').next().unwrap().parse().unwrap();
        assert!(n2 > n1);
        // Ersatz-Auslieferung für eine fehlende Datei zählt nicht
        let mut c = antwort(seite, "text/html");
        ausliefern(true, "test-auslieferung", "/assets/fehlt.js", &mut c);
        assert!(!String::from_utf8_lossy(c.body()).contains("bergwork-seite"));
        let s = SEITEN.lock().unwrap();
        assert!(!s.noch_aktuell("test-auslieferung", Some(&n1.to_string())));
        assert!(s.noch_aktuell("test-auslieferung", Some(&n2.to_string())));
    }

    #[test]
    fn am_desktop_keine_nummer_und_nie_abgewiesen() {
        let seite = br#"<!doctype html><html><head></head><body></body></html>"#;
        let mut a = tauri::http::Response::builder().header(tauri::http::header::CONTENT_TYPE, "text/html").body(Cow::Borrowed(&seite[..])).unwrap();
        ausliefern(false, "test-desktop", "/", &mut a);
        assert!(!String::from_utf8_lossy(a.body()).contains("bergwork-seite"));
        let s = SEITEN.lock().unwrap();
        // nichts vermerkt: kein Fenster gilt als nummeriert
        assert!(s.noch_aktuell("test-desktop", None));
        assert!(!s.aktuell.contains_key("test-desktop"));
    }

    #[test]
    fn rotprobe_webkitgtk_projektfenster_ueber_den_handler_des_hauptfensters() {
        // f7095a598 unter Linux: WebKitGTK hat `tauri://` nur einmal je Web-Kontext, der Handler von `main` liefert auch
        // die Seite des Projektfensters aus und vergibt ihre Nummer unter `main`.
        let mut mit = Seiten::default();
        mit.ausgeliefert("main", 1); // Hauptfenster
        mit.ausgeliefert("main", 2); // Projektfenster, aber unter `main` vermerkt
        assert_eq!(mit.pruefen("main", Some("1")), Urteil::Abweisen, "so sperrte es das Hauptfenster aus");
        // am Desktop ohne Nummern: kein Aufruf trägt eine, nichts wird vermerkt, nichts abgewiesen
        let mut ohne = Seiten::default();
        for fenster in ["main", "projekt-1", "projekt-2", "main"] {
            assert_eq!(ohne.pruefen(fenster, None), Urteil::Annehmen);
            assert!(ohne.noch_aktuell(fenster, None));
            assert!(!ohne.ohne_nummer_melden(fenster, None, "state_save"));
        }
    }
}
