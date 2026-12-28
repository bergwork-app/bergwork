# berg:work Projects

Projekte mit Dateien, Mail, Aufgaben, Chat, Kalender, Kontakten und Notizen auf Basis von Microsoft 365, dazu
Arbeitszeit, Vorlagen und Automationen. React, TypeScript und Vite; die Desktop-App nutzt Tauri. Eine Vorschau mit
Beispieldaten läuft auf https://bergwork.app/demo/projects/.

```sh
npm ci
npm run dev        # http://127.0.0.1:5173/projects/ mit Beispieldaten, ohne Microsoft-Anmeldung
npm run build      # Typprüfung und Bau nach dist/
npm test           # Unit-Tests, Skripttests, Prüfung der UI-Bibliothek
```

Fachregeln stehen als reine Funktionen in `src/domain/`, der Abgleich mit Microsoft 365 in `src/graph/` (dazu ein
nachgebauter Graph-Dienst in `mock-graph/`), der Zustand in `src/store/`, die Ansichten in `src/features/<bereich>/`.
Mehr: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md), [docs/GRAPH.md](docs/GRAPH.md),
[AGENTS-USAGE.md](AGENTS-USAGE.md) (Schnittstelle für KI-Assistenten).

Protokolle der Desktop-App liegen unter Windows in `%APPDATA%\app.bergwork.projects\`, unter Linux in
`~/.local/share/app.bergwork.projects/`. Sie enthalten keine Tokens, Inhalte oder Betreffzeilen.
