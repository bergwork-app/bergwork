//! Netz für Automationen (`bw.http`, docs/AUTOMATIONEN.md §1f): eine Anfrage, ohne Cookies, ohne Weiterleitungen
//! (eine Weiterleitung kommt als 3xx zurück; das Ziel prüft die Seite erneut gegen die Positivliste), Zeit- und
//! Größengrenze. Welche Hosts erlaubt sind, entscheidet die Seite (`net:<host>` im Manifest, domain/permissions.ts) –
//! hier nur die Form: http/https, keine Zugangsdaten in der Adresse.

use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::i18n::tr;

const TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BODY: u64 = 5 * 1024 * 1024;

#[derive(Deserialize)]
pub struct NetRequest {
    url: String,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: Vec<(String, String)>,
    #[serde(default)]
    body: Option<String>,
}

#[derive(Serialize)]
pub struct NetResponse {
    status: u16,
    headers: Vec<(String, String)>,
    /// Text (UTF-8) oder Base64, wenn `base64`
    body: String,
    base64: bool,
}

/// Adresse prüfen: nur http/https, keine Zugangsdaten
fn check_url(url: &str) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")).ok_or(tr("Nur http- und https-Adressen.", "Only http and https addresses."))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(tr("Ungültige Adresse.", "Invalid address.").into());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn net_fetch(request: NetRequest) -> Result<NetResponse, String> {
    check_url(&request.url)?;
    let agent: ureq::Agent = ureq::Agent::config_builder().max_redirects(0).http_status_as_error(false).timeout_global(Some(TIMEOUT)).build().into();
    let method = request.method.as_deref().unwrap_or("GET").to_ascii_uppercase();
    let mut builder = ureq::http::Request::builder().method(method.as_str()).uri(&request.url);
    for (name, value) in &request.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    let req = builder.body(request.body.unwrap_or_default().into_bytes()).map_err(|e| e.to_string())?;
    let mut res = agent.run(req).map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let headers = res.headers().iter().filter_map(|(k, v)| v.to_str().ok().map(|v| (k.as_str().to_owned(), v.to_owned()))).collect();
    let bytes = res.body_mut().with_config().limit(MAX_BODY).read_to_vec().map_err(|e| e.to_string())?;
    Ok(match String::from_utf8(bytes) {
        Ok(body) => NetResponse { status, headers, body, base64: false },
        Err(e) => NetResponse { status, headers, body: base64::engine::general_purpose::STANDARD.encode(e.into_bytes()), base64: true },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_http_ohne_zugangsdaten() {
        assert!(check_url("https://api.example.com/x?y=1").is_ok());
        assert!(check_url("http://kalk.local:8080/").is_ok());
        assert!(check_url("file:///etc/passwd").is_err());
        assert!(check_url("https://user:pw@example.com/").is_err());
        assert!(check_url("https:///pfad").is_err());
    }
}
