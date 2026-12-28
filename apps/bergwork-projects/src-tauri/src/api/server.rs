//! HTTP-Server der lokalen Schnittstelle (tiny_http, ein Thread je Anfrage). Nur 127.0.0.1; prüft `Host` und
//! `Origin` (Schutz gegen DNS-Rebinding: fremde Webseiten im Browser kommen nicht durch), Token je Client.
//!
//! - `GET  /api/v1/health`  ohne Token (Erreichbarkeit, Version)
//! - `POST /api/v1/pair`    ohne Token: Freigabe-Dialog in der App, liefert bei Zustimmung ein Token
//! - `*    /api/v1/…`       REST (Frontend)
//! - `POST /mcp`            MCP Streamable HTTP (Frontend); GET/DELETE → 405

use crate::i18n::tr;
use std::collections::HashMap;
use std::io::Read;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Instant;

use serde_json::{json, Value};
use tiny_http::{Header, Method, Request, Response, Server};

use super::{now_iso, Forward, Inner, LogEntry, Reply, Scope};

const MAX_BODY: u64 = 4 * 1024 * 1024;
/// Kopfzeilen, die das Frontend braucht (MCP-Validierung, Inhaltstyp)
const FORWARDED: &[&str] = &["mcp-protocol-version", "mcp-method", "mcp-name", "accept", "content-type", "mcp-session-id"];

pub(crate) struct Running {
    pub port: u16,
    server: Arc<Server>,
    thread: Option<JoinHandle<()>>,
}

impl Running {
    pub fn stop(mut self) {
        self.server.unblock();
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

pub(crate) fn start(inner: Arc<Inner>, port: u16) -> Result<Running, String> {
    let server = Server::http(("127.0.0.1", port)).map_err(|e| trf!("Port {port} nicht verfügbar: {e}", "Port {port} not available: {e}"))?;
    let port = server.server_addr().to_ip().map_or(port, |a| a.port());
    let server = Arc::new(server);
    let thread = {
        let server = Arc::clone(&server);
        std::thread::Builder::new()
            .name("bergwork-api".into())
            .spawn(move || {
                for request in server.incoming_requests() {
                    let inner = Arc::clone(&inner);
                    let _ = std::thread::Builder::new().name("bergwork-api-req".into()).spawn(move || handle(&inner, request, port));
                }
            })
            .map_err(|e| e.to_string())?
    };
    Ok(Running { port, server, thread: Some(thread) })
}

fn header(request: &Request, name: &str) -> Option<String> {
    request.headers().iter().find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|h| h.value.as_str().to_string())
}

/// `Host` muss die eigene Loopback-Adresse sein (DNS-Rebinding)
pub(crate) fn host_ok(host: Option<&str>, port: u16) -> bool {
    let Some(host) = host else { return true };
    let host = host.trim().to_ascii_lowercase();
    ["127.0.0.1", "localhost", "[::1]"].iter().any(|h| host == *h || host == format!("{h}:{port}"))
}

/// `Origin` fehlt (Skripte, Agenten) oder ist die eigene Adresse; sonst eine Webseite im Browser → verboten
pub(crate) fn origin_ok(origin: Option<&str>, port: u16) -> bool {
    let Some(origin) = origin else { return true };
    let origin = origin.trim().to_ascii_lowercase();
    ["127.0.0.1", "localhost", "[::1]"].iter().any(|h| origin == format!("http://{h}:{port}"))
}

fn respond(request: Request, reply: &Reply, extra: &[(&str, &str)]) {
    let mut response = Response::from_data(reply.body.as_bytes().to_vec()).with_status_code(reply.status);
    if !reply.body.is_empty() {
        let ct = reply.content_type.as_deref().unwrap_or("application/json");
        if let Ok(h) = Header::from_bytes("Content-Type", ct) {
            response.add_header(h);
        }
    }
    for (k, v) in [("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")].iter().chain(extra) {
        if let Ok(h) = Header::from_bytes(*k, *v) {
            response.add_header(h);
        }
    }
    let _ = request.respond(response);
}

/// Was im Protokoll steht: REST-Pfad bzw. MCP-Methode und Werkzeug/Ressource
fn target_of(kind: &str, path: &str, body: &str) -> String {
    if kind != "mcp" {
        return path.to_string();
    }
    let Ok(v) = serde_json::from_str::<Value>(body) else { return "mcp".into() };
    let method = v.get("method").and_then(Value::as_str).unwrap_or("?");
    let name = v.pointer("/params/name").or_else(|| v.pointer("/params/uri")).and_then(Value::as_str);
    name.map_or_else(|| method.to_string(), |n| format!("{method} {n}"))
}

fn handle(inner: &Inner, mut request: Request, port: u16) {
    let started = Instant::now();
    let method = request.method().clone();
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').map_or((url.as_str(), ""), |(p, q)| (p, q));
    let (path, query) = (path.to_string(), query.to_string());

    if !host_ok(header(&request, "host").as_deref(), port) || !origin_ok(header(&request, "origin").as_deref(), port) {
        return respond(request, &Reply::error(403, tr("Nur lokale Programme dürfen zugreifen.", "Only local programs may connect.")), &[]);
    }
    // Keine CORS-Antworten: Browser-Seiten bekommen nie Zugriff
    if method == Method::Options {
        return respond(request, &Reply { status: 403, content_type: None, body: String::new() }, &[]);
    }

    let mut body = String::new();
    if request.as_reader().take(MAX_BODY + 1).read_to_string(&mut body).is_err() {
        return respond(request, &Reply::error(400, tr("Inhalt ist kein UTF-8.", "Content isn't UTF-8.")), &[]);
    }
    if body.len() as u64 > MAX_BODY {
        return respond(request, &Reply::error(413, tr("Anfrage zu groß.", "Request too large.")), &[]);
    }

    if path == "/api/v1/health" && method == Method::Get {
        let reply = Reply::json(200, &json!({ "name": "berg:work Projects", "version": inner.version, "api": "v1", "rest": "/api/v1", "mcp": "/mcp", "openapi": "/api/v1/openapi.json" }));
        return respond(request, &reply, &[]);
    }

    if path == "/api/v1/pair" {
        if method != Method::Post {
            return respond(request, &Reply::error(405, "Nur POST."), &[("Allow", "POST")]);
        }
        let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let name = v.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let scopes: Vec<Scope> = v.get("scopes").and_then(|s| serde_json::from_value(s.clone()).ok()).unwrap_or_else(|| vec![Scope::Read, Scope::Write]);
        let reply = match inner.pair(&name, scopes) {
            Ok((client, token)) => Reply::json(200, &json!({ "token": token, "client": client })),
            Err((status, message)) => Reply::error(status, &message),
        };
        inner.record(LogEntry { at: now_iso(), client_id: None, client: if name.is_empty() { tr("Freigabe", "Approval").into() } else { name }, method: "POST".into(), target: path.clone(), status: reply.status, ms: elapsed(started) });
        return respond(request, &reply, &[]);
    }

    let kind = if path == "/mcp" {
        "mcp"
    } else if path.starts_with("/api/v1/") {
        "rest"
    } else {
        return respond(request, &Reply::error(404, tr("Unbekannter Pfad.", "Unknown path.")), &[]);
    };

    // MCP 2026-07-28 kennt keinen GET-Strom und keine Sitzungen mehr; ältere Clients verkraften 405
    if kind == "mcp" && method != Method::Post {
        return respond(request, &Reply::error(405, "Nur POST."), &[("Allow", "POST")]);
    }

    let token = header(&request, "authorization").and_then(|a| a.strip_prefix("Bearer ").or_else(|| a.strip_prefix("bearer ")).map(|t| t.trim().to_string()));
    let Some(client) = token.as_deref().and_then(|t| inner.client_for(t)) else {
        let reply = Reply::error(401, tr("Token fehlt oder wurde widerrufen.", "Token missing or revoked."));
        inner.record(LogEntry { at: now_iso(), client_id: None, client: tr("ohne Token", "no token").into(), method: method.to_string(), target: target_of(kind, &path, &body), status: 401, ms: elapsed(started) });
        return respond(request, &reply, &[("WWW-Authenticate", "Bearer realm=\"berg:work Projects\"")]);
    };

    let headers: HashMap<String, String> = FORWARDED.iter().filter_map(|n| header(&request, n).map(|v| ((*n).to_string(), v))).collect();
    let target = target_of(kind, &path, &body);
    let fwd = Forward { id: 0, kind, method: method.to_string(), path: path.clone(), query, headers, body, client: client.public() };
    let reply = inner.forward(fwd);
    inner.record(LogEntry { at: now_iso(), client_id: Some(client.id.clone()), client: client.name.clone(), method: method.to_string(), target, status: reply.status, ms: elapsed(started) });
    respond(request, &reply, &[]);
}

fn elapsed(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::super::{Api, Confirm, Reply, Scope};
    use super::*;
    use std::sync::Mutex;
    use std::time::Duration;

    fn http(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> (u16, String) {
        let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).build().into();
        let url = format!("http://127.0.0.1:{port}{path}");
        let mut res = match method {
            "GET" => {
                let mut r = agent.get(&url);
                for (k, v) in headers {
                    r = r.header(*k, *v);
                }
                r.call().unwrap()
            }
            "DELETE" => {
                let mut r = agent.delete(&url);
                for (k, v) in headers {
                    r = r.header(*k, *v);
                }
                r.call().unwrap()
            }
            _ => {
                let mut r = agent.post(&url);
                for (k, v) in headers {
                    r = r.header(*k, *v);
                }
                r.send(body).unwrap()
            }
        };
        (res.status().as_u16(), res.body_mut().read_to_string().unwrap_or_default())
    }

    /// Server mit einem Frontend-Nachbau, das jede Anfrage als Echo beantwortet
    fn api(name: &str) -> (Arc<Api>, u16, Arc<Mutex<Vec<String>>>) {
        let dir = std::env::temp_dir().join(format!("bergwork-api-server-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let events = Arc::new(Mutex::new(Vec::new()));
        let slot: Arc<Mutex<Option<Arc<Api>>>> = Arc::new(Mutex::new(None));
        let emit = {
            let (events, slot) = (Arc::clone(&events), Arc::clone(&slot));
            Box::new(move |event: &str, payload: Value| {
                events.lock().unwrap().push(event.to_string());
                let Some(api) = slot.lock().unwrap().clone() else { return };
                match event {
                    "api-request" => {
                        let id = payload["id"].as_u64().unwrap();
                        let echo = json!({ "kind": payload["kind"], "path": payload["path"], "query": payload["query"], "client": payload["client"]["name"], "mcpMethod": payload["headers"]["mcp-method"], "hasHash": payload["client"]["hash"].is_string() });
                        std::thread::spawn(move || api.respond(id, Reply::json(200, &echo)));
                    }
                    "api-pair" => {
                        let id = payload["id"].as_u64().unwrap();
                        let approve = payload["name"] != "Böse";
                        std::thread::spawn(move || api.answer_pairing(id, super::super::PairAnswer { approve, scopes: Some(vec![Scope::Read]), confirm: Some(Confirm::All), name: None }));
                    }
                    _ => {}
                }
            }) as super::super::Emit
        };
        let api = Arc::new(Api::new(dir, "0.0.0-test".into(), emit));
        *slot.lock().unwrap() = Some(Arc::clone(&api));
        let status = api.configure(Some(true), Some(free_port())).unwrap();
        assert!(status.running, "{status:?}");
        api.attach(true);
        (api, status.port, events)
    }

    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    #[test]
    fn checks_host_and_origin() {
        assert!(host_ok(Some("127.0.0.1:4000"), 4000));
        assert!(host_ok(Some("localhost:4000"), 4000));
        assert!(!host_ok(Some("evil.example:4000"), 4000));
        assert!(!host_ok(Some("127.0.0.1:4001"), 4000));
        assert!(origin_ok(None, 4000));
        assert!(origin_ok(Some("http://localhost:4000"), 4000));
        assert!(!origin_ok(Some("https://evil.example"), 4000));
        assert!(!origin_ok(Some("null"), 4000));
    }

    #[test]
    fn serves_rest_and_mcp_with_token_only() {
        let (api, port, events) = api("rest");
        let (status, body) = http(port, "GET", "/api/v1/health", &[], "");
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("0.0.0-test"));

        let (status, _) = http(port, "GET", "/api/v1/projects", &[], "");
        assert_eq!(status, 401);
        let (status, _) = http(port, "GET", "/api/v1/projects", &[("Authorization", "Bearer bwp_falsch")], "");
        assert_eq!(status, 401);

        let (client, token) = api.create_client("Skript", vec![Scope::Read], Confirm::None).unwrap();
        let auth = format!("Bearer {token}");
        let (status, body) = http(port, "GET", "/api/v1/projects?scope=company", &[("Authorization", &auth)], "");
        assert_eq!(status, 200, "{body}");
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["kind"], "rest");
        assert_eq!(v["path"], "/api/v1/projects");
        assert_eq!(v["query"], "scope=company");
        assert_eq!(v["client"], "Skript");
        assert_eq!(v["hasHash"], false, "Hash darf nicht ans Frontend");

        let (status, body) = http(port, "POST", "/mcp", &[("Authorization", &auth), ("Mcp-Method", "tools/list")], r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#);
        assert_eq!(status, 200);
        assert!(body.contains("\"mcpMethod\":\"tools/list\""), "{body}");
        let (status, _) = http(port, "GET", "/mcp", &[("Authorization", &auth)], "");
        assert_eq!(status, 405);
        let (status, _) = http(port, "DELETE", "/mcp", &[("Authorization", &auth)], "");
        assert_eq!(status, 405);

        // Browser-Seite einer fremden Adresse
        let (status, _) = http(port, "GET", "/api/v1/projects", &[("Authorization", &auth), ("Origin", "https://evil.example")], "");
        assert_eq!(status, 403);

        let log = api.log();
        assert!(log.iter().any(|e| e.target == "mcp tools/list" || e.target == "tools/list"), "{log:?}");
        assert!(log.iter().any(|e| e.status == 401 && e.client == "ohne Token"));
        assert!(events.lock().unwrap().iter().any(|e| e == "api-log"));

        api.revoke_client(&client.id).unwrap();
        let (status, _) = http(port, "GET", "/api/v1/projects", &[("Authorization", &auth)], "");
        assert_eq!(status, 401);
        api.stop();
    }

    /// „Verbinden“ schaltet die Schnittstelle jedes Mal ein. Bis 0.1.98 startete sie dabei neu, während der eigene alte
    /// Port noch belegt war – je nach Zeitpunkt war sie danach aus (Windows: 3 von 4 Mal). Deshalb kein Test auf Glück:
    /// Es muss derselbe Server bleiben, dann wird gar kein Port geöffnet.
    #[test]
    fn switching_on_again_is_no_restart() {
        let (api, port, _) = api("again");
        let server = || Arc::clone(&api.inner.server.lock().unwrap().as_ref().unwrap().server);
        let first = server();
        // ein verbundener Assistent: seine offene Verbindung reißt nicht ab
        let mut other = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        other.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut ask = || {
            use std::io::{Read, Write};
            write!(other, "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").unwrap();
            let mut buf = [0u8; 2048];
            let n = other.read(&mut buf).unwrap();
            assert!(buf[..n].starts_with(b"HTTP/1.1 200"), "{}", String::from_utf8_lossy(&buf[..n]));
        };
        ask();
        for _ in 0..6 {
            // verbinden, trennen: ein Zugang kommt und geht, die Schnittstelle bleibt
            let (client, _) = api.create_client("Codex", vec![Scope::Read], Confirm::All).unwrap();
            let status = api.configure(Some(true), Some(port)).unwrap();
            assert!(status.running && status.error.is_none(), "{status:?}");
            assert!(Arc::ptr_eq(&server(), &first), "neu gestartet");
            assert!(api.reachable());
            ask();
            api.revoke_client(&client.id).unwrap();
        }
        drop(first);
        api.stop();
    }

    /// Aus und wieder an: der alte Listener hält den Port hier absichtlich noch
    #[test]
    fn switching_on_waits_for_the_port_or_says_so() {
        /// `stop` gibt den eigenen Port verzögert frei: warten, bis der Test ihn selbst halten kann
        fn hold(port: u16) -> std::net::TcpListener {
            for _ in 0..100 {
                if let Ok(held) = std::net::TcpListener::bind(("127.0.0.1", port)) {
                    return held;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            panic!("Port {port} wird nicht frei");
        }
        let (api, port, _) = api("held");
        assert!(!api.configure(Some(false), None).unwrap().running);
        let held = hold(port);
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            drop(held);
        });
        let status = api.configure(Some(true), None).unwrap();
        release.join().unwrap();
        assert!(status.running && status.error.is_none() && api.reachable(), "nach 0,7 s frei: {status:?}");

        api.configure(Some(false), None).unwrap();
        let held = hold(port);
        let status = api.configure(Some(true), None).unwrap();
        assert!(!status.running && status.error.is_some(), "bleibt belegt → gemeldet: {status:?}");
        assert!(!api.reachable(), "ein fremder Port zählt nicht als erreichbar");
        drop(held);
        assert!(api.configure(Some(true), None).unwrap().running, "danach genügt erneutes Einschalten");
        api.stop();
    }

    #[test]
    fn pairing_asks_the_app() {
        let (api, port, _) = api("pair");
        let (status, body) = http(port, "POST", "/api/v1/pair", &[], r#"{"name":"Claude Desktop","scopes":["read","write"]}"#);
        assert_eq!(status, 200, "{body}");
        let v: Value = serde_json::from_str(&body).unwrap();
        let token = v["token"].as_str().unwrap();
        // Die App hat nur Lesen erlaubt
        assert_eq!(v["client"]["scopes"], json!(["read"]));
        assert_eq!(v["client"]["paired"], true);
        let (status, _) = http(port, "GET", "/api/v1/tasks", &[("Authorization", &format!("Bearer {token}"))], "");
        assert_eq!(status, 200);
        let (status, _) = http(port, "POST", "/api/v1/pair", &[], r#"{"name":"Böse"}"#);
        assert_eq!(status, 403);
        api.stop();
    }

    #[test]
    fn unattached_frontend_gets_503() {
        let (api, port, _) = api("detached");
        let (_, token) = api.create_client("x", vec![Scope::Read], Confirm::All).unwrap();
        api.attach(false);
        let (status, _) = http(port, "GET", "/api/v1/projects", &[("Authorization", &format!("Bearer {token}"))], "");
        assert_eq!(status, 503);
        api.stop();
    }

    #[test]
    fn logs_mcp_targets() {
        assert_eq!(target_of("mcp", "/mcp", r#"{"method":"tools/call","params":{"name":"task_create"}}"#), "tools/call task_create");
        assert_eq!(target_of("mcp", "/mcp", r#"{"method":"resources/read","params":{"uri":"bergwork://project/p1"}}"#), "resources/read bergwork://project/p1");
        assert_eq!(target_of("rest", "/api/v1/tasks", ""), "/api/v1/tasks");
    }
}
