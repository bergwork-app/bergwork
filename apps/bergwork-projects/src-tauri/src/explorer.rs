//! Explorer-Rechtsklick „Im Projekt öffnen“ und „Als Standard festlegen“ (#248).
//!
//! „In berg:work öffnen“ trägt der Installer ein (installer/hooks.nsh, für Ordner, Laufwerke, Ordnerhintergrund und
//! Dateien). „Im Projekt öffnen“ soll nur an Ordnern/Dateien in einem Projekt stehen: Windows kann das über
//! `AppliesTo` (AQS „Pfad beginnt mit“, src/shellopen.rs [`crate::shellopen::applies_to`]) – die Pfade der
//! Projektablagen kennt aber nur die App. Darum schreibt die App diesen Eintrag (HKCU, kein Admin) **nur auf
//! ausdrücklichen Klick** in den Einstellungen und hält ihn danach mit den Projektordnern aktuell; „Aus“ bzw. die
//! Deinstallation entfernt ihn. Klassisches Menü („Weitere Optionen anzeigen“ unter Windows 11); das neue Menü braucht
//! ein signiertes Paket (interne Notiz windows-standard-248).

/// Schlüssel des Eintrags unter `HKCU\Software\Classes\<Art>\shell\`
#[cfg_attr(not(windows), allow(dead_code))]
pub const PROJECT_VERB: &str = "bergwork.project";
/// Arten mit dem Eintrag und Platzhalter für den Pfad
#[cfg_attr(not(windows), allow(dead_code))]
pub const KINDS: [(&str, &str); 3] = [("Directory", "%1"), ("Directory\\Background", "%V"), ("*", "%1")];

/// Befehlszeile eines Explorer-Eintrags
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn command(exe: &str, flag: &str, placeholder: &str) -> String {
    format!("\"{exe}\" {flag} \"{placeholder}\"")
}

/// Eintrag „Im Projekt öffnen“ für diese Projektordner setzen (leer = entfernen). Liefert, ob er jetzt steht.
#[cfg(windows)]
pub fn set_project_verb(roots: &[String], label: &str) -> Result<bool, String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    // dieselben Ordner für das spätere Windows-11-Menü (explorer-command/, liest nur diesen Wert)
    if let Ok((k, _)) = hkcu.create_subkey("Software\\bergwork\\Projects") {
        let _ = if roots.is_empty() { k.delete_value("ProjectRoots") } else { k.set_value("ProjectRoots", &roots.to_vec()) };
    }
    let Some(applies) = crate::shellopen::applies_to(roots) else {
        for (kind, _) in KINDS {
            let _ = hkcu.delete_subkey_all(format!("Software\\Classes\\{kind}\\shell\\{PROJECT_VERB}"));
        }
        notify_assoc();
        return Ok(false);
    };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    for (kind, placeholder) in KINDS {
        let (key, _) = hkcu.create_subkey(format!("Software\\Classes\\{kind}\\shell\\{PROJECT_VERB}")).map_err(|e| e.to_string())?;
        key.set_value("MUIVerb", &label.to_string()).map_err(|e| e.to_string())?;
        key.set_value("Icon", &format!("\"{exe}\",0")).map_err(|e| e.to_string())?;
        key.set_value("AppliesTo", &applies).map_err(|e| e.to_string())?;
        // höchstens ein Element (Mehrfachauswahl öffnet kein Projekt mehrmals)
        key.set_value("MultiSelectModel", &"Single".to_string()).map_err(|e| e.to_string())?;
        let (cmd, _) = key.create_subkey("command").map_err(|e| e.to_string())?;
        cmd.set_value("", &command(&exe, "--bw-project", placeholder)).map_err(|e| e.to_string())?;
    }
    notify_assoc();
    Ok(true)
}

#[cfg(not(windows))]
pub fn set_project_verb(_roots: &[String], _label: &str) -> Result<bool, String> {
    Err("unsupported".into())
}

/// Steht der Eintrag „Im Projekt öffnen“ (vom Nutzer eingeschaltet)?
#[cfg(windows)]
pub fn project_verb_on() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey(format!("Software\\Classes\\Directory\\shell\\{PROJECT_VERB}")).is_ok()
}

#[cfg(not(windows))]
pub fn project_verb_on() -> bool {
    false
}

#[cfg(windows)]
fn notify_assoc() {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    // SAFETY: keine Zeiger
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
}

/// Name unter `HKCU\Software\RegisteredApplications` (installer/hooks.nsh) für „Standard-Apps“
/// (ohne Doppelpunkt wie der Installationsordner; angezeigt wird `ApplicationName` „berg:work Projects“)
pub const REGISTERED_APP: &str = "bergwork Projects";

/// Einstellungsseite „Standard-Apps“ von Windows mit dieser App (Windows lässt die Wahl nur den Nutzer treffen)
pub fn default_apps_uri() -> String {
    format!("ms-settings:defaultapps?registeredAppUser={}", REGISTERED_APP.replace(' ', "%20"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_quote_exe_and_path() {
        assert_eq!(command(r"C:\Users\x\AppData\Local\bergwork Projects\bergwork-projects.exe", "--bw-project", "%V"), r#""C:\Users\x\AppData\Local\bergwork Projects\bergwork-projects.exe" --bw-project "%V""#);
    }

    #[test]
    fn default_apps_page_names_this_app() {
        assert_eq!(default_apps_uri(), "ms-settings:defaultapps?registeredAppUser=bergwork%20Projects");
    }

    #[test]
    fn empty_roots_remove_the_entry() {
        if !cfg!(windows) {
            assert!(set_project_verb(&[], "x").is_err());
        }
    }
}
