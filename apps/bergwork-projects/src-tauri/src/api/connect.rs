//! „KI-Assistent verbinden“ (Einstellungen → Verbindungen): trägt berg:work Projects als MCP-Server bei Claude Code,
//! Codex, Claude Desktop und VS Code ein – über die stdio-Brücke dieser Programmdatei (`--mcp-stdio`), ohne Token in
//! irgendeiner Datei. Je Assistent ein eigener Zugang (lesen und ändern, Bestätigung jeder Änderung); sein Token liegt
//! im Schlüsselbund unter dem Namen, den die Brücke über `BERGWORK_CLIENT_NAME` liest. Verbinden schaltet die
//! Schnittstelle ein. Das Bearbeiten der fremden Dateien (Sicherung, textuell, Trennen byte-genau) macht
//! `crates/agent-connect`; hier liegen Zugang, Schlüsselbund und die Aufzeichnung `agent-connections.json`.

use std::path::PathBuf;

use bergwork_agent_connect::{self as connect, Assistant, Env, Record, Server, Target};
use serde::{Deserialize, Serialize};
use tauri::State;

use super::{Api, Confirm, Scope};
use crate::i18n::tr;

const RECORDS: &str = "agent-connections.json";
const SERVER: &str = "bergwork-projects";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Connection {
    record: Record,
    client_id: String,
}

/// Was der Dialog je Assistent zeigt
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    pub target: Target,
    /// von dieser App verbunden (sonst ein Eintrag von früher oder von Hand)
    pub connected_here: bool,
    pub backup: Option<PathBuf>,
}

/// Die laufende Programmdatei; unter Linux die AppImage-Datei selbst (nicht der eingehängte Pfad in /tmp)
pub fn program() -> PathBuf {
    std::env::var_os("APPIMAGE").map(PathBuf::from).or_else(|| std::env::current_exe().ok()).map(|p| dunce::simplified(&p).to_path_buf()).unwrap_or_default()
}

fn server(a: Assistant) -> Server {
    Server { name: SERVER.into(), command: program(), args: vec!["--mcp-stdio".into()], env: vec![("BERGWORK_CLIENT_NAME".into(), a.label().into())] }
}

fn load(api: &Api) -> Vec<Connection> {
    load_in(&api.dir())
}

fn load_in(dir: &std::path::Path) -> Vec<Connection> {
    std::fs::read_to_string(dir.join(RECORDS)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save(api: &Api, all: &[Connection]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(all).map_err(|e| e.to_string())?;
    connect::write_atomic(&api.dir().join(RECORDS), &text)
}

fn env() -> Result<Env, String> {
    Env::current().ok_or_else(|| "no home folder".into())
}

fn views(api: &Api) -> Result<Vec<View>, String> {
    views_in(&api.dir())
}

/// Wie [`views`], aus dem Datenordner (auch ohne laufende App: `--mcp-status`, requests.rs)
pub fn views_in(dir: &std::path::Path) -> Result<Vec<View>, String> {
    let env = env()?;
    let records = load_in(dir);
    Ok(Assistant::ALL
        .iter()
        .map(|a| {
            let rec = records.iter().find(|c| c.record.assistant == *a);
            View { target: connect::target(&env, &server(*a), *a), connected_here: rec.is_some(), backup: rec.and_then(|c| c.record.backup.clone()) }
        })
        .collect())
}

#[tauri::command(async)]
pub fn agent_targets(api: State<'_, Api>) -> Result<Vec<View>, String> {
    views(&api)
}

/// Verbinden (ausdrücklicher Klick im Dialog): Zugang + Schlüsselbund, dann der Eintrag; scheitert der Eintrag, wird
/// beides zurückgenommen. Ein älterer Eintrag dieser App (z. B. verschobene AppImage) wird vorher getrennt.
#[tauri::command(async)]
pub fn agent_connect(assistant: Assistant, api: State<'_, Api>) -> Result<Vec<View>, String> {
    let env = env()?;
    let backups = api.dir().join("agent-backups");
    let mut all = load(&api);
    // Zuerst die Schnittstelle: startet sie nicht (Port belegt), ist die Verbindung nichts wert – dann ändert sich nichts
    let was_enabled = api.settings().enabled;
    let error = api.configure(Some(true), None)?.error;
    if error.is_some() || !api.reachable() {
        if !was_enabled {
            api.configure(Some(false), None)?;
        }
        return Err(error.unwrap_or_else(|| tr("Die Schnittstelle antwortet nicht.", "The interface does not respond.").into()));
    }
    if let Some(i) = all.iter().position(|c| c.record.assistant == assistant) {
        let old = all.remove(i);
        connect::disconnect(&env, &server(assistant), &old.record, &backups)?;
        let _ = api.revoke_client(&old.client_id);
        save(&api, &all)?;
    }
    let label = assistant.label();
    let (client, token) = api.create_client(label, vec![Scope::Read, Scope::Write], Confirm::All)?;
    let undo = |api: &Api| {
        let _ = api.revoke_client(&client.id);
        super::bridge::keyring_forget(label);
        if !was_enabled {
            let _ = api.configure(Some(false), None);
        }
    };
    if let Err(e) = super::bridge::keyring_store(label, &token) {
        undo(&api);
        return Err(e);
    }
    match connect::connect(&env, &server(assistant), assistant, &backups) {
        Ok(record) => {
            all.push(Connection { record, client_id: client.id.clone() });
            save(&api, &all)?;
            crate::applog::write("info", &format!("[ki-verbinden] {label} verbunden"));
            views(&api)
        }
        Err(e) => {
            undo(&api);
            Err(e)
        }
    }
}

/// Trennen: genau unseren Eintrag entfernen, Zugang widerrufen, Schlüsselbund-Eintrag löschen
#[tauri::command(async)]
pub fn agent_disconnect(assistant: Assistant, api: State<'_, Api>) -> Result<Vec<View>, String> {
    let env = env()?;
    let backups = api.dir().join("agent-backups");
    let mut all = load(&api);
    let s = server(assistant);
    match all.iter().position(|c| c.record.assistant == assistant) {
        Some(i) => {
            let c = all.remove(i);
            connect::disconnect(&env, &s, &c.record, &backups)?;
            let _ = api.revoke_client(&c.client_id);
            save(&api, &all)?;
        }
        None => {
            // Eintrag ohne Aufzeichnung (frühere Installation): nur unseren Schlüssel entfernen
            let t = connect::target(&env, &s, assistant);
            if t.file.is_some() || t.method.is_some() {
                let record = Record { assistant, file: t.file, edit: None, created_file: false, backup: None, command: s.command.clone() };
                connect::disconnect(&env, &s, &record, &backups)?;
            }
        }
    }
    super::bridge::keyring_forget(assistant.label());
    crate::applog::write("info", &format!("[ki-verbinden] {} getrennt", assistant.label()));
    views(&api)
}
