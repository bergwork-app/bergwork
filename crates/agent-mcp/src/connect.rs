//! „KI-Assistent verbinden“ for the apps whose MCP server needs no token (berg:work PDF, Image): the entry starts this
//! very program with `--mcp-stdio`. Register [`agent_targets`], [`agent_connect`], [`agent_disconnect`] in the app's
//! `invoke_handler` and manage a [`Connector`]. Editing the assistants' files: `crates/agent-connect`.
//! (Projects has its own commands: a connection there also creates an API client and a keychain entry.)

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use bergwork_agent_connect::{self as connect, Assistant, Env, Record, Server, Target};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, Wry};

const RECORDS: &str = "agent-connections.json";

/// The server name (`bergwork-pdf`, `bergwork-image`) of this app.
pub struct Connector {
    pub name: &'static str,
    lock: Mutex<()>,
}

impl Connector {
    pub fn new(name: &'static str) -> Self {
        Self { name, lock: Mutex::new(()) }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Connection {
    record: Record,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    pub target: Target,
    pub connected_here: bool,
    pub backup: Option<PathBuf>,
}

/// The running program; on Linux the `AppImage` itself (not its mount in /tmp).
pub fn program() -> PathBuf {
    std::env::var_os("APPIMAGE").map(PathBuf::from).or_else(|| std::env::current_exe().ok()).unwrap_or_default()
}

fn server(name: &str) -> Server {
    Server { name: name.into(), command: program(), args: vec![crate::SWITCH.into()], env: Vec::new() }
}

fn data_dir(app: &AppHandle<Wry>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn load(dir: &Path) -> Vec<Connection> {
    std::fs::read_to_string(dir.join(RECORDS)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save(dir: &Path, all: &[Connection]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    connect::write_atomic(&dir.join(RECORDS), &serde_json::to_string_pretty(all).map_err(|e| e.to_string())?)
}

/// What each assistant looks like on this computer, with what this app connected.
pub fn views(dir: &Path, name: &str) -> Result<Vec<View>, String> {
    let env = Env::current().ok_or("no home folder")?;
    let records = load(dir);
    Ok(Assistant::ALL
        .iter()
        .map(|a| {
            let rec = records.iter().find(|c| c.record.assistant == *a);
            View { target: connect::target(&env, &server(name), *a), connected_here: rec.is_some(), backup: rec.and_then(|c| c.record.backup.clone()) }
        })
        .collect())
}

/// Connects one assistant (an older entry of this app is removed first). `dir`: the app's data folder.
pub fn connect_in(dir: &Path, name: &str, assistant: Assistant) -> Result<(), String> {
    let env = Env::current().ok_or("no home folder")?;
    let backups = dir.join("agent-backups");
    let mut all = load(dir);
    let s = server(name);
    if let Some(i) = all.iter().position(|c| c.record.assistant == assistant) {
        let old = all.remove(i);
        connect::disconnect(&env, &s, &old.record, &backups)?;
        save(dir, &all)?;
    }
    let record = connect::connect(&env, &s, assistant, &backups)?;
    all.push(Connection { record });
    save(dir, &all)
}

/// Removes exactly the entry of this app (byte for byte when the file still has our text).
pub fn disconnect_in(dir: &Path, name: &str, assistant: Assistant) -> Result<(), String> {
    let env = Env::current().ok_or("no home folder")?;
    let backups = dir.join("agent-backups");
    let mut all = load(dir);
    let s = server(name);
    if let Some(i) = all.iter().position(|c| c.record.assistant == assistant) {
        let c = all.remove(i);
        connect::disconnect(&env, &s, &c.record, &backups)?;
        save(dir, &all)
    } else {
        let t = connect::target(&env, &s, assistant);
        let record = Record { assistant, file: t.file, edit: None, created_file: false, backup: None, command: s.command.clone() };
        connect::disconnect(&env, &s, &record, &backups)
    }
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn agent_targets(app: AppHandle<Wry>, connector: State<'_, Connector>) -> Result<Vec<View>, String> {
    views(&data_dir(&app)?, connector.name)
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn agent_connect(assistant: Assistant, app: AppHandle<Wry>, connector: State<'_, Connector>) -> Result<Vec<View>, String> {
    let _guard = connector.lock.lock().map_err(|e| e.to_string())?;
    let dir = data_dir(&app)?;
    connect_in(&dir, connector.name, assistant)?;
    views(&dir, connector.name)
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
pub fn agent_disconnect(assistant: Assistant, app: AppHandle<Wry>, connector: State<'_, Connector>) -> Result<Vec<View>, String> {
    let _guard = connector.lock.lock().map_err(|e| e.to_string())?;
    let dir = data_dir(&app)?;
    disconnect_in(&dir, connector.name, assistant)?;
    views(&dir, connector.name)
}
