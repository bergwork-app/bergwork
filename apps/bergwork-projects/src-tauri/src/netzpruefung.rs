//! Netz und Uhr prüfen (#330, Fehlerkatalog #328 C1/C3/C4): Im Fenster heißt jede Störung nur `Failed to fetch` –
//! ob das Netz weg ist, ein Proxy bzw. eine Firewall Graph sperrt oder eine TLS-Prüfung das Zertifikat austauscht,
//! sieht man dort nicht, und den `Date`-Kopf der Graph-Antworten gibt die Webview nicht heraus (CORS).
//! Hier fragt die App selbst (ohne Anmeldung, nur `HEAD`) Graph und den Anmeldedienst an: erreichbar? sonst welche
//! Art Fehler (Namensauflösung, Verbindung, Zeit, Zertifikat, TLS, Proxy)? Dazu die Abweichung der Geräteuhr vom
//! `Date`-Kopf. Die Protokollzeilen schreibt die Oberfläche (platform/netz.ts).
//! Achtung: Dieser Weg nimmt den Proxy aus der Umgebung (`HTTPS_PROXY`), nicht die Windows-Einstellung der Webview.

use std::time::Duration;

use serde::Serialize;

const GRAPH: &str = "https://graph.microsoft.com/v1.0/$metadata";
const ANMELDUNG: &str = "https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration";

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Ziel {
    pub erreichbar: bool,
    pub status: Option<u16>,
    /// `dns` | `verbindung` | `zeit` | `zertifikat` | `tls` | `proxy` | `sonst`
    pub art: Option<String>,
    /// Gerät minus Microsoft, Sekunden (aus `Date`)
    pub uhr_s: Option<i64>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Pruefung {
    pub graph: Ziel,
    pub anmeldung: Ziel,
}

/// Art eines Verbindungsfehlers fürs Protokoll (ohne Adressen)
pub fn art(e: &ureq::Error) -> &'static str {
    match e {
        ureq::Error::HostNotFound => "dns",
        ureq::Error::Timeout(_) => "zeit",
        ureq::Error::ConnectProxyFailed(_) | ureq::Error::InvalidProxyUrl => "proxy",
        ureq::Error::Rustls(_) | ureq::Error::Tls(_) if e.to_string().to_ascii_lowercase().contains("certificate") => "zertifikat",
        ureq::Error::Rustls(_) | ureq::Error::Tls(_) => "tls",
        ureq::Error::ConnectionFailed => "verbindung",
        ureq::Error::Io(io) => match io.kind() {
            std::io::ErrorKind::TimedOut => "zeit",
            _ if io.to_string().to_ascii_lowercase().contains("certificate") => "zertifikat",
            _ => "verbindung",
        },
        _ => "sonst",
    }
}

/// `Wed, 17 Dec 2026 12:13:15 GMT` → Sekunden seit 1970
pub fn http_date(s: &str) -> Option<i64> {
    let parts: Vec<&str> = s.split_whitespace().collect();
    let [_, day, mon, year, time, _] = parts.as_slice() else { return None };
    let d: i64 = day.parse().ok()?;
    let m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].iter().position(|x| x == mon)? as i64 + 1;
    let y: i64 = year.parse().ok()?;
    let hms: Vec<i64> = time.split(':').map(str::parse).collect::<Result<_, _>>().ok()?;
    let [h, mi, se] = hms.as_slice() else { return None };
    // Howard Hinnant, days_from_civil
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + mi * 60 + se)
}

fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0))
}

fn pruefe(agent: &ureq::Agent, url: &str) -> Ziel {
    match agent.head(url).call() {
        Ok(res) => {
            let uhr_s = res.headers().get("date").and_then(|v| v.to_str().ok()).and_then(http_date).map(|server| now_s() - server);
            Ziel { erreichbar: true, status: Some(res.status().as_u16()), art: None, uhr_s }
        }
        Err(e) => Ziel { erreichbar: false, status: None, art: Some(art(&e).into()), uhr_s: None },
    }
}

#[tauri::command(async)]
pub fn netz_pruefen() -> Pruefung {
    let agent: ureq::Agent = ureq::Agent::config_builder().max_redirects(0).http_status_as_error(false).timeout_global(Some(Duration::from_secs(15))).build().into();
    Pruefung { graph: pruefe(&agent, GRAPH), anmeldung: pruefe(&agent, ANMELDUNG) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn liest_den_date_kopf() {
        assert_eq!(http_date("Thu, 01 Jan 1970 00:00:00 GMT"), Some(0));
        assert_eq!(http_date("Thu, 17 Dec 2026 12:13:15 GMT"), Some(1_797_509_595));
        assert_eq!(http_date("Sun, 29 Feb 2032 23:59:59 GMT"), Some(1_961_711_999));
        assert_eq!(http_date("kaputt"), None);
    }

    #[test]
    fn unterscheidet_fehlerarten() {
        assert_eq!(art(&ureq::Error::HostNotFound), "dns");
        assert_eq!(art(&ureq::Error::ConnectProxyFailed("407".into())), "proxy");
        assert_eq!(art(&ureq::Error::Tls("invalid peer certificate: UnknownIssuer")), "zertifikat");
        assert_eq!(art(&ureq::Error::Tls("handshake")), "tls");
        assert_eq!(art(&ureq::Error::Io(std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "x"))), "verbindung");
        assert_eq!(art(&ureq::Error::Io(std::io::Error::new(std::io::ErrorKind::TimedOut, "x"))), "zeit");
    }
}
