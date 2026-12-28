//! Rückweg aus dem Browser nach der Anmeldung – austauschbar:
//! - Desktop: Loopback-Server auf http://localhost:<port> (127.0.0.1 und ::1), nimmt genau eine Antwort an.
//! - Mobil: Deep-Link (`msauth.app.bergwork.projects://auth?...`); die App reicht ihn mit [`deliver_redirect`] weiter.

// Handy: Loopback und Endseite bleiben ungenutzt (Rückweg per Deep-Link)
#![cfg_attr(mobile, allow(dead_code))]

use crate::i18n::{english, tr};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::oauth::{parse_query, AuthError};

pub trait RedirectReceiver: Send {
    fn redirect_uri(&self) -> String;
    /// Wartet auf die Antwort (Query-Parameter des Redirects)
    fn wait(self: Box<Self>, timeout: Duration) -> Result<HashMap<String, String>, AuthError>;
    /// Wie [`Self::wait`], endet aber auch, sobald `cancelled()` wahr ist („Abbrechen“ in der App oder eine neue
    /// Anmeldung) – Tab zu heißt sonst bis zu fünf Minuten gesperrt. Standard: nicht abbrechbar.
    fn wait_or_cancel(self: Box<Self>, timeout: Duration, cancelled: &dyn Fn() -> bool) -> Result<HashMap<String, String>, AuthError> {
        let _ = cancelled;
        self.wait(timeout)
    }
}

/// Fehler „abgebrochen“ (Knopf in der App bzw. neue Anmeldung)
pub fn cancelled_error() -> AuthError {
    AuthError::Cancelled(tr("Anmeldung abgebrochen", "Sign-in cancelled").into())
}

/// Rückweg, der sich merkt, ob aus dem Browser eine Antwort kam (Code, Fehler oder Zustimmung). Dann holt die App ihr
/// Fenster nach vorn (auth/commands.rs) – am Ende des Befehls, nicht je Schritt: beim persönlichen Konto öffnet der
/// Browser direkt den zweiten Schritt, der läge sonst hinter der App.
pub struct NoticeReturn {
    inner: Box<dyn RedirectReceiver>,
    returned: Arc<AtomicBool>,
}

impl NoticeReturn {
    pub fn new(inner: Box<dyn RedirectReceiver>, returned: Arc<AtomicBool>) -> Self {
        Self { inner, returned }
    }
}

impl RedirectReceiver for NoticeReturn {
    fn redirect_uri(&self) -> String {
        self.inner.redirect_uri()
    }

    fn wait(self: Box<Self>, timeout: Duration) -> Result<HashMap<String, String>, AuthError> {
        self.wait_or_cancel(timeout, &|| false)
    }

    fn wait_or_cancel(self: Box<Self>, timeout: Duration, cancelled: &dyn Fn() -> bool) -> Result<HashMap<String, String>, AuthError> {
        let r = self.inner.wait_or_cancel(timeout, cancelled);
        if r.is_ok() {
            self.returned.store(true, Ordering::Relaxed);
        }
        r
    }
}

// ---------------------------------------------------------------- Desktop: Loopback

pub struct Loopback {
    listeners: Vec<TcpListener>,
    port: u16,
    page_ok: Page,
    page_error: Page,
}

impl Loopback {
    pub fn bind(port: Option<u16>) -> Result<Self, AuthError> {
        let v4 = TcpListener::bind(("127.0.0.1", port.unwrap_or(0))).or_else(|_| TcpListener::bind(("127.0.0.1", 0))).map_err(|e| AuthError::Other(format!("Loopback-Port: {e}")))?;
        let port = v4.local_addr().map_err(|e| AuthError::Other(e.to_string()))?.port();
        let mut listeners = vec![v4];
        // „localhost“ kann im Browser auch zu ::1 aufgelöst werden
        if let Ok(v6) = TcpListener::bind(("::1", port)) {
            listeners.push(v6);
        }
        for l in &listeners {
            l.set_nonblocking(true).map_err(|e| AuthError::Other(e.to_string()))?;
        }
        Ok(Self { listeners, port, page_ok: Page::new(Outcome::SignedIn), page_error: Page::new(Outcome::BackToApp) })
    }

    fn answer(&self, stream: TcpStream) -> Option<HashMap<String, String>> {
        stream.set_nonblocking(false).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let mut reader = BufReader::new(stream.try_clone().ok()?);
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        // Rest des Kopfs lesen, damit der Browser die Antwort sicher bekommt
        let mut header = String::new();
        while reader.read_line(&mut header).ok()? > 2 {
            header.clear();
        }
        let target = line.split_whitespace().nth(1).unwrap_or("/");
        let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
        let params = parse_query(query);
        let relevant = params.contains_key("code") || params.contains_key("error") || params.contains_key("admin_consent");
        let mut stream = stream;
        if relevant {
            let page = if params.contains_key("error") { &self.page_error } else { &self.page_ok };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Security-Policy: {}\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                page.csp,
                page.html.len(),
                page.html
            );
        } else {
            let _ = write!(stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
        let _ = stream.flush();
        relevant.then_some(params)
    }
}

impl RedirectReceiver for Loopback {
    fn redirect_uri(&self) -> String {
        format!("http://localhost:{}", self.port)
    }

    fn wait(self: Box<Self>, timeout: Duration) -> Result<HashMap<String, String>, AuthError> {
        self.wait_or_cancel(timeout, &|| false)
    }

    fn wait_or_cancel(self: Box<Self>, timeout: Duration, cancelled: &dyn Fn() -> bool) -> Result<HashMap<String, String>, AuthError> {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if cancelled() {
                return Err(cancelled_error());
            }
            for l in &self.listeners {
                match l.accept() {
                    Ok((stream, _)) => {
                        if let Some(params) = self.answer(stream) {
                            return Ok(params);
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                    Err(e) => return Err(AuthError::Other(e.to_string())),
                }
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        Err(AuthError::Cancelled(tr("Zeit für die Anmeldung abgelaufen", "Sign-in timed out").into()))
    }
}

// ---------------------------------------------------------------- Endseite im Browser

/// App-Icon und Wortmarken-Schrift (Schliff) – eingebettet, die Seite lädt nichts von außen
const ICON_SVG: &str = include_str!("../../icons/icon.svg");
const WORDMARK_FONT: &[u8] = include_bytes!("../../../../../packages/ui-bergwork/schliff/fonts/LeagueSpartan-800.woff2");
/// Tab schließen, wenn der Browser es erlaubt (meist nur bei per Skript geöffneten Fenstern) – sonst bleibt die Seite
/// mit dem Knopf stehen
const CLOSE_SCRIPT: &str = "setTimeout(function(){try{window.close()}catch(e){}},900);";
/// Eigenes URL-Schema der Desktop-App (tauri.conf.json › plugins.deep-link.desktop, vom Installer eingetragen): öffnet
/// die App bzw. holt die laufende nach vorn (zweiter Start → Einzelinstanz → window_front)
pub const APP_LINK: &str = "bergwork-projects://open";

#[derive(Clone, Copy)]
enum Outcome {
    /// Code oder Zustimmung kam zurück – die App holt sich danach selbst nach vorn
    SignedIn,
    /// Fehler: Was zu tun ist (z. B. Link für die IT), weiß die App – nicht der Browser
    BackToApp,
}

/// Endseite nach dem Rückweg, dunkel in Schliff-Farben; CSP lässt nur die eigenen Inline-Teile zu (per Hash)
struct Page {
    html: String,
    csp: String,
}

impl Page {
    fn new(outcome: Outcome) -> Self {
        Self::build(outcome, english())
    }

    fn build(outcome: Outcome, en: bool) -> Self {
        let t = |de: &'static str, english: &'static str| if en { english } else { de };
        let (title, text, tone) = match outcome {
            Outcome::SignedIn => (t("Fertig", "Done"), None, "#4dab7a"),
            Outcome::BackToApp => (t("Weiter in berg:work Projects", "Continue in berg:work Projects"), Some(t("Dort steht, wie es weitergeht.", "It shows you what to do next.")), "#ca984d"),
        };
        let text = text.map(|p| format!("<p>{p}</p>")).unwrap_or_default();
        let open = t("Zurück zu berg:work", "Back to berg:work");
        let lang = if en { "en" } else { "de" };
        let style = format!(
            concat!(
                "@font-face{{font-family:\"League Spartan\";font-weight:800;src:url(data:font/woff2;base64,{font}) format(\"woff2\");font-display:block}}",
                "*{{box-sizing:border-box}}html{{color-scheme:dark}}",
                "body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:#151514;color:#e7e6e2;",
                "font:15px/1.5 \"Inter Variable\",Inter,ui-sans-serif,-apple-system,\"Segoe UI\",Helvetica,sans-serif;-webkit-font-smoothing:antialiased}}",
                "main{{width:100%;max-width:440px;padding:36px 32px 32px;background:#1d1c1b;border-radius:14px;",
                "box-shadow:0 0 0 1px rgba(244,243,240,.065),0 3px 6px rgba(10,10,9,.2),0 9px 24px rgba(10,10,9,.4)}}",
                ".brand{{display:flex;align-items:center;gap:14px;margin-bottom:32px;color:#f4f3f0}}.brand svg{{width:44px;height:44px;flex:none}}",
                ".word{{display:flex;align-items:baseline;gap:7px;min-width:0}}",
                ".word b{{padding-top:.085em;font-family:\"League Spartan\",sans-serif;font-weight:800;font-size:32px;letter-spacing:-.035em;line-height:1;font-synthesis:none}}.word i{{padding-inline:.03em;color:#e8413c;font-style:normal}}",
                ".word span{{font-size:16px;font-weight:500;line-height:1;color:#85837e}}",
                "h1{{display:flex;align-items:center;gap:10px;margin:0 0 6px;font-size:19px;font-weight:600;line-height:1.3;color:#f4f3f0}}",
                "h1 i{{width:8px;height:8px;border-radius:50%;background:{tone};flex:none}}p{{margin:0;color:#b2b0ab}}",
                // Hauptaktion in Tinte (Schliff `--app-ink` dunkel), Radius wie Knöpfe der App
                "a{{display:flex;align-items:center;justify-content:center;height:40px;margin-top:24px;padding:0 16px;border-radius:8px;",
                "background:#f4f3f0;color:#1d1c1b;font-size:14px;font-weight:500;text-decoration:none;outline:none}}",
                "a:hover{{background:#fff}}a:focus-visible{{box-shadow:0 0 0 1px #1d1c1b,0 0 0 3px rgba(126,163,224,.55)}}"
            ),
            font = STANDARD.encode(WORDMARK_FONT),
            tone = tone
        );
        let html = format!(
            "<!doctype html><html lang=\"{lang}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>berg:work Projects</title><style>{style}</style></head><body><main><div class=\"brand\">{ICON_SVG}<div class=\"word\"><b>berg<i>:</i>work</b><span>Projects</span></div></div><h1><i></i>{title}</h1>{text}<a href=\"{APP_LINK}\">{open}</a></main><script>{CLOSE_SCRIPT}</script></body></html>"
        );
        let csp = format!("default-src 'none'; style-src '{}'; font-src data:; script-src '{}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", csp_hash(&style), csp_hash(CLOSE_SCRIPT));
        Self { html, csp }
    }
}

fn csp_hash(inline: &str) -> String {
    format!("sha256-{}", STANDARD.encode(Sha256::digest(inline.as_bytes())))
}

// ---------------------------------------------------------------- Mobil: Deep-Link

#[cfg(any(mobile, test))]
pub use deep_link::{deliver_redirect, DeepLink};

/// Nur mobil gebraucht (Desktop: Loopback); in Tests auch auf dem Desktop
#[cfg(any(mobile, test))]
mod deep_link {
    use super::{cancelled_error, parse_query, tr, AuthError, RedirectReceiver};
    use std::collections::HashMap;
    use std::sync::mpsc::{channel, Receiver, Sender};
    use std::sync::Mutex;
    use std::time::Duration;

    static PENDING: Mutex<Option<Sender<String>>> = Mutex::new(None);

    pub struct DeepLink {
        uri: String,
        rx: Receiver<String>,
    }

    impl DeepLink {
        pub fn new(uri: &str) -> Self {
            let (tx, rx) = channel();
            *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
            Self { uri: uri.to_string(), rx }
        }
    }

    impl RedirectReceiver for DeepLink {
        fn redirect_uri(&self) -> String {
            self.uri.clone()
        }

        fn wait(self: Box<Self>, timeout: Duration) -> Result<HashMap<String, String>, AuthError> {
            self.wait_or_cancel(timeout, &|| false)
        }

        fn wait_or_cancel(self: Box<Self>, timeout: Duration, cancelled: &dyn Fn() -> bool) -> Result<HashMap<String, String>, AuthError> {
            let deadline = std::time::Instant::now() + timeout;
            loop {
                if cancelled() {
                    return Err(cancelled_error());
                }
                let left = deadline.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    return Err(AuthError::Cancelled(tr("Zeit für die Anmeldung abgelaufen", "Sign-in timed out").into()));
                }
                match self.rx.recv_timeout(left.min(Duration::from_millis(100))) {
                    Ok(url) => return Ok(parse_query(url.split_once('?').map(|(_, q)| q).unwrap_or(""))),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                    Err(_) => return Err(AuthError::Cancelled(tr("Zeit für die Anmeldung abgelaufen", "Sign-in timed out").into())),
                }
            }
        }
    }

    /// Vom Deep-Link-Handler der App aufrufen (mobil): `true`, wenn eine Anmeldung darauf gewartet hat
    pub fn deliver_redirect(url: &str) -> bool {
        let tx = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take();
        tx.map(|t| t.send(url.to_string()).is_ok()).unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn loopback_returns_the_redirect_and_ignores_favicon() {
        let rx = Box::new(Loopback::bind(None).unwrap());
        let uri = rx.redirect_uri();
        let port: u16 = uri.rsplit(':').next().unwrap().parse().unwrap();
        let client = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            let get = |path: &str| {
                let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
                write!(s, "GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
                let mut out = String::new();
                s.read_to_string(&mut out).unwrap();
                out
            };
            let fav = get("/favicon.ico");
            let ok = get("/?code=c%2B1&state=xyz");
            (fav, ok)
        });
        let params = rx.wait(Duration::from_secs(5)).unwrap();
        let (fav, ok) = client.join().unwrap();
        assert!(fav.starts_with("HTTP/1.1 404"));
        assert!(ok.contains("<h1><i></i>Fertig</h1>") || ok.contains("<h1><i></i>Done</h1>"));
        assert_eq!(params["code"], "c+1");
        assert_eq!(params["state"], "xyz");
    }

    #[test]
    fn error_page_sends_back_to_the_app_instead_of_retrying() {
        // echte Rückkehr von „Administratorgenehmigung erforderlich“: kein error_description, nur error_subcode=cancel
        let rx = Box::new(Loopback::bind(None).unwrap());
        let port: u16 = rx.redirect_uri().rsplit(':').next().unwrap().parse().unwrap();
        let client = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(s, "GET /?error=access_denied&error_subcode=cancel&state=s1 HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            out
        });
        let params = rx.wait(Duration::from_secs(5)).unwrap();
        let page = client.join().unwrap();
        assert_eq!(params["error_subcode"], "cancel");
        assert!(page.contains("berg:work Projects"));
        assert!(page.contains("Weiter in berg:work Projects") || page.contains("Continue in berg:work Projects"));
        assert!(page.contains(&format!("<a href=\"{APP_LINK}\">")));
        assert!(!page.contains("erneut versuchen") && !page.contains("try again"));
    }

    /// Inhalt zwischen `<tag>` und `</tag>`
    fn inline<'a>(html: &'a str, tag: &str) -> &'a str {
        let start = html.find(&format!("<{tag}>")).unwrap() + tag.len() + 2;
        let end = html[start..].find(&format!("</{tag}>")).unwrap();
        &html[start..start + end]
    }

    #[test]
    fn end_page_is_self_contained_and_csp_allows_only_its_own_parts() {
        for outcome in [Outcome::SignedIn, Outcome::BackToApp] {
            for en in [false, true] {
                let page = Page::build(outcome, en);
                // nichts von außen: keine Bilder, Skripte oder Schriften per Adresse, als Link nur der Knopf zur App
                assert!(!page.html.contains("src=") && !page.html.contains("url(http"));
                assert_eq!(page.html.matches("href=").count(), 1);
                assert!(page.html.contains(&format!("<a href=\"{APP_LINK}\">")));
                assert!(page.html.contains("<svg") && page.html.contains("data:font/woff2;base64,"));
                assert!(page.html.contains("berg<i>:</i>work</b><span>Projects"));
                assert!(page.csp.starts_with("default-src 'none'"));
                assert!(page.csp.contains(&csp_hash(inline(&page.html, "style"))));
                assert!(page.csp.contains(&csp_hash(inline(&page.html, "script"))));
                assert!(inline(&page.html, "script").contains("window.close()"));
            }
        }
        assert!(Page::build(Outcome::SignedIn, false).html.contains("<h1><i></i>Fertig</h1><a href=\"bergwork-projects://open\">Zurück zu berg:work</a>"));
        assert!(Page::build(Outcome::SignedIn, true).html.contains("lang=\"en\""));
        assert!(Page::build(Outcome::BackToApp, true).html.contains("Continue in berg:work Projects</h1><p>It shows you what to do next.</p><a href=\"bergwork-projects://open\">Back to berg:work</a>"));
    }

    /// Endseiten zum Ansehen schreiben (HTML und CSP-Kopf je Seite): `BERGWORK_PAGE_DIR=… cargo test write_end_pages -- --ignored`
    #[test]
    #[ignore]
    fn write_end_pages() {
        let dir = std::path::PathBuf::from(std::env::var_os("BERGWORK_PAGE_DIR").expect("BERGWORK_PAGE_DIR"));
        std::fs::create_dir_all(&dir).unwrap();
        for (outcome, name) in [(Outcome::SignedIn, "erfolg"), (Outcome::BackToApp, "fehler")] {
            for (en, lang) in [(false, "de"), (true, "en")] {
                let page = Page::build(outcome, en);
                std::fs::write(dir.join(format!("{name}-{lang}.html")), page.html).unwrap();
                std::fs::write(dir.join(format!("{name}-{lang}.csp")), page.csp).unwrap();
            }
        }
    }

    #[test]
    fn loopback_sends_csp_and_no_page_for_other_requests() {
        let rx = Box::new(Loopback::bind(None).unwrap());
        let port: u16 = rx.redirect_uri().rsplit(':').next().unwrap().parse().unwrap();
        let client = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            let get = |path: &str| {
                let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
                write!(s, "GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
                let mut out = String::new();
                s.read_to_string(&mut out).unwrap();
                out
            };
            (get("/favicon.ico"), get("/?admin_consent=True&tenant=t&state=s"))
        });
        rx.wait(Duration::from_secs(5)).unwrap();
        let (fav, ok) = client.join().unwrap();
        assert!(fav.ends_with("\r\n\r\n"), "404 ohne Seite");
        assert!(ok.contains("\r\nContent-Security-Policy: default-src 'none';"));
        assert!(ok.contains("\r\nReferrer-Policy: no-referrer\r\n"));
    }

    /// Rückweg mit fester Antwort (`None` = abgelaufen)
    struct Fixed(Option<&'static str>);

    impl RedirectReceiver for Fixed {
        fn redirect_uri(&self) -> String {
            "fixed://auth".into()
        }

        fn wait(self: Box<Self>, _: Duration) -> Result<HashMap<String, String>, AuthError> {
            self.0.map(parse_query).ok_or(AuthError::Cancelled("abgelaufen".into()))
        }
    }

    #[test]
    fn notice_return_marks_only_an_answer_from_the_browser() {
        let returned = Arc::new(AtomicBool::new(false));
        let timed_out = Box::new(NoticeReturn::new(Box::new(Fixed(None)), Arc::clone(&returned)));
        assert!(timed_out.wait(Duration::ZERO).is_err());
        assert!(!returned.load(Ordering::Relaxed), "abgelaufen: nichts nach vorn holen");
        let rx = Box::new(NoticeReturn::new(Box::new(Fixed(Some("error=access_denied&state=s"))), Arc::clone(&returned)));
        assert_eq!(rx.redirect_uri(), "fixed://auth");
        assert_eq!(rx.wait(Duration::ZERO).unwrap()["error"], "access_denied");
        assert!(returned.load(Ordering::Relaxed), "auch nach einem Fehler zurück zur App");
    }

    #[test]
    fn loopback_wait_ends_when_cancelled() {
        // Tab zu: ohne Abbrechen bis zu 5 Minuten gesperrt (Prüfung 20.11.2026, Befund 9)
        let rx = Box::new(Loopback::bind(None).unwrap());
        let started = Instant::now();
        let flag = AtomicBool::new(false);
        let setter = std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(150));
                flag.store(true, Ordering::Relaxed);
            });
            rx.wait_or_cancel(Duration::from_secs(30), &|| flag.load(Ordering::Relaxed))
        });
        assert!(matches!(setter, Err(AuthError::Cancelled(_))), "{setter:?}");
        assert!(started.elapsed() < Duration::from_secs(5));
        // durch NoticeReturn hindurch, ohne „nach vorn holen“
        let returned = Arc::new(AtomicBool::new(false));
        let rx = Box::new(NoticeReturn::new(Box::new(Loopback::bind(None).unwrap()), Arc::clone(&returned)));
        assert!(rx.wait_or_cancel(Duration::from_secs(30), &|| true).is_err());
        assert!(!returned.load(Ordering::Relaxed));
    }

    #[test]
    fn deep_link_is_delivered() {
        let rx = Box::new(DeepLink::new("msauth.test://auth"));
        assert!(deliver_redirect("msauth.test://auth?code=abc&state=s"));
        assert!(!deliver_redirect("msauth.test://auth?code=zweimal"));
        assert_eq!(rx.wait(Duration::from_secs(1)).unwrap()["code"], "abc");
    }
}
