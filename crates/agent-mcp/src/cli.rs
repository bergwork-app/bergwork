//! `bergwork-pdf --mcp-install [assistant|all]`, `--mcp-uninstall …`, `--mcp-status` (and the same for Image): an
//! agent connects the installed app by itself, no window, no dialog (no token and no network interface here; Rückmeldung
//! 2026-12-21). Same code as the button (`connect.rs`): only installed assistants, backup first, textual edits,
//! disconnect byte for byte. Exit codes and `--json` (v1): `bergwork_agent_connect::cli`.
//!
//! Call [`handle`] first in `run()`; it returns the exit code when the arguments asked for one of the commands.

use std::path::PathBuf;

use bergwork_agent_connect::cli::{self, Action, Request};
use bergwork_agent_connect::{Assistant, State};
use serde_json::{json, Value};

use crate::connect;

/// The app's data folder, as Tauri's `app_data_dir` computes it from the identifier (no app is built here).
fn data_dir(identifier: &str) -> Option<PathBuf> {
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library").join("Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
    };
    base.map(|b| b.join(identifier))
}

/// Windows: the exe is a GUI program; print to the console of the caller (a terminal), as the agent sees it.
#[cfg(windows)]
fn attach_console() {
    #[link(name = "kernel32")]
    extern "system" {
        fn AttachConsole(process: u32) -> i32;
    }
    // ATTACH_PARENT_PROCESS; fails harmlessly when stdout is a pipe already (agents) or there is no console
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

/// Runs a self-service command; `None` when the arguments ask for none (the app starts normally).
pub fn handle(identifier: &str, server: &str) -> Option<i32> {
    let request = cli::parse(std::env::args().skip(1))?;
    attach_console();
    let request = match request {
        Ok(r) => r,
        Err(message) => {
            eprintln!("{message}");
            return Some(cli::ERROR);
        }
    };
    let Some(dir) = data_dir(identifier) else {
        eprintln!("no home folder");
        return Some(cli::ERROR);
    };
    Some(run(&request, &dir, server))
}

fn status(dir: &std::path::Path, server: &str) -> Result<(String, Value, Vec<connect::View>), String> {
    let views = connect::views(dir, server)?;
    let rows: Vec<_> = views.iter().map(|v| (v.target.clone(), v.connected_here)).collect();
    Ok((cli::status_text(server, &rows), cli::status_json(server, &connect::program(), &rows), views))
}

/// The command itself (tests call it with their own data folder and `HOME`).
pub fn run(request: &Request, dir: &std::path::Path, server: &str) -> i32 {
    let (text, value, views) = match status(dir, server) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("{e}");
            return cli::ERROR;
        }
    };
    if request.action == Action::Status {
        print(request, &text, &value);
        return cli::OK;
    }
    let targets: Vec<_> = views.iter().map(|v| v.target.clone()).collect();
    let chosen = cli::selected(request, &targets);
    let mut results = Vec::new();
    let mut codes = Vec::new();
    for a in chosen {
        let state = targets.iter().find(|t| t.assistant == a).map_or(State::Missing, |t| t.state.clone());
        let (code, message) = if state == State::Missing {
            (cli::MISSING, format!("{} is not installed", a.label()))
        } else if request.action == Action::Uninstall && !matches!(state, State::On { .. }) {
            // nothing of ours there: removing is done already
            (cli::OK, format!("{} was not connected", a.label()))
        } else {
            let done = match request.action {
                Action::Install => connect::connect_in(dir, server, a).map(|()| format!("{} connected", a.label())),
                _ => connect::disconnect_in(dir, server, a).map(|()| format!("{} disconnected", a.label())),
            };
            match done {
                Ok(m) => (cli::OK, m),
                Err(e) => (cli::ERROR, format!("{}: {e}", a.label())),
            }
        };
        codes.push(code);
        results.push((a, code, message));
    }
    let code = cli::exit_code(&codes);
    let after = status(dir, server).map_or_else(|_| json!(null), |(_, v, _)| v);
    let text = if results.is_empty() { "No AI assistant is installed (Claude Code, Codex, Claude Desktop, VS Code).".to_string() } else { results.iter().map(|(_, _, m)| m.clone()).collect::<Vec<_>>().join("\n") };
    let value = json!({
        "v": 1,
        "action": if request.action == Action::Install { "install" } else { "uninstall" },
        "code": code,
        "results": results.iter().map(|(a, c, m)| cli::outcome(*a, *c, m)).collect::<Vec<_>>(),
        "status": after,
    });
    print(request, &text, &value);
    code
}

/// Assistant names for the help text.
pub fn names() -> String {
    Assistant::ALL.iter().filter_map(|a| serde_json::to_value(a).ok()).filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>().join("|")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_dir_follows_the_identifier() {
        let d = data_dir("app.bergwork.pdf").unwrap();
        assert!(d.ends_with("app.bergwork.pdf"));
        assert_eq!(names(), "claude-code|codex|claude-desktop|vscode");
    }

    #[test]
    fn install_status_uninstall_round_trip() {
        let home = std::env::temp_dir().join(format!("bw-mcp-cli-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        let config = "model = \"x\"\n";
        std::fs::write(home.join(".codex/config.toml"), config).unwrap();
        // only this test reads these variables (the round trip runs against a temporary home, never a real one)
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_CONFIG_HOME", home.join(".config"));
        std::env::set_var("PATH", "");
        std::env::remove_var("CODEX_HOME");
        std::env::remove_var("CLAUDE_CONFIG_DIR");
        let dir = home.join("data");
        let install = Request { action: Action::Install, assistants: Some(vec![Assistant::Codex, Assistant::VsCode]), json: true };
        assert_eq!(run(&install, &dir, "bergwork-pdf"), cli::MISSING, "VS Code is not installed");
        assert!(std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().contains("[mcp_servers.bergwork-pdf]"));
        assert!(!home.join(".config/Code").exists(), "no folder of a missing assistant");
        assert_eq!(run(&Request { action: Action::Status, assistants: None, json: true }, &dir, "bergwork-pdf"), cli::OK);
        let all = Request { action: Action::Install, assistants: None, json: false };
        assert_eq!(run(&all, &dir, "bergwork-pdf"), cli::OK, "all = the installed ones, reconnecting is fine");
        assert_eq!(run(&Request { action: Action::Uninstall, assistants: None, json: false }, &dir, "bergwork-pdf"), cli::OK);
        assert_eq!(std::fs::read_to_string(home.join(".codex/config.toml")).unwrap(), config, "byte for byte");
        std::fs::remove_dir_all(&home).ok();
    }
}
