//! Befehle für die Seite (`src/platform/api.ts`): Einstellungen → Verbindungen, Antworten auf weitergereichte
//! Anfragen und Freigaben.

use tauri::State;

use super::{Api, Client, Confirm, LogEntry, PairAnswer, Reply, Scope, Status};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    client: Client,
    /// Nur jetzt im Klartext
    token: String,
}

#[tauri::command]
pub fn api_status(api: State<'_, Api>) -> Status {
    api.status()
}

#[tauri::command(async)]
pub fn api_configure(enabled: Option<bool>, port: Option<u16>, api: State<'_, Api>) -> Result<Status, String> {
    api.configure(enabled, port)
}

/// Die Seite hört auf `api-request`/`api-pair` (bzw. nicht mehr, z. B. abgemeldet)
#[tauri::command]
pub fn api_attach(on: bool, api: State<'_, Api>) {
    api.attach(on);
}

#[tauri::command]
pub fn api_client_create(name: String, scopes: Vec<Scope>, confirm: Option<Confirm>, api: State<'_, Api>) -> Result<Created, String> {
    let (client, token) = api.create_client(&name, scopes, confirm.unwrap_or_default())?;
    Ok(Created { client, token })
}

#[tauri::command]
pub fn api_client_update(id: String, name: Option<String>, scopes: Option<Vec<Scope>>, confirm: Option<Confirm>, api: State<'_, Api>) -> Result<Client, String> {
    api.update_client(&id, name, scopes, confirm)
}

#[tauri::command]
pub fn api_client_revoke(id: String, api: State<'_, Api>) -> Result<(), String> {
    api.revoke_client(&id)
}

#[tauri::command]
pub fn api_log(api: State<'_, Api>) -> Vec<LogEntry> {
    api.log()
}

#[tauri::command]
pub fn api_log_clear(api: State<'_, Api>) {
    api.clear_log();
}

#[tauri::command]
pub fn api_respond(id: u64, reply: Reply, api: State<'_, Api>) -> bool {
    api.respond(id, reply)
}

#[tauri::command]
pub fn api_pair_answer(id: u64, answer: PairAnswer, api: State<'_, Api>) -> bool {
    api.answer_pairing(id, answer)
}
