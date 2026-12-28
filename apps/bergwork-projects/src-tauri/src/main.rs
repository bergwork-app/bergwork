// Unter Windows kein zusätzliches Konsolenfenster neben der App (Release).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // MCP-Brücke für Clients, die Server als Prozess starten (vor dem Einzelinstanz-Plugin, sonst übergäbe sie an die App)
    if std::env::args().nth(1).as_deref() == Some("--mcp-stdio") {
        std::process::exit(bergwork_projects_lib::mcp_stdio());
    }
    // Ein Agent verbindet die App selbst (`--mcp-install/--mcp-uninstall/--mcp-status`, src/api/requests.rs)
    if let Some(code) = bergwork_projects_lib::agent_cli() {
        std::process::exit(code);
    }
    // Leseprozess der Inhaltssuche (PDFs, worker.rs): ohne Fenster, ohne Einzelinstanz
    if std::env::args().nth(1).as_deref() == Some(bergwork_projects_lib::READER_ARG) {
        std::process::exit(bergwork_projects_lib::reader_main());
    }
    // Windows-Vorschaubild in eigenem Prozess (fremde Thumbnail-Handler nie in der App; src/preview/shell.rs)
    if std::env::args().nth(1).as_deref() == Some("--vorschaubild") {
        let args: Vec<String> = std::env::args().skip(2).collect();
        std::process::exit(bergwork_projects_lib::preview_helper(&args));
    }
    // Windows-Kontextmenü der Auswahl in eigenem Prozess (fremde Shell-Erweiterungen nie in der App; src/shellmenu.rs)
    match std::env::args().nth(1).as_deref() {
        Some(bergwork_projects_lib::SHELL_MENU_ARG) => std::process::exit(bergwork_projects_lib::shell_menu_helper(&std::env::args().skip(2).collect::<Vec<_>>(), false)),
        Some(bergwork_projects_lib::SHELL_MENU_LIST_ARG) => std::process::exit(bergwork_projects_lib::shell_menu_helper(&std::env::args().skip(2).collect::<Vec<_>>(), true)),
        _ => {}
    }
    bergwork_projects_lib::run();
}
