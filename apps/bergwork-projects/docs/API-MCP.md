# API und MCP – berg:work Projects von außen bedienen

Entwicklerdokument (Stand 11.11.2026). Nutzerwunsch (11.11.): API und MCP für alle Funktionen – Skripte,
Rechnungs-/Kalkulationssoftware und KI-Agenten (Claude, Codex) sollen Bergwork bedienen können. Die Daten bleiben in
Microsoft 365; Bergwork ist die Projekt-Schicht darüber, also ist auch die Schnittstelle eine Projekt-Schicht: dieselben
Projekte, Aufgaben, Mails, Dateien, Termine, Zeiten wie in der Oberfläche – mit denselben Regeln.

## 1. Entscheidungen

| Frage | Entscheidung | Warum |
|---|---|---|
| Wo läuft es? | **In der Desktop-App** (Tauri/Rust) als HTTP-Server **nur auf 127.0.0.1**, Standard-Port **47821** (Einstellungen → Verbindungen, `BERGWORK_API_PORT`). Aus, bis man es einschaltet. | Kein Fremdhosting, kein Cloud-Dienst, keine zweite Datenhaltung. Die App hat Anmeldung, Zustand und Microsoft-Abgleich ohnehin. Nur Loopback: nichts im Netz erreichbar. |
| REST und MCP getrennt? | **Ein Server, zwei Pfade**: REST/JSON unter `/api/v1/…`, MCP (Streamable HTTP) unter `/mcp`. Dazu eine **stdio-Brücke** im selben Programm: `bergwork-projects --mcp-stdio`. | Claude Code und Codex sprechen MCP über HTTP; Claude Desktop und ältere Clients starten Server als Prozess (stdio). Die Brücke ist kein zweites Programm und keine zweite Logik – sie reicht Zeilen an `/mcp` der laufenden App weiter. |
| Wer führt aus? | **Das Frontend.** Rust nimmt die Anfrage an, prüft Token/Host/Origin, schickt sie als Tauri-Ereignis `api-request` an die Seite, dort laufen die **Domänenfunktionen** (`src/domain/*`) über **`mutate`**, die Antwort kommt über den Befehl `api_respond` zurück. | Eine Wahrheit: Der Zustand lebt im Frontend-Store, die Fachlogik in reinen TS-Funktionen. Jede Schreibaktion geht durch `mutate` → Rückgängig (Strg Z) und Microsoft-365-Abgleich (`diffToOps` → Warteschlange → Graph) passieren automatisch. Eine Rust-Kopie der Logik würde auseinanderlaufen. Alternative „Zustand nach Rust spiegeln“ verworfen: doppelte Wahrheit, Konflikte mit dem Graph-Abgleich. |
| MCP-Umsetzung | **Eigene schlanke Umsetzung** (TS: `src/features/api/mcp.ts`, Rust nur Transport) statt `rmcp`. | Die Werkzeuge laufen im Frontend; `rmcp` hätte Tokio + axum + Werkzeugdefinitionen in Rust verlangt (doppelt gepflegt) und kennt die Spezifikation 2026-07-28 (zustandslos) je nach Version noch nicht. Das Protokoll ist für einen Server klein (JSON-RPC, ~10 Methoden) und vollständig mit Vitest prüfbar. HTTP: `tiny_http` (synchron, keine Laufzeit, ein Thread je Anfrage). |
| MCP-Version | **„Dual-era“**: aktuell **2026-07-28** (zustandslos, `server/discover`, Version und Client in `_meta` jeder Anfrage, Pflicht-Kopfzeilen `MCP-Protocol-Version`/`Mcp-Method`/`Mcp-Name`, Fehler -32020/-32022) **und** die älteren 2025-11-25, 2025-06-18, 2025-03-26 (mit `initialize`). | Die Brief-Vorgabe 2025-06-18 ist inzwischen „final“; Clients im Feld sprechen beides. Ein Server bedient beide Ären am selben Endpunkt (Versionierungsseite der Spezifikation, „Legacy | Dual-era → works“). |
| Anmeldung | **Token je Client** (`bwp_` + 256 Bit Zufall), Bereiche **lesen** / **lesen und ändern**, jederzeit **widerrufbar**. Gespeichert wird nur der **SHA-256-Hash** (`api-clients.json` im App-Datenordner); das Token sieht man einmal. Die **stdio-Brücke** legt ihr Token im **Schlüsselbund** des Betriebssystems ab (wie das Microsoft-Refresh-Token). | Der Server muss Tokens nur prüfen, nie zurücklesen – ein Hash genügt und ist sicherer als ein Schlüsselbund-Eintrag je Client (kein Geheimnis auf dem Rechner der App außer beim Client selbst). |
| Erstes Verbinden | **Freigabe-Dialog in der App**: `POST /api/v1/pair {name, scopes}` ohne Token → Dialog „Claude Desktop möchte zugreifen“ (Bereich, Bestätigungsregel wählbar) → bei „Zugriff erlauben“ kommt das Token zurück. Die stdio-Brücke macht das automatisch, wenn sie kein Token hat. Alternativ Zugang in Einstellungen → Verbindungen anlegen und Konfiguration kopieren. | Kein Kopieren von Geheimnissen nötig; nichts passiert ohne den Menschen am Rechner. |
| Bestätigung | Je Zugang: **jede Änderung** bestätigen (Standard) / **nur Löschen** / **nie** (Skripte). Bestätigung als Dialog in der App („Claude Code möchte: Aufgabe „…“ in 26-014 Neubau Sonnenhain anlegen“ – Ablehnen / Erlauben), Häkchen „nur noch beim Löschen fragen“. Nach 150 s ohne Antwort abgelehnt. Zusätzlich MCP-Annotationen `readOnlyHint`/`destructiveHint`, damit Clients selbst nachfragen. | Agenten dürfen nicht unbemerkt Daten ändern; Skripte (Rechnungssoftware) brauchen trotzdem einen Weg ohne Klick. |
| Was ändert sich in der App? | Jede Änderung zeigt einen Hinweis „Claude Code: Aufgabe angelegt · Rückgängig“; der Rückgängig-Eintrag heißt „Aufgabe angelegt (Claude Code)“. | Nachvollziehbar und umkehrbar wie eigene Klicks. |
| Mail senden | Seit 21.11.2026 **ja** (`mail_send`, Recht `mail.send`, nicht rückgängig) – Rückmeldung 20.11.: die Schnittstelle darf alles, was die Microsoft-Verwaltung der App erlaubt. Bestätigung nach Zugangsregel wie jede Änderung. | Vorher nur Entwürfe. |
| Mobil / Web | **Keine lokale API** (Web-Vorschau = Beispieldaten; Mobil: kein Hintergrundserver möglich). Siehe Abschnitt 8. | |

## 2. Aufbau

```
src-tauri/src/api/        Rust: Transport, Anmeldung, Freigabe, Protokoll
  mod.rs                  Api (Einstellungen api.json, Zugänge, Weiterreichen an die Seite, Protokoll der letzten 200 Aufrufe)
  server.rs               tiny_http auf 127.0.0.1: Host/Origin-Prüfung, /api/v1/health, /api/v1/pair, /api/v1/*, /mcp
  clients.rs              Zugänge: Token erzeugen, nur Hash speichern, Bereiche, Bestätigungsregel, Widerruf
  bridge.rs               stdio-Brücke (--mcp-stdio): stdin-Zeile → POST /mcp (Kopfzeilen nach 2026-07-28) → stdout
  commands.rs             api_status, api_configure, api_attach, api_client_create/update/revoke, api_log(_clear), api_respond, api_pair_answer
src/platform/api.ts       Befehle und Ereignisse (api-request, api-pair, api-log, api-clients)
src/features/api/
  ops.ts                  DAS Register: 28 Operationen (Name, Beschreibung, Bereich, HTTP-Pfad, Eingabeschema, Ausführung)
  schema.ts               JSON-Schema-Teilmenge, Prüfung, Abfrageparameter umwandeln
  rest.ts                 /api/v1: Pfad → Operation, Fehler → HTTP-Status
  mcp.ts                  MCP: Werkzeuge = Operationen, Ressourcen = Projekte, 2 Prompts, beide Protokoll-Ären
  openapi.ts              OpenAPI 3.1 aus dem Register (→ docs/openapi.json, vom Test geprüft)
  runtime.ts              Ereignis → Kontext (Store, mutate, Datei-Index) → Antwort
  prompts.ts, ApiPrompts.tsx   Bestätigungs- und Freigabedialoge (Warteschlange, eigener React-Root)
  Connections.tsx         Einstellungen → Verbindungen
src/domain/search.ts      Suche über alles (Strg K und Schnittstelle nutzen dieselbe Funktion)
src/domain/api-views.ts   Lesesicht (flache JSON-Formen) + Auflösen von Projekt/Person aus ID, Nummer, Name, E-Mail, „me“
```

Ablauf einer Schreibanfrage:

```
Client ──HTTP──▶ Rust (127.0.0.1) ─ Host/Origin ─ Token→Zugang ─▶ Ereignis „api-request“
                                                              ▼
                      Seite: Operation finden → Bereich → Eingabe prüfen → angemeldet? → ggf. Dialog „Erlauben?“
                             → Domänenfunktion in mutate(…) → Undo-Schritt + Graph-Abgleich + Hinweis in der App
                                                              ▼
Client ◀──JSON── Rust ◀── api_respond(id, {status, body}) ────┘     Protokoll „Letzte Aufrufe“
```

Ist die Seite (noch) nicht bereit, antwortet Rust mit 503; ohne Antwort nach 180 s mit 504.

## 3. Sicherheit

- Nur `127.0.0.1`. `Host` muss `127.0.0.1|localhost|[::1]:<port>` sein, ein gesetztes `Origin` die eigene Adresse
  (sonst 403) – Schutz vor DNS-Rebinding und Webseiten im Browser. Keine CORS-Antworten (OPTIONS → 403).
- Ohne gültiges Token 401 (`WWW-Authenticate: Bearer`). Bereich „lesen“ → Schreibwerkzeuge fehlen in `tools/list`,
  REST antwortet 403. Bestätigung in der App nach Zugangsregel; abgelehnt → 403 bzw. MCP `isError`.
- Tokens: 256 Bit, nur Hash auf der Platte, Vergleich ohne frühen Abbruch, Widerruf sofort wirksam. Die Seite bekommt
  den Zugang ohne Hash. Anfragekörper höchstens 4 MB.
- Rechte aus Microsoft 365 gelten weiter: Projekt anlegen nur mit Bergwork-Recht „Projekte anlegen“; Zeiten anderer nur
  nach Auswertungsrichtlinie (`insights.ts`, Standard nur eigene); Postfächer nur die eigenen/einbezogenen.
- Datei-Inhalte lädt nur `file_read`/`file_write` (gezielt eine Datei; Liste/Suche bleiben Metadaten aus dem Rust-Index,
  OneDrive-Platzhalter bleiben online, bis eine Datei ausdrücklich gelesen wird).

## 4. Operationen (REST-Pfad = MCP-Werkzeug)

Projekte dürfen als ID, Nummer („26-014“) oder Name angegeben werden, Personen als ID, E-Mail, Name oder `me`.

| Werkzeug | REST | Bereich | Domänenfunktion |
|---|---|---|---|
| projects_list | `GET /projects?scope=personal\|company&includeArchived&query` | lesen | `projectSummary` (Fortschritt `progressOf`, offene Arbeit `openCountOf`) |
| project_get | `GET /projects/{projectId}` | lesen | `projectDetail` |
| project_create | `POST /projects` | ändern | `validateNewProject` + `instantiate` (Ordner, Buckets, Aufgaben, Outlook-Ordner, Kanal, OneNote aus Vorlage), Recht `hasRight(createProjects)`; `number` fehlt = `suggestNumber` (Nummernschema der Vorlage bzw. des Unternehmens), `""` = keine Nummer; `roles` = Rollenschlüssel → Mitarbeiter (interne Rolle) bzw. Kontakte |
| templates_list, people_list | `GET /templates`, `GET /people` | lesen | |
| tasks_list | `GET /tasks?projectId&assignee&status=open\|done\|all&category=<Grundart>&statusId&query&dueBefore&limit` | lesen | `isCompleted`, `taskKind` |
| task_get | `GET /tasks/{taskId}` | lesen | mit Kommentaren, Anlagen, Verlauf |
| task_create | `POST /tasks` | ändern | `addTask` (ohne Status: Startstatus), `moveTaskToKind`, `setPriority` |
| task_update | `PATCH /tasks/{taskId}` | ändern | `renameTask`, `setNotes`, `setDue`, `setColor`, `setPriority`, `setAssignees`, `completeTask`/`reopenTask`/`moveTask`/`moveTaskToKind` |
| task_move | `POST /tasks/{taskId}/move` | ändern | `moveTask` (`statusId`) / `moveTaskToKind` (`category`) |
| task_assign | `POST /tasks/{taskId}/assign` (set/add/remove) | ändern | `setAssignees` |
| task_comment | `POST /tasks/{taskId}/comments` | ändern | `addComment` |
| task_delete | `DELETE /tasks/{taskId}` | ändern, **löschend** | `deleteTask` (Tombstone, rückgängig machbar) |
| mails_list | `GET /mails?projectId&mailbox&folder&unreadOnly&openOnly&query` | lesen | `listConversations` (Posteingang = Inbox Zero: nur Unzugeordnetes), `parseMailQuery`/`matchesMail` |
| mail_get | `GET /mails/{mailId}` | lesen | mit Verlauf `conversationThread` |
| mail_assign | `POST /mails/{mailId}/assign {projectId\|null}` | ändern | `assignConversation` (ganze Konversation, Outlook-Projektordner, Anhänge nach Regel) |
| mail_set_done | `POST /mails/{mailId}/done` | ändern | `setConversationDone` |
| mail_draft_create | `POST /mails/drafts` | ändern | `saveDraft` bzw. `replyInput` (Antwort/Weiterleitung) – **kein Senden** |
| mail_task_create | `POST /mails/{mailId}/task` | ändern | `taskFromMail` – derselbe Weg wie Ziehen/Menü/Einfügen; Standardregel `std.task-from-mail.complete-mail` (Unternehmen/Person) erledigt die Mail |
| mail_categories_list | `GET /mail/categories` | lesen | `mailCategories` (Outlook-Hauptkategorien der Postfächer, Farbe) |
| mail_categorize | `POST /mails/{mailId}/categories` | ändern | `setConversationCategory` mit dem Outlook-Namen |
| files_list | `GET /files?projectId\|area&path&offset&limit` | lesen | Rust-Index `files_index_list` (Desktop), sonst Zustand |
| files_search | `GET /files/search?query&projectId\|area&kind&fulltext` | lesen | `files_index_search` (+ `files_fulltext_search`), sonst `searchFiles` |
| document_templates_list | `GET /documents/templates?projectId` | lesen | Vorlagenordner von Unternehmen und Projektvorlage (`domain/doc-templates.ts`) |
| document_from_template | `POST /documents/from-template` | schreiben | „Neu aus Vorlage“: DOCX füllen, im Ordner ablegen, optional PDF (`features/files/fromTemplate.ts`) |
| events_list | `GET /events?from&to&projectId&owner` | lesen | `eventsBetween` (Serien als Vorkommen) |
| time_segments | `GET /time/segments?from&to&projectId&userId&billable&status` | lesen | `segments` + `reachOf` (insights.ts), `exportRows` (billing.ts) |
| time_export | `GET /time/export?…&format=csv\|json` | lesen | `toCsv` / `toJson` (billing.ts) |
| work_times | `GET /time/work?from&to` | lesen | `workDays`, `workSummary` (insights.ts) |
| contacts_list, contact_create | `GET/POST /contacts` | lesen / ändern | `visibleContacts`, `createContact` |
| search | `GET /search?query&kinds&limit` | lesen | `searchAll` (= Strg K) |
| file_read, file_write, file_copy, folder_create | `GET/POST /files/content`, `POST /files/copy`, `POST /files/folders` | lesen / ändern | Dateiinhalte (Kodierung bleibt, alte Fassung als Version), Kopieren aus Vorlagen, Ordner – für Automationen und Skripte (AUTOMATIONEN.md) |
| automations_list, automation_run, automation_save | `GET/POST /automations`, `POST /automations/{id}/run` | lesen / ändern | Automationen auflisten, auslösen (auch Probelauf), aus Code anlegen (AUTOMATIONEN.md) |

**Ausbau 21.11.2026:** insgesamt 150 Operationen in `src/features/api/ops/<bereich>.ts` (Dateien, Mail inkl. Senden,
Aufgaben, Kalender/Stempeluhr, Kontakte/Chat/Notizen, Projekte, Auswertung, Einstellungen, Automationen) – Liste je
Bereich in AUTOMATIONEN.md §1b; jede mit Recht (`x-permission`). Der Test `coverage.test.ts`
schlägt an, wenn die Oberfläche etwas ändern kann, das die Schnittstelle nicht kann.

**Status (Schnittstellen-Revision 2; aktuell 4, `x-api-revision` in der OpenAPI-Beschreibung):** Aufgaben liefern `statusId`
(Bucket), `statusLabel` (Name), `category` (Grundart `open|active|waiting|done|canceled`) und `done`; `status` bleibt
als Alias der Grundart. Eingaben nehmen `statusId`/`bucketId` oder `category`; die Bucketklassen bis Revision 1
(`backlog`, `todo`, `in_progress`, `waiting_external`, `review`, `completed`) werden als `status`/`category` weiter
angenommen und auf die Grundart abgebildet. `project_get` liefert je Status Grundart, Symbol, Farbe, Startstatus und die
wirksamen Eigenschaften (`properties`).

**Module (Revision 3):** Operationen eines abschaltbaren Programms tragen in der OpenAPI-Beschreibung `x-module`
(`tasks`: Aufgaben-Werkzeuge und `mail_task_create`; `time`: `time_segments`, `time_export`, `work_times`). Nutzt das
Unternehmen das Programm nicht (Unternehmenseinstellungen › Programme), fehlen die Werkzeuge in `tools/list`, REST und
`tools/call` antworten mit 404; `search` liefert dann keine Aufgaben bzw. Notizen. Projekttitel (`title`) folgen dem
Titelmuster des Unternehmens.

Zusätzlich ohne Token: `GET /api/v1/health`, `POST /api/v1/pair`; mit Token: `GET /api/v1/openapi.json`.
Vollständige Beschreibung: [`docs/openapi.json`](openapi.json) (aus dem Register erzeugt, Test prüft Aktualität:
`UPDATE_OPENAPI=1 npx vitest run src/features/api`). Statuscodes: 400 Eingabe, 401 Token, 403 Bereich/abgelehnt,
404 nicht gefunden, 405 Methode, 409 Widerspruch (z. B. Projektnummer vergeben, Bucket-Regel), 503 nicht angemeldet.

**MCP** zusätzlich: Ressourcen `bergwork://project/{projectId}` (Projekt mit offenen Aufgaben und letzten
Konversationen; `resources/list` nennt alle aktiven Projekte), Prompts `projekt_status` und `posteingang_aufraeumen`
(Inbox Zero mit Vorschlag vor jeder Änderung). Werkzeugfehler kommen als `isError` (das Modell kann korrigieren),
unbekannte Werkzeuge als JSON-RPC -32602.

**Zeiten/Abrechnung**: angedockt an `src/domain/insights.ts` und `billing.ts` des Analytics-Agents (fertig vorhanden):
keine eigene Rechenlogik, Sichtbarkeit nach Auswertungsrichtlinie. `src/graph/timecal.ts` (Outlook-Zeitkalender) wird
nicht gebraucht – die Segmente im Zustand sind schon abgeglichen.

## 5. Einrichten

In der App: **Konto → Meine Einstellungen → Verbindungen** → „REST und MCP auf diesem Rechner“ einschalten →
**Neuer Zugang** (Name, „Lesen“ oder „Lesen und ändern“, Bestätigen: Jede Änderung / Nur Löschen / Nie) → Token und
fertige Konfiguration für Claude Code, Codex, Claude Desktop und curl werden angezeigt (Kopierknöpfe). Darunter: Zugänge
(Bereich und Bestätigung änderbar, Widerrufen) und „Letzte Aufrufe“.

### Claude Code

```sh
claude mcp add --transport http bergwork http://127.0.0.1:47821/mcp --header "Authorization: Bearer bwp_…"
```

oder in `.mcp.json` (Token aus der Umgebung):

```json
{
  "mcpServers": {
    "bergwork": {
      "type": "http",
      "url": "http://127.0.0.1:47821/mcp",
      "headers": { "Authorization": "Bearer ${BERGWORK_TOKEN}" }
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.bergwork]
url = "http://127.0.0.1:47821/mcp"
bearer_token_env_var = "BERGWORK_TOKEN"     # oder: http_headers = { Authorization = "Bearer bwp_…" }
```

### Claude Desktop (`claude_desktop_config.json`) – stdio-Brücke

```json
{
  "mcpServers": {
    "bergwork": {
      "command": "C:\\Users\\<name>\\AppData\\Local\\bergwork Projects\\bergwork-projects.exe",
      "args": ["--mcp-stdio"],
      "env": { "BERGWORK_TOKEN": "bwp_…" }
    }
  }
}
```

Ohne `BERGWORK_TOKEN` fragt die Brücke beim ersten Start in der App nach („… möchte zugreifen“) und legt das Token im
Schlüsselbund ab (Name über `BERGWORK_CLIENT_NAME`). Den genauen Programmpfad zeigt die App beim Anlegen eines Zugangs.
Weitere Umgebungsvariablen: `BERGWORK_API_URL` (sonst Port aus `api.json`), `BERGWORK_DATA_DIR`, `BERGWORK_NO_KEYRING`.

### curl

```sh
T=bwp_…; A=http://127.0.0.1:47821/api/v1
curl -s $A/health
curl -s -H "Authorization: Bearer $T" "$A/projects?scope=personal"
curl -s -H "Authorization: Bearer $T" "$A/tasks?assignee=me&status=open"
curl -s -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
     -d '{"projectId":"26-014","title":"Messung prüfen","assigneeIds":["me"],"due":"2026-11-20"}' $A/tasks
curl -s -X PATCH -H "Authorization: Bearer $T" -H "Content-Type: application/json" -d '{"done":true}' $A/tasks/<id>
curl -s -H "Authorization: Bearer $T" "$A/mails?folder=inbox"                       # nicht zugeordnete Konversationen
curl -s -H "Authorization: Bearer $T" -H "Content-Type: application/json" -d '{"projectId":"26-014"}' $A/mails/<id>/assign
curl -s -H "Authorization: Bearer $T" "$A/files/search?query=lageplan&projectId=26-014"
curl -s -H "Authorization: Bearer $T" "$A/time/export?from=2026-11-01&to=2026-11-30&projectId=26-014" -o zeiten.csv
curl -s -H "Authorization: Bearer $T" "$A/search?query=sonnenhain"
# Zugang ohne Einstellungen anfragen (Dialog in der App):
curl -s -d '{"name":"Rechnungsprogramm","scopes":["read"]}' $A/pair
# MCP direkt (2026-07-28):
curl -s -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
     -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/list" \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}' \
     http://127.0.0.1:47821/mcp
```

## 6. Tests

| Was | Wie | Stand 11.11.2026 |
|---|---|---|
| Rust | `cargo test --lib api::` (Token nur als Hash, Widerruf, Host/Origin, 401/403/405/503, Freigabe, MCP-Kopfzeilen der Brücke, SSE) | 12/12, Clippy sauber |
| TS | `npx vitest run src/features/api src/domain/search.test.ts` (REST alle Bereiche, Bestätigung/Ablehnung, Bereich lesen, Inbox Zero, Vorlage, Datei-Index vs. Zustand, MCP beide Ären inkl. -32020/-32022/-32601, Ressourcen, Prompts, Schema, OpenAPI-Datei aktuell); gesamte Suite 36 Dateien grün | 20/20 |
| E2E (echte App, xvfb) | `env -u WAYLAND_DISPLAY xvfb-run -a env NATIVE_DRIVER=…/WebKitWebDriver E2E_ONLY=api node scripts/e2e-tauri.mjs [Programm]`: Verbindungen in der Oberfläche einschalten, Zugang anlegen (Token nicht im Klartext auf der Platte), ohne Token 401, fremdes Origin 403, `POST /api/v1/tasks` → erscheint in der Aufgabenansicht, Zeitexport CSV, MCP `initialize` + `tools/list` + `tools/call` (2026-07-28) → Aufgabe in der Oberfläche, stdio-Brücke, Löschen nur nach „Löschen erlauben“, „Ablehnen“ → 403, Widerruf in der Oberfläche → 401, Neustart → Schnittstelle läuft mit demselben Token | bestanden |

## 7. Grenzen / offen

- Operationen mit `needs` (Microsoft-Berechtigungen über die Anmeldung hinaus) antworten mit 403, wenn sie dem Konto
  fehlen (`missingScopes`); Automationen zeigen das an. Seit 20.11.2026 dürfen Dateiinhalte gelesen und geschrieben
  werden (`file_read`/`file_write`, vorher bewusst nicht) – Automationen brauchen das (Konfigurationsdateien).
- Kein `subscriptions/listen` (Änderungsbenachrichtigungen) und keine SSE-Antworten – alle Antworten sind einzelnes JSON
  (spezifikationskonform). Kein Mail-Senden, keine Datei-Inhalte (bewusst), keine Chat-/Notes-/Kalender-Schreibwerkzeuge
  (gleiches Muster wie Aufgaben, bei Bedarf in `ops.ts` ergänzen: Domänenfunktionen gibt es).
- Bestätigungsdialog erscheint in der App; läuft sie minimiert, wartet die Anfrage bis zu 150 s.
- Zeitsegmente nur abgeschlossene (laufende fehlen wie im Export der Auswertung).
- Pfad der Programmdatei für Claude Desktop zeigt die App an; ein Installer-Eintrag „MCP für Claude Desktop einrichten“
  fehlt noch.

## 8. Später: Mobil und Web (nicht gebaut)

Auf dem Handy läuft kein dauerhafter Hintergrundserver, die Web-Vorschau hat keinen echten Zustand. Ohne Fremdhosting:

1. **Microsoft 365 als Bus**: Die Desktop-App (oder jedes Gerät mit Bergwork) liest Aufträge aus einer
   SharePoint-Liste bzw. einer JSON-Datei im App-Ordner (`/me/drive/special/approot:/api-inbox/…`), führt sie mit
   denselben Operationen aus und schreibt das Ergebnis zurück. Externe Programme schreiben per Graph mit ihrem eigenen
   Microsoft-Konto in diese Liste – Rechte, Anmeldung und Protokoll liefert Microsoft. Langsam (Sekunden), aber ohne
   eigenen Server und auch mobil als Ziel nutzbar.
2. **Eigener kleiner Relay** (z. B. Cloudflare Worker des Unternehmens, nicht berg:work): die Desktop-App hält eine
   ausgehende WebSocket-Verbindung, der Relay reicht MCP-Anfragen mit Ende-zu-Ende-Signatur durch. Nur sinnvoll, wenn
   Agenten in der Cloud (nicht am eigenen Rechner) Bergwork bedienen sollen.
3. **Direkt Graph**: Für reine Lesezugriffe auf Microsoft-365-Daten braucht es Bergwork nicht – nur für die
   Projekt-Schicht (`.bergwork/projekt.json`, Zuordnungen, Zeiten), die über Variante 1 erreichbar wäre.
