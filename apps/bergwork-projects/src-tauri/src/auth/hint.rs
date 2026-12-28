//! Adresse des Kontos, mit dem dieser Rechner angemeldet ist – nur als Vorschlag (`login_hint`, Mandant für den
//! Zustimmungslink), nie als Anmeldung. Windows: `whoami /upn` (Entra-/AD-Konto des Rechners), sonst das erste
//! Firmenkonto aus Office (`HKCU\Software\Microsoft\Office\16.0\Common\Identity\Identities`, Wert `EmailAddress`).
//! Andere Systeme: nichts. Die echte Windows-Anmeldung (WAM) ist bewusst nicht gebaut (docs/GRAPH.md §2b).

/// Persönliche Microsoft-Konten und freie Anbieter: kein Firmenmandant
pub fn personal_domain(email: &str) -> bool {
    let d = email.rsplit('@').next().unwrap_or_default().to_ascii_lowercase();
    let first = d.split('.').next().unwrap_or_default();
    ["outlook", "hotmail", "live", "msn", "passport", "windowslive", "gmail", "googlemail", "icloud", "me", "yahoo", "gmx", "web", "t-online", "aol", "proton", "protonmail"].contains(&first)
}

fn is_email(s: &str) -> bool {
    let s = s.trim();
    matches!(s.split_once('@'), Some((u, d)) if !u.is_empty() && d.contains('.') && !s.contains(char::is_whitespace))
}

/// Erste Firmenadresse aus den Zeilen von `whoami /upn` bzw. `reg query … /v EmailAddress`
#[cfg_attr(not(windows), allow(dead_code))]
pub fn pick(lines: &str) -> Option<String> {
    lines
        .lines()
        .filter_map(|l| {
            let l = l.trim();
            // reg query: „    EmailAddress    REG_SZ    anna@firma.de“
            let v = l.split_once("REG_SZ").map(|(_, v)| v.trim()).unwrap_or(l);
            is_email(v).then(|| v.to_ascii_lowercase())
        })
        .find(|e| !personal_domain(e))
}

#[cfg(windows)]
pub fn system_account_hint() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const NO_WINDOW: u32 = 0x0800_0000;
    let run = |cmd: &str, args: &[&str]| std::process::Command::new(cmd).args(args).creation_flags(NO_WINDOW).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
    run("whoami", &["/upn"]).and_then(|o| pick(&o)).or_else(|| run("reg", &["query", r"HKCU\Software\Microsoft\Office\16.0\Common\Identity\Identities", "/s", "/v", "EmailAddress"]).and_then(|o| pick(&o)))
}

#[cfg(not(windows))]
pub fn system_account_hint() -> Option<String> {
    std::env::var("BERGWORK_ACCOUNT_HINT").ok().filter(|v| is_email(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_first_work_address() {
        assert_eq!(pick("Anna.Weber@Kerbler-Partner.example\r\n").as_deref(), Some("anna.weber@kerbler-partner.example"));
        let reg = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Office\\16.0\\Common\\Identity\\Identities\\a_LiveId\r\n    EmailAddress    REG_SZ    alex@outlook.com\r\n\r\nHKEY_CURRENT_USER\\...\\b_ADAL\r\n    EmailAddress    REG_SZ    anna@firma.example\r\n";
        assert_eq!(pick(reg).as_deref(), Some("anna@firma.example"));
        assert_eq!(pick("FEHLER: Der Benutzerprinzipalname (UPN) konnte nicht abgerufen werden"), None);
        assert!(personal_domain("x@hotmail.de") && !personal_domain("x@firma.de"));
    }
}
