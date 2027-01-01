//! stdio-Brücke für MCP-Clients, die Server als Prozess starten (Claude Desktop u. a.):
//! `bergwork-projects --mcp-stdio` liest JSON-RPC-Zeilen von stdin, schickt jede als POST an `/mcp` der laufenden
//! App und schreibt die Antwort als Zeile nach stdout. Kein zweites Fenster, keine eigene Logik.
//!
//! Adresse: `BERGWORK_API_URL`, sonst Port aus `api.json` im App-Datenordner (`BERGWORK_DATA_DIR`), sonst Standard.
//! Token: `BERGWORK_TOKEN`, sonst aus dem Schlüsselbund, sonst Freigabe in der App (`/api/v1/pair`, Name aus
//! `BERGWORK_CLIENT_NAME`) – das erhaltene Token landet im Schlüsselbund des Betriebssystems.

use crate::i18n::tr;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};

use super::{load_settings, PAIR_TIMEOUT, REQUEST_TIMEOUT};

const KEYRING_SERVICE: &str = "app.bergwork.projects.api";

pub(crate) fn data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("BERGWORK_DATA_DIR") {
        return Some(PathBuf::from(dir));
    }
    let id = "app.bergwork.projects";
    #[cfg(windows)]
    return std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(id));
    #[cfg(target_os = "macos")]
    return std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support").join(id));
    #[cfg(not(any(windows, target_os = "macos")))]
    return std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share"))).map(|d| d.join(id));
}

fn base_url() -> String {
    if let Ok(url) = std::env::var("BERGWORK_API_URL") {
        return url.trim_end_matches('/').to_string();
    }
    let port = data_dir().map(|d| load_settings(&d).port).unwrap_or(super::DEFAULT_PORT);
    format!("http://127.0.0.1:{port}")
}

/// Kopfzeilenwert nach MCP 2026-07-28 (nicht-ASCII bzw. Rand-Leerzeichen → Base64-Marke)
pub fn header_value(value: &str) -> String {
    let plain = value.bytes().all(|b| (0x20..=0x7e).contains(&b)) && value.trim() == value && !(value.starts_with("=?base64?") && value.ends_with("?="));
    if plain {
        value.to_string()
    } else {
        format!("=?base64?{}?=", base64::engine::general_purpose::STANDARD.encode(value.as_bytes()))
    }
}

/// Kopfzeilen, die Streamable HTTP für diese Nachricht verlangt
pub fn mcp_headers(message: &Value, legacy_version: Option<&str>) -> Vec<(String, String)> {
    let mut out = vec![("Accept".to_string(), "application/json, text/event-stream".to_string())];
    let modern = message.pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion").and_then(Value::as_str);
    if let Some(version) = modern.or(legacy_version) {
        out.push(("MCP-Protocol-Version".into(), version.to_string()));
    }
    if let Some(method) = message.get("method").and_then(Value::as_str) {
        out.push(("Mcp-Method".into(), header_value(method)));
        if matches!(method, "tools/call" | "resources/read" | "prompts/get") {
            if let Some(name) = message.pointer("/params/name").or_else(|| message.pointer("/params/uri")).and_then(Value::as_str) {
                out.push(("Mcp-Name".into(), header_value(name)));
            }
        }
    }
    out
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder().http_status_as_error(false).timeout_global(Some(timeout)).build().into()
}

// Schlüsselbund des Betriebssystems (wie das Microsoft-Refresh-Token); mobil gibt es keine Brücke
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn keyring_entry() -> Option<keyring::Entry> {
    let user = std::env::var("BERGWORK_CLIENT_NAME").unwrap_or_else(|_| "mcp-stdio".into());
    keyring::Entry::new(KEYRING_SERVICE, &user).ok()
}

/// „KI-Assistent verbinden“ (connect.rs): das Token eines Zugangs unter dem Namen ablegen, den die Brücke über
/// `BERGWORK_CLIENT_NAME` liest – so steht in keiner Konfigurationsdatei ein Token.
pub fn keyring_store(name: &str, token: &str) -> Result<(), String> {
    // wie die Anmeldung (auth/store.rs): auch die nächste Version der App darf den Eintrag lesen
    #[cfg(target_os = "macos")]
    if bergwork_mac::keychain::add(KEYRING_SERVICE, name, token)? {
        return Ok(());
    }
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    return keyring::Entry::new(KEYRING_SERVICE, name).map_err(|e| e.to_string())?.set_password(token).map_err(|e| e.to_string());
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (name, token);
        Err(tr("kein Schlüsselbund", "no keychain").into())
    }
}

pub fn keyring_forget(name: &str) {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if let Ok(e) = keyring::Entry::new(KEYRING_SERVICE, name) {
        let _ = e.delete_credential();
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    let _ = name;
}

fn keyring_get() -> Option<String> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    return keyring_entry().and_then(|e| e.get_password().ok());
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    None
}

fn keyring_set(token: &str) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    return keyring_entry().ok_or(tr("kein Schlüsselbund", "no keychain"))?.set_password(token).map_err(|e| e.to_string());
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = token;
        Err(tr("kein Schlüsselbund", "no keychain").into())
    }
}

fn keyring_delete() {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if let Some(e) = keyring_entry() {
        let _ = e.delete_credential();
    }
}

fn pair(base: &str) -> Result<String, String> {
    let name = std::env::var("BERGWORK_CLIENT_NAME").unwrap_or_else(|_| "MCP-Client (stdio)".into());
    eprintln!("{}", trf!("berg:work Projects: Bitte den Zugriff für „{name}“ in der App freigeben …", "berg:work Projects: Please approve access for “{name}” in the app …"));
    let mut res = agent(PAIR_TIMEOUT + Duration::from_secs(5))
        .post(format!("{base}/api/v1/pair"))
        .header("Content-Type", "application/json")
        .send(json!({ "name": name, "scopes": ["read", "write"] }).to_string())
        .map_err(|e| trf!("App nicht erreichbar ({base}): {e}", "App not reachable ({base}): {e}"))?;
    let status = res.status().as_u16();
    let body: Value = res.body_mut().read_to_string().ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    if status != 200 {
        return Err(body.get("error").and_then(Value::as_str).unwrap_or(tr("Freigabe fehlgeschlagen", "Approval failed")).to_string());
    }
    let token = body.get("token").and_then(Value::as_str).ok_or(tr("Antwort ohne Token", "Response without token"))?.to_string();
    if std::env::var_os("BERGWORK_NO_KEYRING").is_none() {
        if let Err(e) = keyring_set(&token) {
            eprintln!("{}", trf!("berg:work Projects: Token nicht im Schlüsselbund gespeichert ({e}); beim nächsten Start erneut freigeben.", "berg:work Projects: Token not saved in the keychain ({e}); approve again on next start."));
        }
    }
    Ok(token)
}

fn token(base: &str) -> Result<(String, bool), String> {
    if let Ok(t) = std::env::var("BERGWORK_TOKEN") {
        if !t.trim().is_empty() {
            return Ok((t.trim().to_string(), false));
        }
    }
    if let Some(t) = keyring_get().filter(|_| std::env::var_os("BERGWORK_NO_KEYRING").is_none()) {
        return Ok((t, true));
    }
    pair(base).map(|t| (t, true))
}

fn rpc_error(id: &Value, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } })
}

/// SSE-Antwort (falls ein Server so antwortet): letzte `data:`-Zeile ist die Antwort
fn from_sse(text: &str) -> Vec<String> {
    text.lines().filter_map(|l| l.strip_prefix("data:")).map(|d| d.trim().to_string()).filter(|d| !d.is_empty()).collect()
}

/// Läuft, bis stdin endet. Rückgabe: Exit-Code
pub fn run_stdio() -> i32 {
    let base = base_url();
    let (mut token, mut from_keyring) = match token(&base) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("berg:work Projects: {e}");
            (String::new(), false)
        }
    };
    let http = agent(REQUEST_TIMEOUT + Duration::from_secs(5));
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let mut legacy_version: Option<String> = None;
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => {
                let _ = writeln!(stdout, "{}", json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } }));
                let _ = stdout.flush();
                continue;
            }
        };
        let id = message.get("id").cloned();
        let mut attempt = 0;
        let out: Vec<String> = loop {
            attempt += 1;
            let mut req = http.post(format!("{base}/mcp")).header("Content-Type", "application/json").header("Authorization", &format!("Bearer {token}"));
            for (k, v) in mcp_headers(&message, legacy_version.as_deref()) {
                req = req.header(k, v);
            }
            match req.send(line.as_str()) {
                Ok(mut res) => {
                    let status = res.status().as_u16();
                    let sse = res.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|c| c.starts_with("text/event-stream"));
                    let text = res.body_mut().read_to_string().unwrap_or_default();
                    // Token widerrufen: einmal neu freigeben lassen
                    if status == 401 && from_keyring && attempt == 1 {
                        keyring_delete();
                        match pair(&base) {
                            Ok(t) => {
                                token = t;
                                from_keyring = true;
                                continue;
                            }
                            Err(e) => break id.as_ref().map(|id| vec![rpc_error(id, &e).to_string()]).unwrap_or_default(),
                        }
                    }
                    if status == 202 || text.trim().is_empty() {
                        break id.as_ref().filter(|_| status >= 400).map(|id| vec![rpc_error(id, &format!("HTTP {status}")).to_string()]).unwrap_or_default();
                    }
                    let lines = if sse { from_sse(&text) } else { vec![text.trim().to_string()] };
                    // Keine JSON-RPC-Antwort (z. B. 401/503 der App) → als Fehler zur Anfrage
                    let lines: Vec<String> = lines
                        .into_iter()
                        .map(|l| match serde_json::from_str::<Value>(&l) {
                            Ok(v) if v.get("jsonrpc").is_some() => l,
                            Ok(v) => id.as_ref().map_or(l.clone(), |id| rpc_error(id, v.get("error").and_then(Value::as_str).unwrap_or(&l)).to_string()),
                            Err(_) => id.as_ref().map_or(String::new(), |id| rpc_error(id, &l).to_string()),
                        })
                        .filter(|l| !l.is_empty())
                        .collect();
                    break lines;
                }
                Err(e) => break id.as_ref().map(|id| vec![rpc_error(id, &trf!("berg:work Projects läuft nicht oder die Schnittstelle ist aus ({e}).", "berg:work Projects isn't running or the interface is off ({e}).")).to_string()]).unwrap_or_default(),
            }
        };
        for l in out {
            // Ausgehandelte Version älterer Clients merken (für MCP-Protocol-Version)
            if message.get("method").and_then(Value::as_str) == Some("initialize") {
                if let Some(v) = serde_json::from_str::<Value>(&l).ok().and_then(|v| v.pointer("/result/protocolVersion").and_then(Value::as_str).map(str::to_string)) {
                    legacy_version = Some(v);
                }
            }
            let _ = writeln!(stdout, "{l}");
        }
        let _ = stdout.flush();
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_header_values() {
        assert_eq!(header_value("task_create"), "task_create");
        assert_eq!(header_value("bergwork://project/p-sonnenhain"), "bergwork://project/p-sonnenhain");
        assert_eq!(header_value("Mühle"), "=?base64?TcO8aGxl?=");
        assert_eq!(header_value(" x "), "=?base64?IHgg?=");
    }

    #[test]
    fn builds_streamable_http_headers() {
        let modern = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "task_create", "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } });
        let h = mcp_headers(&modern, None);
        assert!(h.contains(&("MCP-Protocol-Version".into(), "2026-07-28".into())));
        assert!(h.contains(&("Mcp-Method".into(), "tools/call".into())));
        assert!(h.contains(&("Mcp-Name".into(), "task_create".into())));
        let legacy = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });
        let h = mcp_headers(&legacy, Some("2025-06-18"));
        assert!(h.contains(&("MCP-Protocol-Version".into(), "2025-06-18".into())));
        assert!(!h.iter().any(|(k, _)| k == "Mcp-Name"));
    }

    #[test]
    fn reads_sse_payloads() {
        assert_eq!(from_sse("event: message\ndata: {\"a\":1}\n\n"), vec!["{\"a\":1}".to_string()]);
    }
}
