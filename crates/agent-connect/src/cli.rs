//! The self-service commands an agent runs to connect an installed berg:work app (Rückmeldung 2026-12-21: installierte
//! Apps sollen für KI-Assistenten wie Codex oder Claude Code voll nutzbar sein):
//!
//! ```text
//! <app> --mcp-install   [claude-code|codex|claude-desktop|vscode|all] [--json]
//! <app> --mcp-uninstall [claude-code|codex|claude-desktop|vscode|all] [--json]
//! <app> --mcp-status    [--json]
//! ```
//!
//! Without a name (or with `all`) every installed assistant is meant. Exit codes are fixed (Rückmeldung 2026-12-21):
//! [`OK`] 0 done/connected, [`ERROR`] 1, [`PENDING`] 2 waiting for confirmation in the app (Projects), [`DECLINED`] 3,
//! [`MISSING`] 4 assistant not installed. `--json` prints one object with `"v": 1`; its fields only grow.

use std::path::Path;

use serde_json::{json, Value};

use crate::{Assistant, State, Target};

pub const OK: i32 = 0;
pub const ERROR: i32 = 1;
pub const PENDING: i32 = 2;
pub const DECLINED: i32 = 3;
pub const MISSING: i32 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Install,
    Uninstall,
    Status,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub action: Action,
    /// `None`: every installed assistant
    pub assistants: Option<Vec<Assistant>>,
    pub json: bool,
}

pub fn assistant(name: &str) -> Option<Assistant> {
    match name.to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claudecode" => Some(Assistant::ClaudeCode),
        "codex" => Some(Assistant::Codex),
        "claude-desktop" | "desktop" => Some(Assistant::ClaudeDesktop),
        "vscode" | "vs-code" | "code" | "copilot" => Some(Assistant::VsCode),
        _ => None,
    }
}

/// `None` when the arguments ask for none of the three commands (the app starts normally).
pub fn parse<I: IntoIterator<Item = String>>(args: I) -> Option<Result<Request, String>> {
    let args: Vec<String> = args.into_iter().collect();
    let action = args.iter().find_map(|a| match a.as_str() {
        "--mcp-install" => Some(Action::Install),
        "--mcp-uninstall" => Some(Action::Uninstall),
        "--mcp-status" => Some(Action::Status),
        _ => None,
    })?;
    let json = args.iter().any(|a| a == "--json");
    let mut names = Vec::new();
    for a in args.iter().filter(|a| !a.starts_with("--")) {
        if a == "all" {
            return Some(Ok(Request { action, assistants: None, json }));
        }
        match assistant(a) {
            Some(x) => names.push(x),
            None => return Some(Err(format!("unknown assistant „{a}“ (claude-code, codex, claude-desktop, vscode or all)"))),
        }
    }
    Some(Ok(Request { action, assistants: (!names.is_empty()).then_some(names), json }))
}

fn state_name(state: &State) -> &'static str {
    match state {
        State::Missing => "missing",
        State::Off => "off",
        State::On { .. } => "on",
        State::Manual { .. } => "manual",
    }
}

/// One assistant in `--mcp-status --json` (v1).
pub fn row(target: &Target, connected_here: bool) -> Value {
    let file = target.file.as_deref().and_then(Path::file_name).map(|f| f.to_string_lossy().into_owned());
    let mut v = json!({
        "id": target.assistant,
        "label": target.label,
        "installed": target.state != State::Missing,
        "state": state_name(&target.state),
        "connected": matches!(target.state, State::On { .. }),
        "current": matches!(target.state, State::On { current: true }),
        "connectedHere": connected_here,
        "file": file,
    });
    if let State::Manual { reason } = &target.state {
        v["reason"] = json!(reason);
    }
    v
}

/// `--mcp-status --json`
pub fn status_json(server: &str, program: &Path, rows: &[(Target, bool)]) -> Value {
    json!({ "v": 1, "server": server, "program": program.to_string_lossy(), "assistants": rows.iter().map(|(t, here)| row(t, *here)).collect::<Vec<_>>() })
}

/// `--mcp-status` as text: one line per assistant.
pub fn status_text(server: &str, rows: &[(Target, bool)]) -> String {
    let lines: Vec<String> = rows
        .iter()
        .map(|(t, _)| {
            let what = match &t.state {
                State::Missing => "not installed".to_string(),
                State::Off => "not connected".to_string(),
                State::On { current: true } => format!("connected ({server})"),
                State::On { current: false } => format!("connected to an older program file – run --mcp-install {}", serde_json::to_value(t.assistant).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()),
                State::Manual { reason } => format!("cannot be edited safely ({reason}); add the entry by hand"),
            };
            format!("{:<15} {what}", t.label)
        })
        .collect();
    lines.join("\n")
}

/// Which assistants a request means: the named ones, or every installed one.
pub fn selected(request: &Request, targets: &[Target]) -> Vec<Assistant> {
    match &request.assistants {
        Some(list) => list.clone(),
        None => targets.iter().filter(|t| t.state != State::Missing).map(|t| t.assistant).collect(),
    }
}

/// Result of one assistant in `--mcp-install/--mcp-uninstall`.
pub fn outcome(assistant: Assistant, code: i32, message: &str) -> Value {
    json!({ "id": assistant, "label": assistant.label(), "code": code, "message": message })
}

/// The exit code of a whole request: the worst of the single results (error before missing before declined/pending).
pub fn exit_code(codes: &[i32]) -> i32 {
    if codes.is_empty() {
        return MISSING;
    }
    for code in [ERROR, MISSING, DECLINED, PENDING] {
        if codes.contains(&code) {
            return code;
        }
    }
    OK
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn parses_the_three_commands() {
        assert_eq!(parse(args(&["--page", "3"])), None);
        assert_eq!(parse(args(&["--mcp-status", "--json"])), Some(Ok(Request { action: Action::Status, assistants: None, json: true })));
        assert_eq!(parse(args(&["--mcp-install", "codex", "claude"])), Some(Ok(Request { action: Action::Install, assistants: Some(vec![Assistant::Codex, Assistant::ClaudeCode]), json: false })));
        assert_eq!(parse(args(&["--mcp-uninstall", "all"])), Some(Ok(Request { action: Action::Uninstall, assistants: None, json: false })));
        assert!(matches!(parse(args(&["--mcp-install", "chatgpt"])), Some(Err(_))));
    }

    #[test]
    fn exit_codes_are_fixed() {
        assert_eq!((OK, ERROR, PENDING, DECLINED, MISSING), (0, 1, 2, 3, 4));
        assert_eq!(exit_code(&[OK, OK]), OK);
        assert_eq!(exit_code(&[OK, MISSING]), MISSING);
        assert_eq!(exit_code(&[PENDING, MISSING, ERROR]), ERROR);
        assert_eq!(exit_code(&[]), MISSING, "no assistant installed");
    }

    #[test]
    fn status_json_is_version_1() {
        let t = Target { assistant: Assistant::Codex, label: "Codex", file: Some("/home/a/.codex/config.toml".into()), method: None, state: State::On { current: true }, entry: String::new() };
        let v = status_json("bergwork-pdf", Path::new("/opt/bergwork-pdf"), &[(t, true)]);
        assert_eq!(v["v"], 1);
        assert_eq!(v["assistants"][0]["id"], "codex");
        assert_eq!(v["assistants"][0]["file"], "config.toml", "only the file name");
        assert_eq!(v["assistants"][0]["connected"], true);
    }
}
