//! Anmelde-Protokoll `auth.log` im Datenordner der App (Windows: `%APPDATA%\<identifier>\auth.log`): Stufe und
//! Fehlertext, damit man bei „tut nix“ nachsehen kann. Nie Tokens oder Codes: lange zusammenhängende Zeichenfolgen
//! (≥ 40 Zeichen ohne Leerzeichen, wie Tokens) werden vor dem Schreiben ersetzt. Nur die letzten [`KEEP`] Zeilen bleiben.

use std::path::Path;

pub const LOG_FILE: &str = "auth.log";
const KEEP: usize = 200;

/// Lange tokenartige Folgen (Base64/JWT/Codes) unkenntlich machen; GUIDs (36) und Fehlercodes bleiben lesbar
pub fn scrub(msg: &str) -> String {
    let mut out = String::with_capacity(msg.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.chars().count() >= 40 {
            out.push_str("[…]");
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for c in msg.chars() {
        if c.is_alphanumeric() || "-_.~+/=%".contains(c) {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(if c == '\n' || c == '\r' { ' ' } else { c });
        }
    }
    flush(&mut run, &mut out);
    out
}

pub fn append(dir: &Path, stage: &str, msg: &str) {
    let path = dir.join(LOG_FILE);
    let _ = std::fs::create_dir_all(dir);
    let old = std::fs::read_to_string(&path).unwrap_or_default();
    let mut lines: Vec<&str> = old.lines().collect();
    let line = format!("{} [{stage}] {}", stamp(), scrub(msg));
    lines.push(&line);
    let start = lines.len().saturating_sub(KEEP);
    let _ = std::fs::write(&path, lines[start..].join("\n") + "\n");
}

/// UTC, ohne zusätzliche Abhängigkeit
pub fn stamp() -> String {
    stamp_at(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0))
}

/// Zeitpunkt (Sekunden seit 1970, UTC) wie [`stamp`]
pub fn stamp_at(secs: u64) -> String {
    let (days, rem) = ((secs / 86_400) as i64, secs % 86_400);
    // Tage seit 1970 → Datum (Howard Hinnant, civil_from_days)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrub_hides_tokens_keeps_errors() {
        let jwt = format!("eyJ0eXAi{}.payload{}.sig", "A".repeat(60), "b".repeat(50));
        let s = scrub(&format!("invalid_grant: AADSTS65001 code=0.AXwA{} tenant 3f6a9c2e-5b1d-4e8a-9c7f-2d4b6e8a1c3f {jwt}", "x".repeat(80)));
        assert!(s.contains("AADSTS65001"));
        assert!(s.contains("3f6a9c2e-5b1d-4e8a-9c7f-2d4b6e8a1c3f"));
        assert!(!s.contains("xxxxxxxxxx"));
        assert!(!s.contains("AAAAAAAAAA"));
    }

    #[test]
    fn keeps_last_200_lines() {
        let dir = std::env::temp_dir().join(format!("bw-authlog-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for i in 0..250 {
            append(&dir, "t", &format!("Zeile {i}"));
        }
        let text = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap();
        assert_eq!(text.lines().count(), 200);
        assert!(text.lines().next().unwrap().ends_with("Zeile 50"));
        assert!(text.lines().last().unwrap().ends_with("Zeile 249"));
        assert!(text.starts_with("20"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
