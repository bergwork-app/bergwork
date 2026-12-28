# berg:work Projects – App (Tauri 2)

Entwicklerdokument. Dieselbe React-App wie die Web-Vorschau; die Web-Vorschau (`npm run build`, Basis `/projects/`)
bleibt reine Beispieldaten-Demo. Die App (Windows zuerst, Linux zum Testen, später iOS/Android) arbeitet echt.

## Befehle

```sh
npm run tauri:dev        # Vite auf 127.0.0.1:1420 (--mode desktop, Basis /) + App
npm run tauri:build      # Release: Windows NSIS + MSI, Linux deb + AppImage (src-tauri/target/release/bundle)
npm run build:desktop    # nur das Frontend nach dist-desktop/
node scripts/release.mjs [patch]  # Release: signierte Pakete + latest.json nach release-out/<v>/ (docs/RELEASE.md)
npm run test:rust        # cargo test (Dateisystem, Platzhalter, Index, Volltext, Papierkorb, Watcher, Zustandsdatei, OneDrive)
npx vitest run src/platform   # Abgleich (planOps/mergeScan), Laufzeit gegen eine Platte im Speicher, Tauri-IPC-Mocks
# Ende-zu-Ende (tauri-driver + WebKitWebDriver; nie auf dem echten Bildschirm):
env -u WAYLAND_DISPLAY xvfb-run -a env NATIVE_DRIVER=/pfad/WebKitWebDriver node scripts/e2e-tauri.mjs [Programm]
# Messläufe (docs/PERFORMANCE.md): Index in Rust, dann die echte App gegen dieselbe synthetische Ablage
BENCH_DIR=/pfad/ablage BENCH_OUT=rust.json cargo test --release --lib index_bench -- --ignored --nocapture
env -u WAYLAND_DISPLAY xvfb-run -a env NATIVE_DRIVER=/usr/bin/WebKitWebDriver PERF_TREE=/pfad/ablage node scripts/perf-tauri.mjs
```

`tauri-driver`: `cargo install tauri-driver --locked`. WebKitWebDriver liefert unter Arch `webkitgtk-6.0`
(`/usr/bin/WebKitWebDriver`), unter Windows `msedgedriver.exe` passend zur WebView2-Version.
Umgebungsvariablen der App: `BERGWORK_DATA_DIR` (eigener Datenordner, Tests/tragbar), `BERGWORK_E2E=1`
(Testschnittstelle `window.__bergworkTest`).

## Aufbau

- `src-tauri/` ist ein eigenes Cargo-Projekt mit eigener Workspace-Wurzel (der Monorepo-Workspace bleibt unberührt);
  `Cargo.lock` startete als Kopie des Monorepo-Lockfiles (gleiche Tauri-Versionen wie berg:work PDF).
- `src/lib.rs` – Befehle: `app_info`, `state_load`/`state_save`/`state_journal`/`state_append`, `files_*`, `open_path`, `reveal_path`, `open_url`,
  `pick_folder`. Fenster ohne Systemleiste; die Titelleiste der App zeichnet die Fensterknöpfe
  (`src/shell/WindowControls.tsx`, Rechte in `capabilities/default.json`).
- `src/statefile.rs` – Zustand als `state.json` im App-Datenordner, atomar (Zwischendatei + Umbenennen), stündliche
  Sicherungen in `backups/` (24), bei beschädigter Datei die neueste lesbare Sicherung. Inkrementell
  (docs/PERFORMANCE.md): zwischen Schnappschüssen hängt das Frontend je Speichern eine JSON-Zeile mit `seq` an
  `state.journal`; ein Schnappschuss (Header `x-bergwork-seq`) kürzt das Journal auf jüngere Einträge, zu einer
  Sicherung wird kein Journal geliefert. `state_load`/`state_journal` antworten mit Rohdaten.
- `src/fsops.rs` – Ordner einlesen (**nur Metadaten aus der Aufzählung, nie Inhalte**), anlegen/verschieben/kopieren,
  Papierkorb des Systems (`trash`-Crate) inkl. Wiederherstellen/Endgültig löschen, atomares Schreiben. Nur innerhalb der
  Ablage-Wurzeln, die die Seite angemeldet hat (lexikalische Prüfung, kein `..`).
  **Platzhalter** (OneDrive „Dateien bei Bedarf“): erkannt an `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` (0x400000),
  `RECALL_ON_OPEN` (0x40000) oder `OFFLINE` (0x1000) aus `DirEntry::metadata()` (unter Windows ohne Öffnen der Datei),
  „immer auf diesem Gerät“ an `PINNED` (0x80000); macOS: `SF_DATALESS`. Ergebnis `cloud: "online" | "pinned"` je
  Eintrag. Nicht befüllte Online-Ordner (`RECALL_ON_OPEN`) werden nicht betreten. `files_read` verweigert Platzhalter
  (Fehler `online: …`), außer mit `download: true` (ausdrückliches „Herunterladen“ in der Vorschau).
- `src/index.rs` – **Datei-Index**: alle Namen/Metadaten der Wurzeln im Speicher (Knotenliste mit Elternzeigern),
  paralleler Aufbau, ordnerweise nachgeführt über den Watcher, als Binärdatei im Cache-Ordner gespeichert (beim Start
  sofort geladen, dann im Hintergrund neu abgeglichen). Befehle `files_index_list` (Ordner seitenweise, im Index
  sortiert: Name natürlich, Datum, Größe, Typ; Ordner zuerst), `files_index_search` (Präfix/Teilwort/unscharf über alle
  oder gewählte Wurzeln bzw. unterhalb eines Ordners, Umlaute gefaltet), `files_index_stat`, `files_index_status`;
  Ereignis `files-index` (Wurzel geändert). USN-Journal nicht: braucht unter Windows ein Volume-Handle mit Adminrechten.
- `src/fulltext.rs` – **Volltext** (Tantivy, ohne C-Abhängigkeiten) über lokal vorhandene Textdateien bis 1 MB, im
  Hintergrund (ein Thread, 20 MB Puffer, gebündelt 2 s nach Änderungen), vor dem Öffnen nochmals Platzhalter-Prüfung.
  `files_fulltext_search`, `files_fulltext_set` (aus = Index gelöscht, Datei `aus` im Cache), `files_fulltext_status`.
- `src/watch.rs` – `notify`-Überwachung der Wurzeln, gebündelt (300 ms): erst Index nachführen (alle betroffenen
  Ordner), dann Ereignis `files-changed` (je Ordner, mehr als 32 = ganze Wurzel).
- `src/api/` – **Lokale Schnittstelle** (REST `/api/v1` + MCP `/mcp`, nur 127.0.0.1, Token je Client, Freigabe in der
  App, stdio-Brücke `bergwork-projects --mcp-stdio`). Ausgeführt wird im Frontend (`src/features/api`) – siehe
  `docs/API-MCP.md`. Umgebung: `BERGWORK_API_PORT` (eigener Port, Tests).
- `src/update.rs` – **Updates aus der App** (`tauri-plugin-updater`, docs/RELEASE.md): `update_status`, `update_check`
  (prüfen + laden, Ereignis `update-progress`), `update_install` (Datenordner nach `update-backups/` sichern, Hinweis für
  den Neustart, installieren, neu starten). Nur Windows-Installer und AppImage; `.deb`/Entwicklung prüfen nicht.
  Umgebung: `BERGWORK_UPDATE_URL` (eigenes Manifest), `BERGWORK_UPDATE_CHANNEL`.
- `src/onedrive.rs` – Sync-Ordner des OneDrive-Clients: Registry `HKCU\Software\SyncEngines\Providers\OneDrive\*`
  (`UrlNamespace` → `MountPoint`) und `…\Microsoft\OneDrive\Accounts\*`, sonst `OneDrive*`-Umgebungsvariablen.

Frontend (`src/platform/`):

- `types.ts` Vertrag, `web.ts` (localStorage, keine lokalen Ordner), `tauri.ts` (IPC), `index.ts` (`platform`,
  `initPlatform()` vor dem ersten Rendern), Fähigkeiten statt Desktop-Annahmen (`platform.caps`).
- `persist.ts` + `src/store/store.ts` – Zustand mit Modus (`demo` | `real`) und Abgleich-Buchhaltung (`known`).
  Erster App-Start zeigt die Anmeldung (Microsoft, sobald angebunden, oder „Demo starten“).
- `localfs.ts` – reine Abgleichlogik: `planOps(prev, next)` (Zustand → Plattenoperationen),
  `mergeScan()` (Platte → Zustand, Dreiwegeabgleich über `known`, mit `depth` nur eine Ebene), `rootLocalPath()`,
  `ensureDevice()`.
- `filesync.ts` – Laufzeit: eine Warteschlange für Plattenoperationen und Einlesen, Watcher, Gerät eintragen,
  `getBlob('local:…')` liest Inhalte bei Bedarf von der Platte (Nur-online-Dateien nie; `downloadLocal` auf Wunsch),
  `openLocal`/`revealLocal`/`pickFolder`. **Der Zustand spiegelt nur, was gezeigt wird**: Wurzel, geöffnete und
  aufgeklappte Ordner (`ensureListed`, je eine Ebene, danach vom Watcher nachgeführt) und Suchtreffer (`materialize`,
  samt Elternordnern). Ordner mit mehr als 2000 Einträgen bleiben im Index (virtuelle Liste `features/files/IndexList`).
- `fileindex.ts` – Hooks für die Dateien-Ansicht: `useIndexSearch` (Namen + Volltext, Treffer als Knoten),
  `useShownFolder(s)`, `useIndexPages` (sichtbare Seiten großer Ordner), `useFulltext` (an/aus im Ansicht-Menü).
- `session.ts` – Start (Abgleich, Speichern beim Schließen, Links im Systembrowser), `registerMicrosoftSignIn()`.

Abbildung: Jede Ablage-Wurzel (Projekt, persönlich, Unternehmen) hat auf diesem Gerät einen lokalen Ordner, wenn er
einmal gewählt wurde (`FileRoot.localPaths[deviceId]`) oder ihre SharePoint-/OneDrive-Bibliothek vom OneDrive-Client
synchronisiert wird (`Device.syncs`, aus der Registry). Lokale Dateien stehen im Zustand als
`{ type: "blob", key: "local:<Knoten-ID>@<Größe>-<mtime>" }` – **nie mit Inhalt**, auch Textdateien nicht (die Vorschau
liest sie bei Bedarf; nach dem Speichern zeigt der Knoten wieder auf die Datei). `FileNode.cloud` = `online`/`pinned`.

## Bekannte Grenzen

- Dateien aus dem Betriebssystem ziehen: `dragDropEnabled` ist aus, weil WebView2 sonst das HTML5-Ziehen innerhalb der
  App (Dateien, Mails auf Projekte, Aufgaben) blockiert. Gezogene Dateien kommen deshalb als Inhalt (IndexedDB) und
  werden sofort als echte Datei in den Zielordner geschrieben; danach zeigt der Zustand auf die Datei.
- Ein geänderter Ordner wird eine Ebene tief neu eingelesen (nur, wenn er im Zustand steht); sehr große Ordner
  (> 2000) zeigt die Ansicht seitenweise aus dem Index, angeklickte Einträge werden einzeln in den Zustand geholt.
- „Immer auf diesem Gerät behalten“/„Speicher freigeben“ (`CfSetPinState`) gibt es noch nicht; Vorschaubilder für
  Online-Dateien kommen über Graph (`/shares/u!…/driveItem/thumbnails`), wenn angemeldet. Andere Aktionen, die Inhalte
  brauchen (Anhängen, Komprimieren), lesen Online-Dateien nicht und melden „fehlt“.
- macOS: Fenster ohne Systemleiste hat keine Ampelknöpfe; für macOS fehlt noch eine eigene Fensterkonfiguration.
- Versionen lokaler Dateien (`FileNode.versions`) zeigen auf die aktuelle Datei; ältere Stände liefert OneDrive.
