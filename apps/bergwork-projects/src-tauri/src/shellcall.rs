// Aufrufe der Windows-Shell (Öffnen, „Im Ordner zeigen“, Adressen) nie auf dem IPC-Thread und nie ohne Zeitgrenze
// (#310, Büro-PC 04.12.2026: nach „Im Ordner zeigen“ war die App 4 Minuten stumm – der Befehl lief synchron, die Shell
// hing). Der Aufruf läuft in einem eigenen Thread; antwortet er nicht in der Zeitgrenze, bekommt die Oberfläche
// „Windows reagiert nicht.“ und das Protokoll eine Zeile, der hängende Thread läuft unbeachtet zu Ende.

use std::sync::mpsc;
use std::time::Duration;

use crate::applog;
use crate::i18n::tr;

/// So lange darf die Shell für einen Aufruf brauchen
pub const SHELL_TIMEOUT: Duration = Duration::from_secs(10);

/// `f` (Shell-Aufruf) mit Zeitgrenze ausführen; `what`: Protokollname des Aufrufs (ohne Pfade)
pub async fn run<T, F>(what: &'static str, limit: Duration, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    let start = std::time::Instant::now();
    std::thread::Builder::new()
        .name(format!("shell:{what}"))
        .spawn(move || {
            let _ = tx.send(f());
        })
        .map_err(|e| e.to_string())?;
    let waited = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(limit)).await.map_err(|e| e.to_string())?;
    match waited {
        Ok(result) => {
            // jede Shell-Antwort mit Dauer im Protokoll (Abnahme 0.1.73: „Im Ordner zeigen“ war ohne Zeile nicht nachvollziehbar)
            match &result {
                Ok(_) => applog::write("info", &format!("[shell] {what}: fertig nach {} ms", start.elapsed().as_millis())),
                Err(_) => applog::write("warn", &format!("[shell] {what}: Fehler nach {} ms", start.elapsed().as_millis())),
            }
            result
        }
        Err(_) => {
            applog::write("warn", &format!("[shell] {what}: Windows reagiert nicht nach {} s", limit.as_secs()));
            Err(tr("Windows reagiert nicht.", "Windows is not responding.").into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    /// Hängender Shell-Aufruf: der Befehl kehrt nach der Zeitgrenze mit Fehler zurück, ein zweiter läuft parallel durch
    #[test]
    fn hanging_shell_call_returns_after_limit_and_does_not_block_others() {
        tauri::async_runtime::block_on(async {
            let start = Instant::now();
            let hanging = tauri::async_runtime::spawn(run("hängt", Duration::from_millis(300), || {
                std::thread::sleep(Duration::from_secs(5));
                Ok(())
            }));
            // während der erste hängt: ein zweiter Aufruf ist sofort fertig
            let second = run("zweiter", Duration::from_millis(300), || Ok(())).await;
            assert!(second.is_ok());
            assert!(start.elapsed() < Duration::from_millis(250), "zweiter Aufruf wartete auf den hängenden: {:?}", start.elapsed());
            let first = hanging.await.expect("Aufgabe");
            let took = start.elapsed();
            assert!(first.is_err(), "hängender Aufruf liefert Fehler");
            assert!(took >= Duration::from_millis(300) && took < Duration::from_secs(2), "kehrt nach der Zeitgrenze zurück: {took:?}");
        });
    }

    #[test]
    fn shell_error_is_passed_through() {
        let out = tauri::async_runtime::block_on(run("fehler", Duration::from_secs(1), || Err::<(), _>("kaputt".into())));
        assert_eq!(out, Err("kaputt".to_string()));
    }
}
