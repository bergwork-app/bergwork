//! Ein Agent verbindet berg:work Projects selbst (Rückmeldung 21.12.2026: installierte Apps sollen für KI-Assistenten
//! wie Codex oder Claude Code voll nutzbar sein; Ablauf mit dem Leitstand abgestimmt):
//!
//! ```text
//! bergwork-projects --mcp-install   [claude-code|codex|claude-desktop|vscode|all] [--json]
//! bergwork-projects --mcp-uninstall [claude-code|codex|claude-desktop|vscode|all] [--json]
//! bergwork-projects --mcp-status    [--json]
//! ```
//!
//! `--mcp-status` liest nur die Dateien der Assistenten. Installieren und Trennen gehen immer durch die App: Der Aufruf
//! legt eine Anfrage in `<Datenordner>/agent-requests/` ab und startet bzw. weckt die App mit `--mcp-request` (das
//! Einzelinstanz-Plugin reicht das an die laufende App weiter und holt sie nach vorn). Die Oberfläche fragt beim
//! Installieren nach („Codex möchte berg:work Projects nutzen“) und macht dann dasselbe wie der Knopf
//! (`connect::agent_connect`: Zugang, Schlüsselbund, Eintrag); Trennen ohne Rückfrage, mit Hinweis. Die Antwort kommt als
//! `<id>.result.json`; der Aufruf wartet begrenzt darauf. Rückgabecodes fest (crates/agent-connect/src/cli.rs):
//! 0 erledigt, 1 Fehler, 2 wartet auf Bestätigung, 3 abgelehnt, 4 Assistent nicht installiert.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use bergwork_agent_connect::cli::{self, Action, Request};
use serde_json::{json, Value};

use super::connect;

/// Start mit diesem Argument: Anfragen abholen (von `--mcp-install/--mcp-uninstall` gestartet bzw. weitergereicht)
pub const REQUEST_ARG: &str = "--mcp-request";
const DIR: &str = "agent-requests";
/// Anfragen älter als das gelten als verfallen
const STALE: Duration = Duration::from_secs(600);

fn requests_dir() -> Option<PathBuf> {
    super::bridge::data_dir().map(|d| d.join(DIR))
}

/// Windows: die exe ist eine GUI-Anwendung; Ausgabe auf die Konsole des Aufrufers (wie bei `--mcp-stdio` über Pipes)
#[cfg(windows)]
fn attach_console() {
    #[link(name = "kernel32")]
    extern "system" {
        fn AttachConsole(process: u32) -> i32;
    }
    // ATTACH_PARENT_PROCESS; scheitert harmlos, wenn stdout schon eine Pipe ist (Agenten) oder keine Konsole da ist
    unsafe {
        AttachConsole(u32::MAX);
    }
}

#[cfg(not(windows))]
fn attach_console() {}

fn print(request: &Request, text: &str, value: &Value) {
    if request.json {
        println!("{value}");
    } else {
        println!("{text}");
    }
}

fn new_id() -> String {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    format!("{nanos:x}-{}", std::process::id())
}

fn status(dir: &Path) -> Result<(String, Value), String> {
    let views = connect::views_in(dir)?;
    let rows: Vec<_> = views.iter().map(|v| (v.target.clone(), v.connected_here)).collect();
    Ok((cli::status_text("bergwork-projects", &rows), cli::status_json("bergwork-projects", &connect::program(), &rows)))
}

/// `main.rs`: die drei Befehle; `None`, wenn keiner gemeint ist (die App startet normal)
pub fn cli_main() -> Option<i32> {
    let request = cli::parse(std::env::args().skip(1))?;
    attach_console();
    let request = match request {
        Ok(r) => r,
        Err(message) => {
            eprintln!("{message}");
            return Some(cli::ERROR);
        }
    };
    let Some(data) = super::bridge::data_dir() else {
        eprintln!("no data folder");
        return Some(cli::ERROR);
    };
    if request.action == Action::Status {
        return Some(match status(&data) {
            Ok((text, value)) => {
                print(&request, &text, &value);
                cli::OK
            }
            Err(e) => {
                eprintln!("{e}");
                cli::ERROR
            }
        });
    }
    Some(ask_app(&request, &data))
}

/// Eigene Prozessgruppe: beendet der Agent seine Shell, läuft die gestartete App weiter
fn detach(app: &mut std::process::Command) {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(app, 0);
    // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(app, 0x0000_0008 | 0x0000_0200);
}

/// Alles Verfallene weg: nicht abgeholte Anfragen, `.taken` nach einem Absturz, Antworten, auf die keiner mehr wartet
fn sweep(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > STALE);
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Anfrage ablegen, App starten bzw. wecken, begrenzt auf die Antwort warten
fn ask_app(request: &Request, data: &Path) -> i32 {
    let dir = data.join(DIR);
    let id = new_id();
    let action = if request.action == Action::Install { "install" } else { "uninstall" };
    let body = json!({ "id": id, "action": action, "assistants": request.assistants, "at": super::now_iso() });
    sweep(&dir);
    // atomar: ein gleichzeitiger Weckruf darf keine halbe Datei abholen
    if let Err(e) = std::fs::create_dir_all(&dir).map_err(|e| e.to_string()).and_then(|()| bergwork_agent_connect::write_atomic(&dir.join(format!("{id}.json")), &body.to_string())) {
        eprintln!("{e}");
        return cli::ERROR;
    }
    // Läuft die App, reicht das Einzelinstanz-Plugin `--mcp-request` weiter; sonst startet dieser Aufruf sie (losgelöst)
    let mut app = std::process::Command::new(connect::program());
    app.arg(REQUEST_ARG).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    detach(&mut app);
    if let Err(e) = app.spawn() {
        eprintln!("berg:work Projects did not start: {e}");
        let _ = std::fs::remove_file(dir.join(format!("{id}.json")));
        return cli::ERROR;
    }
    if !request.json {
        eprintln!("{}", if request.action == Action::Install { "Please confirm in berg:work Projects …" } else { "Disconnecting in berg:work Projects …" });
    }
    let wait = if request.action == Action::Install { Duration::from_secs(110) } else { Duration::from_secs(45) };
    let result_file = dir.join(format!("{id}.result.json"));
    let until = Instant::now() + wait;
    while Instant::now() < until {
        if let Some(result) = std::fs::read_to_string(&result_file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
            let _ = std::fs::remove_file(&result_file);
            let code = result.get("code").and_then(Value::as_i64).and_then(|c| i32::try_from(c).ok()).unwrap_or(cli::ERROR);
            let after = status(data).map(|(_, v)| v).unwrap_or(Value::Null);
            let text = result.get("results").and_then(Value::as_array).map(|r| r.iter().filter_map(|x| x.get("message").and_then(Value::as_str)).collect::<Vec<_>>().join("\n")).unwrap_or_default();
            print(request, &text, &json!({ "v": 1, "action": action, "code": code, "results": result.get("results").cloned().unwrap_or_else(|| json!([])), "status": after }));
            return code;
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    print(request, "Waiting for the confirmation in berg:work Projects – check with --mcp-status.", &json!({ "v": 1, "action": action, "code": cli::PENDING, "results": [] }));
    cli::PENDING
}

/// Offene Anfragen (für die Oberfläche); Verfallenes wird entfernt
#[tauri::command]
pub fn agent_requests_take() -> Vec<Value> {
    requests_dir().map(|dir| take(&dir)).unwrap_or_default()
}

fn take(dir: &Path) -> Vec<Value> {
    sweep(dir);
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out = Vec::new();
    for path in entries.flatten().map(|e| e.path()) {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if !name.ends_with(".json") || name.ends_with(".result.json") {
            continue;
        }
        // abgeholt = umbenannt, damit ein zweiter Weckruf sie nicht noch einmal zeigt
        let taken = path.with_extension("taken");
        if std::fs::rename(&path, &taken).is_err() {
            continue;
        }
        if let Some(v) = std::fs::read_to_string(&taken).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
            out.push(v);
        } else {
            crate::applog::write("error", "[ki-verbinden] Anfrage nicht lesbar");
            let _ = std::fs::remove_file(&taken);
        }
    }
    out
}

/// Antwort der Oberfläche auf eine Anfrage: `{ code, results }` für den wartenden Aufruf
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn agent_request_done(id: String, code: i32, results: Value) -> Result<(), String> {
    let dir = requests_dir().ok_or("no data folder")?;
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("bad id".into());
    }
    let _ = std::fs::remove_file(dir.join(format!("{id}.taken")));
    let action = results.as_array().map_or(0, Vec::len);
    crate::applog::write("info", &format!("[ki-verbinden] Anfrage beantwortet: Code {code}, {action} Assistent(en)"));
    bergwork_agent_connect::write_atomic(&dir.join(format!("{id}.result.json")), &json!({ "code": code, "results": results }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_each_request_once_and_removes_what_is_stale() {
        let dir = std::env::temp_dir().join(format!("bw-requests-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, old: bool| {
            let f = std::fs::File::create(dir.join(name)).unwrap();
            std::io::Write::write_all(&mut &f, br#"{"id":"x"}"#).unwrap();
            if old {
                f.set_modified(std::time::SystemTime::now() - STALE - Duration::from_secs(5)).unwrap();
            }
        };
        write("new.json", false);
        write("writing.json.bergwork-tmp", false); // write_atomic in der Mitte: noch keine Anfrage
        write("answered.result.json", false); // der Aufrufer wartet noch darauf
        write("late.json", true);
        write("late.result.json", true);
        write("crashed.taken", true);
        assert_eq!(take(&dir).len(), 1);
        assert!(take(&dir).is_empty(), "nicht zweimal");
        let mut left: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["answered.result.json", "new.taken", "writing.json.bergwork-tmp"]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn the_started_app_has_its_own_process_group() {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", "test \"$(ps -o pgid= -p $$ | tr -d ' ')\" = $$"]);
        detach(&mut c);
        assert!(c.status().unwrap().success());
    }
}
