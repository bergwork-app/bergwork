//! „Connect AI assistant“ for the berg:work apps: adds the app as an MCP server (stdio: the app's own executable with
//! `--mcp-stdio`) to Claude Code, Codex, Claude Desktop and VS Code, and removes exactly that entry again.
//!
//! Rules (Leitstand Projects, 2026-12-21): only assistants that are installed (no config folder is created); a backup
//! of the foreign file before every write; textual edits that keep every other byte (JSON, JSONC and TOML alike);
//! atomic writes, retried while the assistant holds the file open (Windows); disconnecting undoes our edit byte for
//! byte when the file still contains it. No token goes into any file: the app hands the bridge its token through the
//! system keychain.

pub mod cli;
pub mod jsonedit;
pub mod tomledit;

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub use jsonedit::Edit;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Assistant {
    ClaudeCode,
    Codex,
    ClaudeDesktop,
    #[serde(rename = "vscode", alias = "vs-code")] // 0.1.97 wrote vs-code
    VsCode,
}

impl Assistant {
    pub const ALL: [Assistant; 4] = [Assistant::ClaudeCode, Assistant::Codex, Assistant::ClaudeDesktop, Assistant::VsCode];

    pub fn label(self) -> &'static str {
        match self {
            Assistant::ClaudeCode => "Claude Code",
            Assistant::Codex => "Codex",
            Assistant::ClaudeDesktop => "Claude Desktop",
            Assistant::VsCode => "VS Code",
        }
    }

    fn slug(self) -> &'static str {
        match self {
            Assistant::ClaudeCode => "claude-code",
            Assistant::Codex => "codex",
            Assistant::ClaudeDesktop => "claude-desktop",
            Assistant::VsCode => "vscode",
        }
    }
}

/// Where the assistants live: the user's folders and `PATH`, from the environment (tests pass their own).
#[derive(Debug, Clone)]
pub struct Env {
    pub home: PathBuf,
    /// Windows `%APPDATA%`
    pub appdata: Option<PathBuf>,
    /// Linux `$XDG_CONFIG_HOME`
    pub xdg_config: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    /// `$CLAUDE_CONFIG_DIR`: Claude Code then keeps `.claude.json` there instead of in the home folder
    pub claude_config: Option<PathBuf>,
    pub path: Option<std::ffi::OsString>,
}

impl Env {
    pub fn current() -> Option<Env> {
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)?;
        Some(Env {
            home,
            appdata: std::env::var_os("APPDATA").map(PathBuf::from),
            xdg_config: std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from),
            codex_home: std::env::var_os("CODEX_HOME").map(PathBuf::from),
            claude_config: std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from),
            path: std::env::var_os("PATH"),
        })
    }

    /// The per-user configuration folder of a desktop app (`Claude`, `Code/User`).
    fn app_config(&self, rel: &str) -> PathBuf {
        if cfg!(windows) {
            self.appdata.clone().unwrap_or_else(|| self.home.join("AppData").join("Roaming")).join(rel)
        } else if cfg!(target_os = "macos") {
            self.home.join("Library").join("Application Support").join(rel)
        } else {
            self.xdg_config.clone().unwrap_or_else(|| self.home.join(".config")).join(rel)
        }
    }

    /// `claude` on `PATH` or in the places its installers use.
    pub fn claude_cli(&self) -> Option<PathBuf> {
        self.claude_clis().into_iter().next()
    }

    fn claude_clis(&self) -> Vec<PathBuf> {
        let names: &[&str] = if cfg!(windows) { &["claude.exe", "claude.cmd"] } else { &["claude"] };
        let mut dirs: Vec<PathBuf> = self.path.as_ref().map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
        dirs.push(self.home.join(".local").join("bin"));
        dirs.push(self.home.join(".claude").join("local"));
        dirs.into_iter().flat_map(|d| names.iter().map(move |n| d.join(n))).filter(|p| p.is_file()).collect()
    }
}

/// How an assistant takes the entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Method {
    /// `claude mcp add-json … --scope user`
    Cli { program: PathBuf },
    /// A JSON(C) file, member `container.name`
    Json { container: &'static str },
    Toml,
}

/// The MCP server an app offers.
#[derive(Debug, Clone)]
pub struct Server {
    /// Entry name, e.g. `bergwork-projects`
    pub name: String,
    pub command: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

impl Server {
    /// The entry as JSON (Claude Desktop, `~/.claude.json`; VS Code and the Claude CLI also want `type`).
    pub fn json(&self, with_type: bool) -> Vec<(String, serde_json::Value)> {
        let mut m = Vec::new();
        if with_type {
            m.push(("type".into(), "stdio".into()));
        }
        m.push(("command".into(), self.command.to_string_lossy().into_owned().into()));
        m.push(("args".into(), self.args.clone().into()));
        if !self.env.is_empty() {
            m.push(("env".into(), serde_json::Value::Object(self.env.iter().map(|(k, v)| (k.clone(), v.clone().into())).collect())));
        }
        m
    }

    /// The entry as one JSON object text (keys in the order above).
    pub fn json_text(&self, with_type: bool) -> String {
        let body = self.json(with_type).iter().map(|(k, v)| format!("{}:{}", serde_json::Value::from(k.as_str()), v)).collect::<Vec<_>>().join(",");
        format!("{{{body}}}")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum State {
    /// not installed on this computer
    Missing,
    Off,
    /// our entry is there; `current` = it starts this very program
    On { current: bool },
    /// the file cannot be edited safely (not JSON(C), container is not an object); `entry` is shown to copy by hand
    Manual { reason: String },
}

/// What the dialog shows per assistant.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub assistant: Assistant,
    pub label: &'static str,
    pub file: Option<PathBuf>,
    pub method: Option<Method>,
    pub state: State,
    /// Exactly what is written (the entry, or the command line for the Claude CLI)
    pub entry: String,
}

/// What a connection changed, kept by the app to undo it exactly.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub assistant: Assistant,
    pub file: Option<PathBuf>,
    pub edit: Option<Edit>,
    pub created_file: bool,
    pub backup: Option<PathBuf>,
    pub command: PathBuf,
}

fn locate(env: &Env, a: Assistant) -> Option<(Option<PathBuf>, Method)> {
    match a {
        Assistant::ClaudeCode => {
            let file = env.claude_config.as_ref().unwrap_or(&env.home).join(".claude.json");
            if let Some(program) = env.claude_cli() {
                return Some((file.is_file().then_some(file), Method::Cli { program }));
            }
            let exists = file.is_file();
            exists.then_some((Some(file), Method::Json { container: "mcpServers" }))
        }
        Assistant::Codex => {
            let dir = env.codex_home.clone().unwrap_or_else(|| env.home.join(".codex"));
            dir.is_dir().then(|| (Some(dir.join("config.toml")), Method::Toml))
        }
        Assistant::ClaudeDesktop => {
            let dir = env.app_config("Claude");
            dir.is_dir().then(|| (Some(dir.join("claude_desktop_config.json")), Method::Json { container: "mcpServers" }))
        }
        Assistant::VsCode => {
            let dir = env.app_config(&format!("Code{}User", std::path::MAIN_SEPARATOR));
            dir.is_dir().then(|| (Some(dir.join("mcp.json")), Method::Json { container: "servers" }))
        }
    }
}

fn read(file: &Path) -> Result<String, String> {
    match std::fs::read(file) {
        Ok(bytes) => String::from_utf8(bytes).map_err(|_| format!("{} is not UTF-8", file.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("{}: {e}", file.display())),
    }
}

fn same_program(a: &str, b: &Path) -> bool {
    let b = b.to_string_lossy();
    if cfg!(windows) {
        a.eq_ignore_ascii_case(&b)
    } else {
        a == b
    }
}

fn entry_text(server: &Server, method: &Method) -> String {
    match method {
        Method::Cli { .. } => format!(
            "claude mcp add-json {} '{}' --scope user",
            server.name,
            server.json_text(true)
        ),
        Method::Json { container } => {
            let lines = server.json(*container == "servers").iter().map(|(k, v)| format!("    \"{k}\": {v}")).collect::<Vec<_>>().join(",\n");
            format!("\"{container}\": {{\n  \"{}\": {{\n{lines}\n  }}\n}}", server.name)
        }
        Method::Toml => tomledit::render(&server.name, &server.command.to_string_lossy(), &server.args, &server.env),
    }
}

/// State of one assistant on this computer.
pub fn target(env: &Env, server: &Server, a: Assistant) -> Target {
    let Some((file, method)) = locate(env, a) else {
        return Target { assistant: a, label: a.label(), file: None, method: None, state: State::Missing, entry: String::new() };
    };
    let entry = entry_text(server, &method);
    let state = match (&method, &file) {
        (Method::Toml, Some(f)) => match read(f) {
            Ok(text) => match tomledit::find_command(&text, &server.name) {
                Some(cmd) => State::On { current: cmd.is_some_and(|c| same_program(&c, &server.command)) },
                None => State::Off,
            },
            Err(reason) => State::Manual { reason },
        },
        (Method::Json { .. } | Method::Cli { .. }, Some(f)) => {
            let container = if let Method::Json { container } = &method { container } else { &"mcpServers" };
            match read(f) {
                Ok(text) => match jsonedit::find(&text, container, &server.name) {
                    Ok(Some(value)) => {
                        let cmd = serde_json::from_str::<serde_json::Value>(value).ok().and_then(|v| v.get("command").and_then(|c| c.as_str().map(str::to_string)));
                        State::On { current: cmd.is_some_and(|c| same_program(&c, &server.command)) }
                    }
                    Ok(None) => State::Off,
                    Err(_) if matches!(method, Method::Cli { .. }) => State::Off,
                    Err(e) => State::Manual { reason: format!("not JSON at byte {}", e.0) },
                },
                Err(reason) => State::Manual { reason },
            }
        }
        _ => State::Off,
    };
    Target { assistant: a, label: a.label(), file, method: Some(method), state, entry }
}

pub fn targets(env: &Env, server: &Server) -> Vec<Target> {
    Assistant::ALL.iter().map(|a| target(env, server, *a)).collect()
}

fn stamp() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    secs.to_string()
}

/// Copy of the foreign file before we write it (`None` when it does not exist yet).
fn backup(file: &Path, backups: &Path, a: Assistant) -> Result<Option<PathBuf>, String> {
    if !file.is_file() {
        return Ok(None);
    }
    std::fs::create_dir_all(backups).map_err(|e| format!("{}: {e}", backups.display()))?;
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("bak");
    // never over an earlier backup: reconnecting writes twice within a second, and the first copy is the original
    let base = format!("{}-{}", a.slug(), stamp());
    let target = std::iter::once(backups.join(format!("{base}.{ext}")))
        .chain((2..1000).map(|n| backups.join(format!("{base}-{n}.{ext}"))))
        .find(|p| !p.exists())
        .ok_or("too many backups")?;
    std::fs::copy(file, &target).map_err(|e| format!("{}: {e}", target.display()))?;
    Ok(Some(target))
}

/// Writes next to the file, then renames over it; retried while another program holds it (Windows). Never leaves a
/// half-written file: on failure the temporary file is removed and the original stays.
pub fn write_atomic(file: &Path, text: &str) -> Result<(), String> {
    let tmp = file.with_extension(format!("{}.bergwork-tmp", file.extension().and_then(|e| e.to_str()).unwrap_or("")));
    std::fs::write(&tmp, text).map_err(|e| format!("{}: {e}", tmp.display()))?;
    if let Ok(meta) = std::fs::metadata(file) {
        let _ = std::fs::set_permissions(&tmp, meta.permissions());
    }
    let mut last = String::new();
    for attempt in 0..20 {
        match std::fs::rename(&tmp, file) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last = e.to_string();
                std::thread::sleep(Duration::from_millis(100 + attempt * 50));
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err(format!("{}: {last}", file.display()))
}

/// Runs `claude`. A found file that cannot be started at all (a leftover of an old install in front of the real one)
/// does not count: the next one on the list is tried. A refusal by Claude Code itself is final.
fn run_claude(env: &Env, args: &[&str]) -> Result<(), String> {
    let mut last = "claude not found".to_string();
    for program in env.claude_clis() {
        // Arguments are passed as a list (no shell), so paths with spaces need no quoting on Windows either.
        match std::process::Command::new(&program).args(args).output() {
            Ok(out) if out.status.success() => return Ok(()),
            Ok(out) => return Err(String::from_utf8_lossy(&out.stderr).trim().chars().take(400).collect()),
            Err(e) => last = format!("{}: {e}", program.display()),
        }
    }
    Err(last)
}

/// Adds the entry. `backups` is a folder of the app (never next to the foreign file).
pub fn connect(env: &Env, server: &Server, a: Assistant, backups: &Path) -> Result<Record, String> {
    let t = target(env, server, a);
    let (Some(method), file) = (t.method.clone(), t.file.clone()) else {
        return Err(format!("{} is not installed", a.label()));
    };
    if let State::Manual { reason } = &t.state {
        return Err(reason.clone());
    }
    if matches!(t.state, State::On { .. }) {
        disconnect_unrecorded(env, server, a, backups)?;
    }
    let saved = match &file {
        Some(f) => backup(f, backups, a)?,
        None => None,
    };
    match method {
        Method::Cli { .. } => {
            let json = server.json_text(true);
            run_claude(env, &["mcp", "add-json", &server.name, &json, "--scope", "user"])?;
            Ok(Record { assistant: a, file, edit: None, created_file: false, backup: saved, command: server.command.clone() })
        }
        Method::Json { container } => {
            let f = file.ok_or("no file")?;
            let text = read(&f)?;
            let edit = jsonedit::insert(&text, container, &server.name, &server.json(container == "servers"))?;
            write_atomic(&f, &edit.apply(&text))?;
            Ok(Record { assistant: a, created_file: text.is_empty() && saved.is_none(), file: Some(f), edit: Some(edit), backup: saved, command: server.command.clone() })
        }
        Method::Toml => {
            let f = file.ok_or("no file")?;
            let text = read(&f)?;
            let edit = tomledit::insert(&text, &t.entry, &server.name)?;
            write_atomic(&f, &edit.apply(&text))?;
            Ok(Record { assistant: a, created_file: text.is_empty() && saved.is_none(), file: Some(f), edit: Some(edit), backup: saved, command: server.command.clone() })
        }
    }
}

/// Removes an entry this app made: byte for byte when the file still has our text, else only our member/table.
pub fn disconnect(env: &Env, server: &Server, record: &Record, backups: &Path) -> Result<(), String> {
    let a = record.assistant;
    let t = target(env, server, a);
    if let Some(Method::Cli { .. }) = &t.method {
        if record.edit.is_none() {
            // Claude Code writes its file itself; we keep a copy of what was there
            if let Some(f) = &t.file {
                backup(f, backups, a)?;
            }
            return run_claude(env, &["mcp", "remove", &server.name, "--scope", "user"]);
        }
    }
    let Some(f) = record.file.clone() else { return Ok(()) };
    let text = read(&f)?;
    let undone = record.edit.as_ref().and_then(|e| e.undo(&text));
    let next = match undone {
        Some(t) => Some(t),
        None => structural_remove(t.method.as_ref(), &text, &server.name)?,
    };
    let Some(next) = next else { return Ok(()) };
    backup(&f, backups, a)?;
    if record.created_file && next.trim().is_empty() {
        return std::fs::remove_file(&f).map_err(|e| format!("{}: {e}", f.display()));
    }
    write_atomic(&f, &next)
}

fn structural_remove(method: Option<&Method>, text: &str, name: &str) -> Result<Option<String>, String> {
    match method {
        Some(Method::Toml) => Ok(tomledit::remove(text, name)),
        Some(Method::Json { container }) => jsonedit::remove(text, container, name),
        Some(Method::Cli { .. }) => jsonedit::remove(text, "mcpServers", name),
        None => Ok(None),
    }
}

/// An entry of ours without a record (an earlier install, another path): removed structurally before reconnecting.
fn disconnect_unrecorded(env: &Env, server: &Server, a: Assistant, backups: &Path) -> Result<(), String> {
    let t = target(env, server, a);
    if let Some(Method::Cli { .. }) = &t.method {
        if let Some(f) = &t.file {
            backup(f, backups, a)?;
        }
        return run_claude(env, &["mcp", "remove", &server.name, "--scope", "user"]);
    }
    let Some(f) = t.file else { return Ok(()) };
    let text = read(&f)?;
    if let Some(next) = structural_remove(t.method.as_ref(), &text, &server.name)? {
        backup(&f, backups, a)?;
        write_atomic(&f, &next)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bw-connect-{name}-{}-{}", std::process::id(), stamp()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn env(home: &Path) -> Env {
        Env { home: home.into(), appdata: Some(home.join("AppData")), xdg_config: Some(home.join(".config")), codex_home: None, claude_config: None, path: Some("".into()) }
    }

    fn server(command: &str) -> Server {
        Server { name: "bergwork-projects".into(), command: command.into(), args: vec!["--mcp-stdio".into()], env: vec![("BERGWORK_CLIENT_NAME".into(), "Codex".into())] }
    }

    #[test]
    fn only_installed_assistants_and_no_new_folders() {
        let home = temp("missing");
        let s = server("/opt/b/bergwork-projects");
        assert!(targets(&env(&home), &s).iter().all(|t| t.state == State::Missing));
        assert!(connect(&env(&home), &s, Assistant::Codex, &home.join("backups")).is_err());
        assert!(!home.join(".codex").exists(), "no ~/.codex out of nothing");
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn connect_and_disconnect_restore_every_byte() {
        let home = temp("roundtrip");
        let e = env(&home);
        let backups = home.join("app-data").join("agent-backups");
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::write(home.join(".codex/config.toml"), "model = \"x\"\n[mcp_servers.mine]\ncommand = \"m\"\n").unwrap();
        let desktop = e.app_config("Claude");
        std::fs::create_dir_all(&desktop).unwrap();
        let desktop_text = "{\n    \"mcpServers\": {\n        \"mine\": { \"command\": \"m\" }\n    },\n    \"other\": true\n}\n";
        std::fs::write(desktop.join("claude_desktop_config.json"), desktop_text).unwrap();
        let vscode = e.app_config(&format!("Code{}User", std::path::MAIN_SEPARATOR));
        std::fs::create_dir_all(&vscode).unwrap();
        std::fs::write(home.join(".claude.json"), "{\"numStartups\":3}").unwrap();

        let s = server("C:\\Program Files\\berg-work Projects\\bergwork-projects.exe");
        let originals: Vec<(Assistant, PathBuf, Option<String>)> = Assistant::ALL
            .iter()
            .map(|a| {
                let f = target(&e, &s, *a).file.unwrap();
                (*a, f.clone(), std::fs::read_to_string(&f).ok())
            })
            .collect();
        let mut records = Vec::new();
        for a in Assistant::ALL {
            assert_eq!(target(&e, &s, a).state, State::Off, "{a:?}");
            records.push(connect(&e, &s, a, &backups).unwrap());
            assert_eq!(target(&e, &s, a).state, State::On { current: true }, "{a:?}");
        }
        // a moved program (AppImage) shows up as not current
        assert_eq!(target(&e, &server("/elsewhere/bergwork-projects"), Assistant::Codex).state, State::On { current: false });
        // no token anywhere
        for (_, f, _) in &originals {
            assert!(!std::fs::read_to_string(f).unwrap().contains("bwp_"));
        }
        assert!(std::fs::read_dir(&backups).unwrap().count() >= 3, "backups before writing");
        for r in &records {
            disconnect(&e, &s, r, &backups).unwrap();
        }
        for (a, f, before) in originals {
            assert_eq!(std::fs::read_to_string(&f).ok(), before, "{a:?} must be byte-identical after disconnecting");
        }
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn a_reconnect_keeps_the_backup_of_the_original() {
        let home = temp("backup");
        let e = env(&home);
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        let file = home.join(".codex/config.toml");
        std::fs::write(&file, "model = \"x\"\n").unwrap();
        let backups = home.join("b");
        let s = server("/opt/bergwork-projects");
        for _ in 0..3 {
            connect(&e, &s, Assistant::Codex, &backups).unwrap();
        }
        let copies: Vec<String> = std::fs::read_dir(&backups).unwrap().map(|f| std::fs::read_to_string(f.unwrap().path()).unwrap()).collect();
        assert_eq!(copies.len(), 5, "one copy per write, none overwritten");
        assert!(copies.iter().any(|c| c == "model = \"x\"\n"), "the original is among them");
        std::fs::remove_dir_all(&home).ok();
    }

    /// Claude Code changes its own file: a stand-in `claude` that rewrites the whole file, as the real one may.
    #[cfg(unix)]
    #[test]
    fn claude_code_goes_through_its_cli_with_a_backup_before_each_call() {
        use std::os::unix::fs::PermissionsExt;
        let home = temp("claude-cli");
        let config = home.join("cfg");
        std::fs::create_dir_all(home.join(".local/bin")).unwrap();
        std::fs::create_dir_all(&config).unwrap();
        let cli = home.join(".local/bin/claude");
        let file = config.join(".claude.json");
        let script = format!(
            "#!/bin/sh\nif [ \"$2\" = add-json ]; then printf '{{\"mcpServers\":{{\"%s\":%s}}}}' \"$3\" \"$4\" > '{0}'; else printf '{{}}' > '{0}'; fi\n",
            file.display()
        );
        std::fs::write(&cli, script).unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(&file, "{ \"numStartups\": 3 }").unwrap();
        // a broken `claude` in front of the real one (as on a machine with a leftover npm stub)
        let broken = home.join("broken");
        std::fs::create_dir_all(&broken).unwrap();
        std::fs::write(broken.join("claude"), "not a program").unwrap();
        std::fs::set_permissions(broken.join("claude"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let e = Env { claude_config: Some(config), path: Some(broken.into()), ..env(&home) };
        let backups = home.join("b");
        let s = server("/opt/berg work/bergwork-projects");
        let r = connect(&e, &s, Assistant::ClaudeCode, &backups).unwrap();
        assert_eq!(target(&e, &s, Assistant::ClaudeCode).state, State::On { current: true }, "read where CLAUDE_CONFIG_DIR points");
        assert_eq!(std::fs::read_to_string(r.backup.as_ref().unwrap()).unwrap(), "{ \"numStartups\": 3 }");
        disconnect(&e, &s, &r, &backups).unwrap();
        assert_eq!(target(&e, &s, Assistant::ClaudeCode).state, State::Off);
        assert_eq!(std::fs::read_dir(&backups).unwrap().count(), 2, "before adding and before removing");
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn records_of_0_1_97_are_still_read() {
        let r: Record = serde_json::from_str(r#"{"assistant":"vs-code","file":null,"edit":null,"createdFile":false,"backup":null,"command":"/x"}"#).unwrap();
        assert_eq!(r.assistant, Assistant::VsCode);
        assert_eq!(serde_json::to_value(r.assistant).unwrap(), "vscode");
    }

    #[test]
    fn jsonc_with_comments_is_edited_in_place_and_broken_files_are_left_alone() {
        let home = temp("jsonc");
        let e = env(&home);
        let vscode = e.app_config(&format!("Code{}User", std::path::MAIN_SEPARATOR));
        std::fs::create_dir_all(&vscode).unwrap();
        let text = "{\n  // mine\n  \"servers\": {\n    \"a\": { \"command\": \"a\" }, // first\n  },\n}\n";
        std::fs::write(vscode.join("mcp.json"), text).unwrap();
        let s = server("/opt/bergwork-projects");
        let r = connect(&e, &s, Assistant::VsCode, &home.join("b")).unwrap();
        let changed = std::fs::read_to_string(vscode.join("mcp.json")).unwrap();
        assert!(changed.contains("// mine") && changed.contains("// first") && changed.contains("\"type\": \"stdio\""), "{changed}");
        disconnect(&e, &s, &r, &home.join("b")).unwrap();
        assert_eq!(std::fs::read_to_string(vscode.join("mcp.json")).unwrap(), text);
        std::fs::write(vscode.join("mcp.json"), "{ \"servers\": ").unwrap();
        assert!(matches!(target(&e, &s, Assistant::VsCode).state, State::Manual { .. }));
        assert!(connect(&e, &s, Assistant::VsCode, &home.join("b")).is_err());
        assert_eq!(std::fs::read_to_string(vscode.join("mcp.json")).unwrap(), "{ \"servers\": ", "untouched");
        std::fs::remove_dir_all(&home).ok();
    }
}
