//! Codex's `config.toml`: our table `[mcp_servers.<name>]` is appended as a block of its own and cut out again;
//! nothing else in the file is touched.

use crate::jsonedit::Edit;

fn header_matches(line: &str, name: &str) -> bool {
    let l = line.trim();
    l == format!("[mcp_servers.{name}]") || l == format!("[mcp_servers.\"{name}\"]")
}

/// TOML basic string (the same escapes as JSON).
pub fn string(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_default()
}

/// Byte range of our table: from its header to the next table header (or the end).
fn block(text: &str, name: &str) -> Option<(usize, usize)> {
    let mut at = 0;
    let mut start = None;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if let Some(s) = start {
            if trimmed.starts_with('[') {
                return Some((s, at));
            }
        } else if header_matches(line, name) {
            start = Some(at);
        }
        at += line.len();
    }
    start.map(|s| (s, text.len()))
}

/// The `command = "…"` of our table, if the table is there.
pub fn find_command(text: &str, name: &str) -> Option<Option<String>> {
    let (s, e) = block(text, name)?;
    Some(text[s..e].lines().find_map(|l| {
        let l = l.trim();
        let rest = l.strip_prefix("command")?.trim_start().strip_prefix('=')?.trim();
        serde_json::from_str::<String>(rest).ok().or_else(|| rest.strip_prefix('\'')?.strip_suffix('\'').map(str::to_string))
    }))
}

pub fn render(name: &str, command: &str, args: &[String], env: &[(String, String)]) -> String {
    let args = args.iter().map(|a| string(a)).collect::<Vec<_>>().join(", ");
    let env = env.iter().map(|(k, v)| format!("{k} = {}", string(v))).collect::<Vec<_>>().join(", ");
    let env = if env.is_empty() { String::new() } else { format!("env = {{ {env} }}\n") };
    format!("[mcp_servers.{name}]\ncommand = {}\nargs = [{args}]\n{env}", string(command))
}

/// Appends the table (after one blank line). Errors when it is there already.
pub fn insert(text: &str, block_text: &str, name: &str) -> Result<Edit, String> {
    if block(text, name).is_some() {
        return Err(format!("[mcp_servers.{name}] is already there"));
    }
    let lead = if text.is_empty() || text.ends_with("\n\n") {
        ""
    } else if text.ends_with('\n') {
        "\n"
    } else {
        "\n\n"
    };
    Ok(Edit { at: text.len(), replaced: String::new(), inserted: format!("{lead}{block_text}") })
}

/// Cuts our table out (structurally, with the blank line before it).
pub fn remove(text: &str, name: &str) -> Option<String> {
    let (mut s, e) = block(text, name)?;
    while s > 0 && text[..s].ends_with("\n\n") {
        s -= 1;
    }
    Some(format!("{}{}", &text[..s], &text[e..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_and_removes_only_our_table() {
        let original = "model = \"gpt-6\"\n\n[mcp_servers.other]\ncommand = \"x\"  # mine\n";
        let ours = render("bergwork-projects", "C:\\Program Files\\b\\bergwork-projects.exe", &["--mcp-stdio".into()], &[("BERGWORK_CLIENT_NAME".into(), "Codex".into())]);
        let edit = insert(original, &ours, "bergwork-projects").unwrap();
        let changed = edit.apply(original);
        assert!(changed.starts_with(original));
        assert_eq!(find_command(&changed, "bergwork-projects"), Some(Some("C:\\Program Files\\b\\bergwork-projects.exe".into())));
        assert_eq!(edit.undo(&changed).unwrap(), original);
        assert_eq!(remove(&changed, "bergwork-projects").unwrap(), original);
        assert!(insert(&changed, &ours, "bergwork-projects").is_err());
        for text in ["", "a = 1", "a = 1\n", "a = 1\n\n"] {
            let e = insert(text, &ours, "bergwork-projects").unwrap();
            assert_eq!(e.undo(&e.apply(text)).unwrap(), text);
        }
        // a table that follows ours stays
        let middle = format!("{ours}\n[profiles.x]\nmodel = \"y\"\n");
        assert_eq!(remove(&middle, "bergwork-projects").unwrap(), "[profiles.x]\nmodel = \"y\"\n");
    }
}
