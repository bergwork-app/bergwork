//! Textual edits of JSON and JSONC (comments, trailing commas) configuration files: one member is added to or cut
//! out of an object, every other byte stays as it was. A small scanner finds objects and member positions; values are
//! never re-serialised. Indentation of the new member follows the file.

/// A member of an object: byte positions of its key and value.
#[derive(Debug, Clone)]
pub struct Member {
    pub key: String,
    pub key_start: usize,
    pub val_start: usize,
    pub val_end: usize,
}

/// An object: positions of `{` and `}` and its members.
#[derive(Debug, Clone)]
pub struct Obj {
    pub open: usize,
    pub close: usize,
    pub members: Vec<Member>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ParseError(pub usize);

fn skip(s: &[u8], mut i: usize) -> usize {
    loop {
        while i < s.len() && s[i].is_ascii_whitespace() {
            i += 1;
        }
        if s.get(i) == Some(&b'/') && s.get(i + 1) == Some(&b'/') {
            while i < s.len() && s[i] != b'\n' {
                i += 1;
            }
        } else if s.get(i) == Some(&b'/') && s.get(i + 1) == Some(&b'*') {
            i += 2;
            while i + 1 < s.len() && !(s[i] == b'*' && s[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(s.len());
        } else {
            return i;
        }
    }
}

fn string_end(s: &[u8], i: usize) -> Result<usize, ParseError> {
    let mut j = i + 1;
    while j < s.len() {
        match s[j] {
            b'\\' => j += 2,
            b'"' => return Ok(j + 1),
            _ => j += 1,
        }
    }
    Err(ParseError(i))
}

fn unescape(raw: &str) -> String {
    serde_json::from_str::<String>(raw).unwrap_or_else(|_| raw.trim_matches('"').to_string())
}

/// End of the value that starts at `i` (after whitespace).
pub fn value_end(s: &[u8], i: usize) -> Result<usize, ParseError> {
    match s.get(i) {
        Some(b'{') => object(s, i).map(|o| o.close + 1),
        Some(b'[') => {
            let mut j = skip(s, i + 1);
            if s.get(j) == Some(&b']') {
                return Ok(j + 1);
            }
            loop {
                j = skip(s, value_end(s, j)?);
                match s.get(j) {
                    Some(b',') => {
                        j = skip(s, j + 1);
                        if s.get(j) == Some(&b']') {
                            return Ok(j + 1);
                        }
                    }
                    Some(b']') => return Ok(j + 1),
                    _ => return Err(ParseError(j)),
                }
            }
        }
        Some(b'"') => string_end(s, i),
        Some(c) if c.is_ascii_digit() || *c == b'-' || c.is_ascii_alphabetic() => {
            let mut j = i;
            while j < s.len() && (s[j].is_ascii_alphanumeric() || b"+-.".contains(&s[j])) {
                j += 1;
            }
            Ok(j)
        }
        _ => Err(ParseError(i)),
    }
}

/// The object whose `{` is at `i`.
pub fn object(s: &[u8], i: usize) -> Result<Obj, ParseError> {
    if s.get(i) != Some(&b'{') {
        return Err(ParseError(i));
    }
    let mut members = Vec::new();
    let mut j = skip(s, i + 1);
    loop {
        match s.get(j) {
            Some(b'}') => return Ok(Obj { open: i, close: j, members }),
            Some(b'"') => {
                let key_end = string_end(s, j)?;
                let key = unescape(std::str::from_utf8(&s[j..key_end]).map_err(|_| ParseError(j))?);
                let colon = skip(s, key_end);
                if s.get(colon) != Some(&b':') {
                    return Err(ParseError(colon));
                }
                let val_start = skip(s, colon + 1);
                let val_end = value_end(s, val_start)?;
                members.push(Member { key, key_start: j, val_start, val_end });
                j = skip(s, val_end);
                match s.get(j) {
                    Some(b',') => j = skip(s, j + 1),
                    Some(b'}') => {}
                    _ => return Err(ParseError(j)),
                }
            }
            _ => return Err(ParseError(j)),
        }
    }
}

/// The top-level object of a file (`None` for an empty file).
pub fn root(text: &str) -> Result<Option<Obj>, ParseError> {
    let s = text.as_bytes();
    let i = skip(s, 0);
    if i >= s.len() {
        return Ok(None);
    }
    let obj = object(s, i)?;
    if skip(s, obj.close + 1) != s.len() {
        return Err(ParseError(obj.close + 1));
    }
    Ok(Some(obj))
}

fn line_indent(text: &str, pos: usize) -> &str {
    let start = text[..pos].rfind('\n').map_or(0, |n| n + 1);
    let line = &text[start..pos];
    &line[..line.len() - line.trim_start().len()]
}

/// One indentation step of the file (the indent of the first top-level member), two spaces by default.
fn unit(text: &str, top: &Obj) -> String {
    top.members.first().map(|m| line_indent(text, m.key_start).to_string()).filter(|u| !u.is_empty()).unwrap_or_else(|| "  ".into())
}

/// `"key": value` written with the file's indentation; `value` is a JSON object rendered member per line.
/// Members of an entry, in the order they are written.
pub type Fields = [(String, serde_json::Value)];

fn render(key: &str, value: &Fields, indent: &str, unit: &str) -> String {
    let inner = format!("{indent}{unit}");
    let lines: Vec<String> = value.iter().map(|(k, v)| format!("{inner}{}: {}", json_string(k), inline(v))).collect();
    format!("{}: {{\n{}\n{indent}}}", json_string(key), lines.join(",\n"))
}

fn json_string(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_default()
}

/// A value on one line with a space after `:` and `,` (as people write `"args": ["--mcp-stdio"]`).
fn inline(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::Array(items) => format!("[{}]", items.iter().map(inline).collect::<Vec<_>>().join(", ")),
        serde_json::Value::Object(map) => {
            if map.is_empty() {
                "{}".into()
            } else {
                format!("{{ {} }}", map.iter().map(|(k, v)| format!("{}: {}", json_string(k), inline(v))).collect::<Vec<_>>().join(", "))
            }
        }
        other => other.to_string(),
    }
}

/// A textual edit: `replaced` (at `at`) becomes `inserted`. Kept so that the edit can be undone byte for byte.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Edit {
    pub at: usize,
    pub replaced: String,
    pub inserted: String,
}

impl Edit {
    pub fn apply(&self, text: &str) -> String {
        format!("{}{}{}", &text[..self.at], self.inserted, &text[self.at + self.replaced.len()..])
    }

    /// Undo: the inserted text, found exactly once, goes back to what it replaced.
    pub fn undo(&self, text: &str) -> Option<String> {
        if text.matches(&self.inserted).count() != 1 {
            return None;
        }
        let at = text.find(&self.inserted)?;
        Some(format!("{}{}{}", &text[..at], self.replaced, &text[at + self.inserted.len()..]))
    }
}

/// The member `container.name` (its value), if the file has it.
pub fn find<'a>(text: &'a str, container: &str, name: &str) -> Result<Option<&'a str>, ParseError> {
    let Some(top) = root(text)? else { return Ok(None) };
    let Some(c) = top.members.iter().find(|m| m.key == container) else { return Ok(None) };
    let s = text.as_bytes();
    if s.get(c.val_start) != Some(&b'{') {
        return Ok(None);
    }
    let obj = object(s, c.val_start)?;
    Ok(obj.members.iter().find(|m| m.key == name).map(|m| &text[m.val_start..m.val_end]))
}

/// Adds `container.name = value` (an object). The container is created at the end of the top-level object when it is
/// missing; an empty file becomes a new object. Errors when the member exists or the file is not JSON(C).
pub fn insert(text: &str, container: &str, name: &str, value: &Fields) -> Result<Edit, String> {
    let s = text.as_bytes();
    let Some(top) = root(text).map_err(|e| format!("not JSON at byte {}", e.0))? else {
        // an empty (or new) file: `{ "container": { "name": { … } } }`
        let member = render(name, value, "    ", "  ");
        return Ok(Edit { at: 0, replaced: text.to_string(), inserted: format!("{{\n  {}: {{\n    {member}\n  }}\n}}\n", json_string(container)) });
    };
    let unit = unit(text, &top);
    let into = |obj: &Obj, indent: &str, key: &str, rendered_value: &dyn Fn(&str) -> String| -> Edit {
        let member_indent = obj.members.first().map_or_else(|| format!("{indent}{unit}"), |m| line_indent(text, m.key_start).to_string());
        let body = rendered_value(&member_indent);
        if let Some(last) = obj.members.last() {
            // after the last value, or after a trailing comma that is already there
            let after = skip(s, last.val_end);
            if s.get(after) == Some(&b',') {
                // a comment at the end of that line belongs to the entry before ours: go behind it
                let line_end = text[after + 1..].find('\n').map_or(text.len(), |n| after + 1 + n);
                let rest = text[after + 1..line_end].trim_start();
                let at = if rest.starts_with("//") { line_end - usize::from(text[..line_end].ends_with('\r')) } else { after + 1 };
                Edit { at, replaced: String::new(), inserted: format!("\n{member_indent}{key}: {body},") }
            } else {
                Edit { at: last.val_end, replaced: String::new(), inserted: format!(",\n{member_indent}{key}: {body}") }
            }
        } else {
            let interior = &text[obj.open + 1..obj.close];
            if interior.trim().is_empty() {
                Edit { at: obj.open + 1, replaced: interior.to_string(), inserted: format!("\n{member_indent}{key}: {body}\n{indent}") }
            } else {
                Edit { at: obj.open + 1, replaced: String::new(), inserted: format!("\n{member_indent}{key}: {body}") }
            }
        }
    };
    let value_body = |indent: &str| render(name, value, indent, &unit).split_once(": ").map(|x| x.1.to_string()).unwrap_or_default();
    if let Some(c) = top.members.iter().find(|m| m.key == container) {
        if s.get(c.val_start) != Some(&b'{') {
            return Err(format!("\"{container}\" is not an object"));
        }
        let obj = object(s, c.val_start).map_err(|e| format!("not JSON at byte {}", e.0))?;
        if obj.members.iter().any(|m| m.key == name) {
            return Err(format!("\"{name}\" is already there"));
        }
        let indent = line_indent(text, c.key_start).to_string();
        return Ok(into(&obj, &indent, &json_string(name), &value_body));
    }
    // container missing: `"container": { "name": { … } }` as the last top-level member
    let container_body = |indent: &str| {
        let inner = format!("{indent}{unit}");
        format!("{{\n{inner}{}: {}\n{indent}}}", json_string(name), value_body(&inner))
    };
    Ok(into(&top, "", &json_string(container), &container_body))
}

/// Cuts `container.name` out (structurally; for an edit this program made, prefer [`Edit::undo`]).
pub fn remove(text: &str, container: &str, name: &str) -> Result<Option<String>, String> {
    let s = text.as_bytes();
    let Some(top) = root(text).map_err(|e| format!("not JSON at byte {}", e.0))? else { return Ok(None) };
    let Some(c) = top.members.iter().find(|m| m.key == container) else { return Ok(None) };
    if s.get(c.val_start) != Some(&b'{') {
        return Ok(None);
    }
    let obj = object(s, c.val_start).map_err(|e| format!("not JSON at byte {}", e.0))?;
    let Some(k) = obj.members.iter().position(|m| m.key == name) else { return Ok(None) };
    let m = &obj.members[k];
    let (from, to) = if k > 0 {
        (obj.members[k - 1].val_end, m.val_end)
    } else if obj.members.len() > 1 {
        (m.key_start, obj.members[1].key_start)
    } else {
        (obj.open + 1, obj.close)
    };
    Ok(Some(format!("{}{}", &text[..from], &text[to..])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry() -> Vec<(String, serde_json::Value)> {
        vec![
            ("command".into(), "C:\\Program Files\\berg-work Projects\\bergwork-projects.exe".into()),
            ("args".into(), serde_json::json!(["--mcp-stdio"])),
            ("env".into(), serde_json::json!({ "BERGWORK_CLIENT_NAME": "Claude Desktop" })),
        ]
    }

    fn roundtrip(original: &str) {
        let edit = insert(original, "mcpServers", "bergwork-projects", &entry()).unwrap();
        let changed = edit.apply(original);
        assert!(root(&changed).is_ok(), "{changed}");
        // strict JSON stays strict JSON
        if original.trim().is_empty() || serde_json::from_str::<serde_json::Value>(original).is_ok() {
            let v: serde_json::Value = serde_json::from_str(&changed).unwrap_or_else(|e| panic!("{e}: {changed}"));
            assert_eq!(v["mcpServers"]["bergwork-projects"]["args"][0], "--mcp-stdio", "{changed}");
        }
        assert!(find(&changed, "mcpServers", "bergwork-projects").unwrap().is_some(), "{changed}");
        assert_eq!(edit.undo(&changed).unwrap(), original, "undo must restore every byte");
        // the structural cut also leaves the other members' bytes alone
        let cut = remove(&changed, "mcpServers", "bergwork-projects").unwrap().unwrap();
        assert!(find(&cut, "mcpServers", "bergwork-projects").unwrap().is_none());
        assert!(insert(&changed, "mcpServers", "bergwork-projects", &entry()).is_err(), "no second entry");
    }

    #[test]
    fn keeps_every_other_byte() {
        roundtrip("{\n    \"theme\": \"dark\",\n    \"mcpServers\": {\n        \"other\": {\"command\": \"x\"}\n    }\n}\n");
        roundtrip("{\"mcpServers\":{}}");
        roundtrip("{\n  \"globalShortcut\": \"\"\n}\n");
        roundtrip("");
        roundtrip("{}\n");
        roundtrip("{\n\t\"servers\": {},\n\t\"mcpServers\": {\n\t\t\"a\": { \"command\": \"a\" },\n\t}\n}");
        // JSONC (VS Code): comments stay where they are
        roundtrip("// my config\n{\n  /* servers */\n  \"mcpServers\": {\n    \"a\": { \"command\": \"a\" } // first\n  },\n}\n");
    }

    #[test]
    fn indentation_follows_the_file() {
        let text = "{\n    \"mcpServers\": {\n        \"a\": {}\n    }\n}";
        let changed = insert(text, "mcpServers", "bergwork-projects", &entry()).unwrap().apply(text);
        assert!(changed.contains("\n        \"bergwork-projects\": {\n            \"command\": "), "{changed}");
        assert!(changed.contains("\"args\": [\"--mcp-stdio\"]"), "{changed}");
    }

    #[test]
    fn a_line_comment_stays_with_its_entry() {
        for nl in ["\n", "\r\n"] {
            let text = ["{", "  \"mcpServers\": {", "    \"a\": { \"command\": \"a\" }, // first", "  },", "}", ""].join(nl);
            let edit = insert(&text, "mcpServers", "bergwork-projects", &entry()).unwrap();
            let changed = edit.apply(&text);
            assert!(changed.contains("\"a\" }, // first"), "{changed}");
            assert!(find(&changed, "mcpServers", "bergwork-projects").unwrap().is_some());
            assert_eq!(edit.undo(&changed).unwrap(), text);
        }
    }

    #[test]
    fn refuses_what_it_cannot_edit_safely() {
        assert!(insert("{ \"mcpServers\": [] }", "mcpServers", "x", &entry()).is_err());
        assert!(insert("{ broken", "mcpServers", "x", &entry()).is_err());
        assert!(insert("[1, 2]", "mcpServers", "x", &entry()).is_err());
    }
}
