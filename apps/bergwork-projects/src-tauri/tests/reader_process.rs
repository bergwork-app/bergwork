//! Leseprozess der Inhaltssuche (src/worker.rs) als echtes Programm: `bergwork-projects --bergwork-reader`.
//! Mit `BERGWORK_PDFIUM` (Ordner mit pdfium) wird ein PDF gelesen; mit `BERGWORK_READER_CORPUS` (Ordner mit PDFs)
//! zusätzlich gemessen, wie viel Speicher der Leseprozess nach 40 Dateien hält (Linux, Ausgabe mit --nocapture).

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

fn sample_pdf(path: &std::path::Path, text: &str) {
    let content = format!("BT /F1 12 Tf 72 720 Td ({text}) Tj ET");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_string(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{o}\nendobj\n", i + 1).as_bytes());
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
    for off in offsets {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).as_bytes());
    std::fs::write(path, out).unwrap();
}

fn rss_kb(pid: u32) -> Option<u64> {
    let st = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    st.lines().find(|l| l.starts_with("VmRSS"))?.split_whitespace().nth(1)?.parse().ok()
}

#[test]
fn reader_process_answers_line_by_line() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_bergwork-projects")).arg("--bergwork-reader").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut ask = |line: String| -> serde_json::Value {
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
        serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap()
    };
    // kaputter Auftrag und fehlende Datei: Fehler als Antwort, Prozess läuft weiter
    assert!(ask("kein json".into())["err"].is_string());
    assert!(ask(r#"{"op":"pdf","path":"/gibt/es/nicht.pdf"}"#.into())["err"].is_string());
    if std::env::var_os("BERGWORK_PDFIUM").is_some() {
        let p = std::env::temp_dir().join(format!("bergwork-reader-{}.pdf", std::process::id()));
        sample_pdf(&p, "Grenzstein 32539144,625");
        let r = ask(serde_json::json!({ "op": "pdf", "path": p }).to_string());
        assert!(r["pages"][0][1].as_str().unwrap().contains("Grenzstein 32539144,625"), "{r}");
        std::fs::remove_file(p).unwrap();
        if let Some(dir) = std::env::var_os("BERGWORK_READER_CORPUS") {
            let mut pdfs: Vec<_> = walk(std::path::Path::new(&dir));
            pdfs.sort();
            let before = rss_kb(child.id());
            let mut pages = 0;
            for p in pdfs.iter().take(40) {
                let r = ask(serde_json::json!({ "op": "pdf", "path": p }).to_string());
                pages += r["pages"].as_array().map_or(0, Vec::len);
            }
            println!("READER 40 PDFs, {pages} Seiten: RSS {before:?} kB → {:?} kB", rss_kb(child.id()));
        }
    }
    drop(stdin);
    assert!(child.wait().unwrap().success(), "stdin zu → Prozess endet sauber");
}

fn walk(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        if p.is_dir() {
            out.extend(walk(&p));
        } else if p.extension().is_some_and(|x| x == "pdf") {
            out.push(p);
        }
    }
    out
}
