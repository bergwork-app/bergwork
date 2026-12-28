//! `bergwork-pdf --mcp-stdio`, `bergwork-image --mcp-stdio`: the installed app as an MCP server for Claude Code,
//! Codex, Claude Desktop and VS Code – without Node or a browser (decision 2026-12-21, coordinator Finish-Fernwork).
//!
//! The process speaks MCP (JSON-RPC lines) on stdin/stdout. `initialize`, `ping` and `tools/list` are answered here
//! from the manifest the app's build writes (`mcp/tools.json`: instructions and tools, generated from the same command
//! definitions as the CLI). Each `tools/call` goes to one hidden window that loads the app's engine page (`mcp.html`);
//! the page runs the command and answers through `mcp_reply`. File access of the page goes through the commands below,
//! paths are resolved against the client's working directory. Without a graphical session (Linux without `DISPLAY` or
//! `WAYLAND_DISPLAY`) or when the page does not start in time, a call gets a clear error instead of hanging.
//!
//! Call [`wanted`] first in `run()`, before the single-instance plugin and any window: a second MCP process must not
//! hand its arguments to a running app.

pub mod cli;
pub mod connect;
#[path = "../../../packages/host-tauri/src/transfer.rs"]
mod transfer;

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use transfer::Transfers;

/// The switch on the command line.
pub const SWITCH: &str = "--mcp-stdio";
const WINDOW: &str = "mcp";
const LEGACY: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];

/// True when this process should run as MCP server.
pub fn wanted() -> bool {
    std::env::args().skip(1).any(|a| a == SWITCH)
}

/// What the app passes in.
pub struct Spec {
    /// MCP server name, e.g. `bergwork-pdf`
    pub name: &'static str,
    /// e.g. `berg:work PDF`
    pub title: &'static str,
    /// The engine page in the app's frontend, e.g. `mcp.html`
    pub page: &'static str,
    /// The manifest asset, e.g. `mcp/tools.json`
    pub manifest: &'static str,
    /// Longest a call may take
    pub call_timeout: Duration,
    /// Longest the page may take to start
    pub start_timeout: Duration,
}

struct Pending {
    rpc_id: Value,
    started: Instant,
}

struct Shared {
    out: Mutex<std::io::Stdout>,
    pending: Mutex<HashMap<u64, Pending>>,
    queue: Mutex<Vec<(u64, Value)>>,
    next: AtomicU64,
    ready: AtomicBool,
    failed: Mutex<Option<String>>,
    started: Instant,
}

impl Shared {
    fn send(&self, message: &Value) {
        if let Ok(mut out) = self.out.lock() {
            let _ = writeln!(out, "{message}");
            let _ = out.flush();
        }
    }

    fn result(&self, id: &Value, result: &Value) {
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    fn tool_error(&self, id: &Value, text: &str) {
        self.result(id, &json!({ "isError": true, "content": [{ "type": "text", "text": json!({ "ok": false, "error": { "code": "unavailable", "message": text } }).to_string() }] }));
    }
}

/// A graphical session to open the hidden window in.
fn has_display() -> bool {
    if cfg!(target_os = "linux") {
        ["DISPLAY", "WAYLAND_DISPLAY"].iter().any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()))
    } else {
        true
    }
}

/// The tool manifest from the embedded frontend (readable before any window or GTK starts).
fn manifest(context: &tauri::Context<Wry>, spec: &Spec) -> Value {
    let key = tauri::utils::assets::AssetKey::from(spec.manifest);
    context
        .assets()
        .get(&key)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| json!({ "instructions": "", "tools": [] }))
}

/// Without a graphical session there is no `WebView` and GTK would not even start: answer from the manifest and give
/// every call the reason, until stdin closes.
fn run_without_display(shared: &Arc<Shared>, spec: &Spec, manifest: &Value, version: &str) {
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        handle(None, shared, spec, manifest, version, &line);
    }
}

fn handle_line(app: &AppHandle<Wry>, shared: &Arc<Shared>, spec: &Spec, manifest: &Value, line: &str) {
    handle(Some(app), shared, spec, manifest, &app.package_info().version.to_string(), line);
}

fn handle(app: Option<&AppHandle<Wry>>, shared: &Arc<Shared>, spec: &Spec, manifest: &Value, version: &str, line: &str) {
    let Ok(message) = serde_json::from_str::<Value>(line) else {
        shared.send(&json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } }));
        return;
    };
    let Some(method) = message.get("method").and_then(Value::as_str) else { return };
    let Some(id) = message.get("id").cloned() else { return }; // notifications
    match method {
        "initialize" => {
            let requested = message.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or_default();
            let protocol = LEGACY.iter().find(|v| **v == requested).copied().unwrap_or(LEGACY[1]);
            shared.result(&id, &json!({
                "protocolVersion": protocol,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": spec.name, "title": spec.title, "version": version },
                "instructions": manifest.get("instructions").cloned().unwrap_or_default(),
            }));
        }
        "ping" => shared.result(&id, &json!({})),
        "tools/list" => shared.result(&id, &json!({ "tools": manifest.get("tools").cloned().unwrap_or_else(|| json!([])) })),
        "tools/call" => {
            if let Some(reason) = shared.failed.lock().ok().and_then(|f| f.clone()) {
                shared.tool_error(&id, &reason);
                return;
            }
            let key = shared.next.fetch_add(1, Ordering::SeqCst);
            let call = json!({ "id": key, "name": message.pointer("/params/name").cloned().unwrap_or_default(), "arguments": message.pointer("/params/arguments").cloned().unwrap_or_else(|| json!({})) });
            if let Ok(mut pending) = shared.pending.lock() {
                pending.insert(key, Pending { rpc_id: id, started: Instant::now() });
            }
            if let (true, Some(app)) = (shared.ready.load(Ordering::SeqCst), app) {
                let _ = app.emit_to(WINDOW, "mcp-call", call);
            } else if let Ok(mut queue) = shared.queue.lock() {
                queue.push((key, call));
            }
        }
        _ => shared.send(&json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("Method not found: {method}") } })),
    }
}

/// Calls that waited too long get an error (the page did not start, or a call hangs).
fn watchdog(shared: &Arc<Shared>, spec_call: Duration, spec_start: Duration) {
    loop {
        std::thread::sleep(Duration::from_millis(500));
        if !shared.ready.load(Ordering::SeqCst) && shared.started.elapsed() > spec_start {
            let reason = "The engine window of the app did not start (no graphical session, or the WebView failed). Run the assistant in a desktop session.".to_string();
            if let Ok(mut failed) = shared.failed.lock() {
                failed.get_or_insert(reason);
            }
            let waiting: Vec<u64> = shared.queue.lock().map(|mut q| q.drain(..).map(|(k, _)| k).collect()).unwrap_or_default();
            let reason = shared.failed.lock().ok().and_then(|f| f.clone()).unwrap_or_default();
            for key in waiting {
                if let Some(p) = shared.pending.lock().ok().and_then(|mut p| p.remove(&key)) {
                    shared.tool_error(&p.rpc_id, &reason);
                }
            }
        }
        let late: Vec<(u64, Value)> = shared
            .pending
            .lock()
            .map(|p| p.iter().filter(|(_, v)| v.started.elapsed() > spec_call).map(|(k, v)| (*k, v.rpc_id.clone())).collect())
            .unwrap_or_default();
        for (key, rpc_id) in late {
            if shared.pending.lock().ok().and_then(|mut p| p.remove(&key)).is_some() {
                shared.tool_error(&rpc_id, &format!("The operation took longer than {} s", spec_call.as_secs()));
            }
        }
    }
}

/// Runs the app as MCP server until stdin closes. `context` is the app's `tauri::generate_context!()` (generated once
/// in the app, so the frontend is embedded only once).
pub fn run(context: tauri::Context<Wry>, spec: Spec) {
    let shared = Arc::new(Shared {
        out: Mutex::new(std::io::stdout()),
        pending: Mutex::new(HashMap::new()),
        queue: Mutex::new(Vec::new()),
        next: AtomicU64::new(1),
        ready: AtomicBool::new(false),
        failed: Mutex::new(None),
        started: Instant::now(),
    });
    if !has_display() {
        if let Ok(mut failed) = shared.failed.lock() {
            *failed = Some("berg:work needs a desktop session for its MCP mode (no DISPLAY or WAYLAND_DISPLAY). Start the assistant inside your desktop session.".into());
        }
    }
    let manifest = manifest(&context, &spec);
    if !has_display() {
        run_without_display(&shared, &spec, &manifest, &context.package_info().version.to_string());
        return;
    }
    let spec = Arc::new(spec);
    let state = shared.clone();
    let app = tauri::Builder::default()
        .manage(shared.clone())
        .manage(Transfers::default())
        .invoke_handler(tauri::generate_handler![mcp_ready, mcp_reply, mcp_open, mcp_read, mcp_write, mcp_exists, mcp_is_dir, mcp_resolve, mcp_info,
            transfer::begin_transfer, transfer::send_block, transfer::receive_block, transfer::end_transfer, transfer::transfer_busy])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let handle = app.handle().clone();
            // Its own WebView storage: never shares IndexedDB and caches with a running app, gone after the session.
            let storage = std::env::temp_dir().join(format!("{}-mcp-{}", spec.name, std::process::id()));
            WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App(spec.page.into()))
                .data_directory(storage.clone())
                .title(spec.title)
                .visible(false)
                .inner_size(1280.0, 900.0)
                .skip_taskbar(true)
                .build()?;
            let (call, start) = (spec.call_timeout, spec.start_timeout);
            let watched = state.clone();
            std::thread::spawn(move || watchdog(&watched, call, start));
            let reader = state.clone();
            let spec = spec.clone();
            std::thread::spawn(move || {
                for line in std::io::stdin().lock().lines() {
                    let Ok(line) = line else { break };
                    if !line.trim().is_empty() {
                        handle_line(&handle, &reader, &spec, &manifest, &line);
                    }
                }
                // The client closed stdin: wait for running calls a moment, then quit.
                let until = Instant::now() + Duration::from_secs(5);
                while Instant::now() < until && reader.pending.lock().is_ok_and(|p| !p.is_empty()) {
                    std::thread::sleep(Duration::from_millis(100));
                }
                let _ = std::fs::remove_dir_all(&storage);
                handle.exit(0);
            });
            Ok(())
        })
        .build(context);
    match app {
        Ok(app) => app.run(|_, _| {}),
        Err(error) => {
            // No WebView at all: still answer, so the client shows the reason instead of a dead server.
            eprintln!("berg:work MCP: {error}");
        }
    }
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)] // Tauri hands command arguments over by value.
fn mcp_ready(app: AppHandle<Wry>, shared: State<'_, Arc<Shared>>) {
    shared.ready.store(true, Ordering::SeqCst);
    let queued: Vec<(u64, Value)> = shared.queue.lock().map(|mut q| q.drain(..).collect()).unwrap_or_default();
    for (_, call) in queued {
        let _ = app.emit_to(WINDOW, "mcp-call", call);
    }
}

/// The page's answer to one call: the MCP `tools/call` result (content, isError).
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn mcp_reply(id: u64, result: Value, shared: State<'_, Arc<Shared>>) {
    if let Some(p) = shared.pending.lock().ok().and_then(|mut p| p.remove(&id)) {
        shared.result(&p.rpc_id, &result);
    }
}

fn no_url(path: &str) -> Result<(), String> {
    let scheme = path.split_once(':').map(|(s, _)| s).filter(|s| s.len() > 1 && s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)));
    if scheme.is_some() {
        return Err(format!("must be a local path, not a URL ({})", path.chars().take(40).collect::<String>()));
    }
    Ok(())
}

/// A path from a tool call as an absolute path: relative ones against the working directory of the client.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn mcp_resolve(path: String) -> Result<String, String> {
    no_url(&path)?;
    let p = PathBuf::from(&path);
    let abs = if p.is_absolute() { p } else { std::env::current_dir().map_err(|e| e.to_string())?.join(p) };
    Ok(abs.to_string_lossy().into_owned())
}

/// Offers an input to the page, which fetches it in blocks (`receive_block`): a large file in one message hangs `WebView2`.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn mcp_open(path: String, window: WebviewWindow, transfers: State<'_, Transfers>) -> Result<u32, String> {
    no_url(&path)?;
    std::fs::File::open(&path).map(|file| transfers.offer(window.label(), file)).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn mcp_read(path: String) -> Result<Response, String> {
    no_url(&path)?;
    std::fs::read(&path).map(Response::new).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn mcp_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn mcp_is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// Version, system and architecture for the bug report.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
fn mcp_info(app: AppHandle<Wry>) -> Value {
    json!({ "version": app.package_info().version.to_string(), "os": std::env::consts::OS, "arch": std::env::consts::ARCH })
}

fn decode(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = value.get(i + 1..i + 3).ok_or("malformed path")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "malformed path")?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "malformed path".into())
}

/// Writes an output to the path in `x-bergwork-path`: sent before in blocks (header `x-bergwork-transfer`), or a small one as
/// raw body. Through a sibling temporary file, never half a file. Overwriting is decided by the command layer (`force`); folders are created.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)]
fn mcp_write(window: WebviewWindow, request: Request<'_>, transfers: State<'_, Transfers>) -> Result<(), String> {
    let encoded = request.headers().get("x-bergwork-path").and_then(|v| v.to_str().ok()).ok_or("missing path")?;
    let path = PathBuf::from(decode(encoded)?);
    no_url(&path.to_string_lossy())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let tmp = path.with_file_name(format!(".{}.part-{}", path.file_name().and_then(|n| n.to_str()).unwrap_or("out"), std::process::id()));
    let written = match request.body() {
        InvokeBody::Raw(bytes) => std::fs::write(&tmp, bytes),
        InvokeBody::Json(_) => transfers
            .contents(window.label(), transfer::header(&request, "x-bergwork-transfer")?, |mut sent| {
                std::io::copy(&mut sent, &mut std::fs::File::create(&tmp)?).map(|_| ())
            })
            .and_then(|copied| copied),
    };
    if let Err(error) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("{}: {error}", tmp.display()));
    }
    let mut last = String::new();
    for attempt in 0..20u64 {
        match std::fs::rename(&tmp, &path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last = e.to_string();
                std::thread::sleep(Duration::from_millis(100 + attempt * 50));
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err(format!("{}: {last}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_are_refused_and_relative_paths_resolve() {
        assert!(no_url("https://example.com/a.pdf").is_err());
        assert!(no_url("file:///etc/passwd").is_err());
        assert!(no_url("C:\\Users\\a.pdf").is_ok(), "a drive letter is no scheme");
        assert!(no_url("/home/a/b.pdf").is_ok());
        let abs = mcp_resolve("x/y.pdf".into()).unwrap();
        assert!(Path::new(&abs).is_absolute());
        assert_eq!(decode("a%20b%2Fc").unwrap(), "a b/c");
    }
}
