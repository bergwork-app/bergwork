# Microsoft 365 über Microsoft Graph

Entwicklerdokument (Stand 11.11.2026, Runde 3, E2). Grundsatz aus `ARCHITEKTUR.md`: Die Daten bleiben in Microsoft 365,
Bergwork ist die projektzentrierte Oberfläche darüber. Desktop (Tauri) und Mobil nutzen dieselbe Graph-Logik in
TypeScript; nur die Anmeldung (alles, was ein Geheimnis berührt) liegt in Rust.

```
src/graph/            Graph-Logik (fetch, läuft in Webview, Browser, Node gleich)
  types.ts            Transport, Auth-Anbieter, KV-Speicher
  auth.ts             tauriAuth() (Rust-Befehle) | mockAuth() (Mock) | localStorageKv()
  http.ts             Token, 401→erneuern, 429/5xx→Retry-After, IdType=ImmutableId, nie Token an fremde Hosts
  capabilities.ts     Arbeits- vs. persönliches Konto, was ist erlaubt/lizenziert
  pull.ts             Lesen: Mail (Delta), Kalender (Serien), Kontakte, Teams, Planner/To Do, OneNote, Ablage, Bergwork-Dateien
  map.ts              applySnapshot(): Graph → Zustand (src/domain/types.ts, additive Felder `graph`)
  ops.ts              diffToOps(prev, next): Zustandsänderung → fachliche Operationen
  exec.ts             Operation → Graph-Anfragen (IDs auflösen, Idempotenz, 412-Auflösung)
  queue.ts            Ausgangs-Warteschlange (dauerhaft, Reihenfolge, Wiederholung, Konfliktmarke)
  docs.ts             Bergwork-eigene Daten als JSON in M365 (Projekt, Einrichtung, persönlich, Stempeluhr)
  sync.ts             startGraphSync(storeApi, options) – der Einhängepunkt
  boot.ts             bootGraph() – fertige Verdrahtung mit Store und Plattform
  mock/               Mock-Graph-Server (store, data aus seed.ts, server), OpenAPI-Prüfung + Teilmenge
src-tauri/src/auth/   Anmeldung (OAuth 2.0 Auth-Code + PKCE, Loopback/Deep-Link, Refresh, Schlüsselbund)
mock-graph/           serve.ts (HTTP), Dev-Proxy-Konfiguration und -Szenario, OpenAPI-Extraktion, Berechtigungsabfrage
```

## 1. Einhängepunkte

**Frontend** (einmal nach `initPlatform()` in `main.tsx`):

```ts
import { bootGraph } from "./graph/boot";
bootGraph(); // Tauri: Rust-Anmeldung; Web: nur mit ?graphMock=http://127.0.0.1:4545 bzw. VITE_GRAPH_MOCK, sonst nichts
```

`bootGraph()` ruft `startGraphSync(storeApi, options)` mit `src/store/store.ts` (`getState`, `onStateChange`,
`applyExternal`, `startReal`, `getMode`, `mutate`) und meldet über `registerMicrosoftSignIn` (E1, `platform/session.ts`)
den Knopf „Mit Microsoft anmelden“ an. `graphSync()` liefert danach den Controller:
`login()`, `logout()`, `syncNow()`, `flush()`, `status()` (Konto, Fähigkeiten, offene Änderungen, letzter Abgleich,
Fehler, eingeschränkte Bereiche), `queue`, `transport` (für Datei-/Anhang-Inhalte), `stop()`.
Der Stand steht zusätzlich im Zustand unter `state.graph` (Konto, `lastSync`, `pending`, `error`), Konflikte an den
Einträgen (`<eintrag>.graph.conflict`) und im Protokoll `state.sync` („Konflikt: …“).

Optionen von `startGraphSync`: `auth` (Pflicht), `kv` (Pflicht), `fetch`, `intervalMs` (60 s), `blob`/`storeBlob`
(IndexedDB-Inhalte), `onlineRoots(state)` (welche Ablage-Wurzeln direkt über Graph laufen – mobil alle, Desktop keine,
dort synchronisiert der OneDrive-Client), `mailWindowDays` (120), `capabilities` (Tests), `manual` (Tests).

**Rust** (`src-tauri/src/lib.rs`, von E1/Hauptagent einzuhängen – `lib.rs` wurde von E2 nicht geändert):

```rust
mod auth;
// .setup(|app| { …; auth::setup(app)?; Ok(()) })
// generate_handler![…,
    auth::commands::graph_auth_get_config,
    auth::commands::graph_auth_set_config,
    auth::commands::graph_auth_login,
    auth::commands::graph_auth_logout,
    auth::commands::graph_auth_account,
    auth::commands::graph_auth_token,
    auth::commands::graph_auth_admin_consent_url,
    auth::commands::graph_auth_admin_consent,
    auth::commands::graph_auth_pending,
    auth::commands::graph_auth_check_consent,
    auth::commands::graph_auth_refresh_scopes,
    auth::commands::graph_auth_consent_self,
    auth::commands::graph_auth_tenant_of,
    auth::commands::graph_auth_account_hint,
    auth::commands::graph_auth_cancel,          // wartenden Browser-Schritt abbrechen
    auth::commands::graph_auth_decide_switch,   // Kontowechsel: neues Konto behalten oder bisheriges zurück
// ]
// mobil im Deep-Link-Handler: auth::deliver_redirect(&url);
```

Abhängigkeiten sind in `src-tauri/Cargo.toml` ergänzt (ureq ~3.4 mit rustls/ring, sha2, base64, getrandom, keyring 3.6
je Betriebssystem). Die CSP in `tauri.conf.json` erlaubt `graph.microsoft.com` schon; für Datei-Downloads (Graph leitet
`/content` auf `*.sharepoint.com` bzw. `*.1drv.com` um) muss `connect-src` noch `https://*.sharepoint.com https://*.1drv.com https://*.files.1drv.com` bekommen.

## 2. App-Registrierung (einmal je Unternehmen, oder eine mehrmandantenfähige App von berg:work)

1. Entra Admin Center → App-Registrierungen → Neu. Unterstützte Kontotypen: **„Konten in einem beliebigen
   Organisationsverzeichnis und persönliche Microsoft-Konten“** (für den Test mit outlook.com; nur Firmen: „… in diesem
   Organisationsverzeichnis“ und Mandant = Domain/GUID).
2. Authentifizierung → Plattform **„Mobile und Desktopanwendungen“**, Umleitungs-URIs `http://localhost` (Port wird bei
   Loopback ignoriert) und für Mobil `msauth.app.bergwork.projects://auth`. Kein Geheimnis, kein Zertifikat (öffentlicher Client).
3. API-Berechtigungen → Microsoft Graph → Delegiert: die Liste aus Abschnitt 3 eintragen; ein Globaler Administrator
   erteilt die Admin-Zustimmung (Unternehmenseinrichtung → Knopf, oder Link aus `graph_auth_admin_consent_url`).
4. In Bergwork (Unternehmenseinrichtung) Client-ID und Mandant eintragen → `graph_auth_set_config`. Alternativ per
   Umgebungsvariable/Gruppenrichtlinie: `BERGWORK_GRAPH_CLIENT_ID`, `BERGWORK_GRAPH_TENANT_ID`, `BERGWORK_GRAPH_AUTHORITY_HOST`,
   `BERGWORK_GRAPH_BASE_URL`, `BERGWORK_GRAPH_REDIRECT_PORT`. Keine Codeänderung nötig.

Mandant `common` lässt beide Kontoarten zu. Ablauf (src-tauri/src/auth/mod.rs `Auth::login`, seit 0.1.5 zweistufig
wie bei MSAL-Apps üblich – inkrementelle Zustimmung): Stufe 1 im Browser nur `openid profile offline_access User.Read`
(Konto, Mandant `tid`); Stufe 2 still über das Refresh-Token **die eine Liste** aus §3 (seit 0.1.93, Rückmeldung 20.12.2026:
„eine Zustimmung, danach geht alles“; Microsoft: „Refresh tokens are valid for all permissions that your client has
already received consent for“). Fehlt dafür die Zustimmung, fragt die App still an, was erteilt ist (`.default`): Ist mehr
als das Konto erteilt (Büro mit älterer Freigabe, oder die IT hat bewusst etwas ausgelassen), läuft alles damit weiter und
ein Hinweis bringt einmal den einen Link (graph/sync.ts `noticeConsent`). Ist nur das Konto erteilt (Microsofts
Standardrichtlinie, §2a): **Administrator** (`wids`: Globaler Administrator, Administrator für privilegierte Rollen,
Cloudanwendungs-, Anwendungsadministrator) → gleich im Anschluss die Firmenzustimmung im Browser (`/adminconsent` mit der
Liste ausdrücklich, `Auth::consent_for_org`), ein Schritt; **sonst** wartende Anmeldung und `admin_consent_required: …` –
die App zeigt „Ein Schritt fehlt noch“ mit dem Link für die IT (`.default`, kurz genug für Mail) und prüft still
(`graph_auth_check_consent`, „Erneut prüfen“). Persönliches Konto → zweiter Browser-Schritt mit den persönlichen
Berechtigungen. Kehrt schon Stufe 1 mit `access_denied` zurück (auch ohne Beschreibung, `error_subcode=cancel` – so
antwortet Microsoft nach „Administratorgenehmigung erforderlich“), heißt das `consent_declined: …`, nicht „abgebrochen“.
Einzelheiten und Oberfläche: docs/onboarding/ONBOARDING.md „Zustimmung fehlt“, für die IT docs/onboarding/FUER-DIE-IT.md.
Bei `consumers` gleich das Persönliche in einem Schritt.

Zusätzliche Befehle seit 0.1.5: `graph_auth_pending`, `graph_auth_check_consent`, `graph_auth_consent_self`,
`graph_auth_tenant_of` (Mandanten-ID zur Domain ohne Anmeldung, `/{domain}/v2.0/.well-known/openid-configuration`),
`graph_auth_account_hint` (Firmenadresse des Windows-Kontos: `whoami /upn`, sonst Office-Identitäten in HKCU).
Seit 0.1.9 `graph_auth_refresh_scopes`: angemeldetes Konto holt still (Refresh-Token, kein Browser) nach, was die IT
inzwischen freigegeben hat – „Neu prüfen“, nach „Ich bin Administrator – jetzt freigeben“ und einmal je App-Start, wenn
Admin-Berechtigungen fehlen. Vorher erneuerte `token()` nur mit den einmal erteilten Berechtigungen, eine spätere
Freigabe über den Zustimmungslink kam ohne Ab- und Anmelden nie an (Bürotest 20.11.2026). `auth.log` nennt angefragte
und erteilte Berechtigungen.

Tokens: Zugriffstoken nur im Speicher; Refresh-Token im Schlüsselbund (Windows-Anmeldeinformationen, macOS-Schlüsselbund,
Linux Secret Service, Android-Keystore über `src-tauri/src/mobile.rs`, docs/ANDROID.md). Ohne Schlüsselbund (Linux ohne Secret Service) nur im Speicher → nach Neustart
neu anmelden (`persistent: false` in `graph_auth_get_config`). Nie unverschlüsselt auf der Platte. Kontoanzeige
(Name, E-Mail, Mandant, erteilte Berechtigungen) liegt unkritisch in `graph-account.json` im App-Datenordner.

### 2a. Die Registrierung von berg:work (eingebaut seit 18.11.2026)

- Anwendungs-ID (Client-ID) `2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3`, Objekt-ID `00000000-0000-0000-0000-000000000000`,
  Verzeichnis `11111111-2222-4333-8444-555555555555`.
- Angelegt per Gerätecode und Graph (`POST /applications`) mit „Microsoft Graph Command Line Tools“: Kontotypen
  `AzureADandPersonalMicrosoftAccount`, `requestedAccessTokenVersion` 2, öffentlicher Client mit `http://localhost` und
  `msauth.app.bergwork.projects://auth`, alle 26 delegierten Berechtigungen aus §3. Kein Geheimnis, kein Zertifikat.
- Noch nicht herausgeberverifiziert (braucht eine eingetragene Firma im Microsoft AI Cloud Partner Program und eine
  verifizierte eigene Domain als Herausgeberdomain); bis dahin zeigt das Zustimmungsfenster „nicht verifiziert“.
- Firmen mit Microsofts Standard-Zustimmungsrichtlinie (seit Juli 2025 dürfen Nutzer Mail.*, Calendars.*,
  Files.*.All, Sites.Read.All nicht selbst zustimmen) brauchen einmal die Administratorzustimmung über den Link der App;
  eine eigene Registrierung der Kunden-IT entfällt.

### 2b. Windows-Konto direkt (WAM) – geprüft, nicht gebaut (18.11.2026)

Florians Frage: die App soll über das Windows-Konto direkt prüfen, ob die Rechte ausreichen. Der Weg dafür ist der Web
Account Manager (WAM), den Office, Teams und MSAL-Apps unter Windows nutzen: Anmeldung mit dem Konto, mit dem Windows
angemeldet ist, ohne Browser. Bräuchte: zusätzliche Umleitungs-URI `ms-appx-web://Microsoft.AAD.BrokerPlugin/2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3`
in der Registrierung, Aufruf von `WebAuthenticationCoreManager` (WinRT) über das `windows`-Crate bzw. das
`IWebAuthenticationCoreManagerInterop`-Fensterhandle der Tauri-App, eigene Token-Verwaltung neben der heutigen
(Refresh-Token hält dann Windows), Tests nur auf echtem Windows mit Firmenkonto. Hilft nur, wenn Windows mit dem
Firmenkonto angemeldet bzw. das Konto in Windows hinterlegt ist (Entra-joined oder „Auf Arbeits- oder Schulkonto
zugreifen“); an den Rechten ändert es nichts – fehlt die Freigabe, meldet auch WAM `consent_required`. Gewinn: ein
Browser-Schritt weniger und Single Sign-on. Aufwand grob 4–6 Arbeitstage inkl. Windows-Testrechner. Stattdessen
liest 0.1.5 nur die Adresse des Windows-Kontos als Vorschlag (`graph_auth_account_hint`) und erfährt Konto und Mandant
über Stufe 1.

## 3. Berechtigungen (delegiert) – Begründung, Admin-Zustimmung, persönliche Konten

Quelle für „Admin“ und „persönlich“: Microsoft Graph permissions reference
<https://learn.microsoft.com/en-us/graph/permissions-reference> (abgerufen 11.11.2026). Zusätzlich je Operation gegen
Microsofts Berechtigungsdienst geprüft (Abschnitt 8, `mock-graph/minimal-permissions.mjs`).

Seit 0.1.93 **eine Liste, eine Zustimmung** (`SCOPES_WORK` in src-tauri/src/auth/oauth.rs = `WORK_SCOPES` in
src/graph/scopes.ts, Test `graph/scopes.test.ts`). Die früheren Stufen (Nutzer, Admin, „optional“, „Datenbibliothek“)
und ihre eigenen Zustimmungslinks sind weg. Gestrichen, weil vollständig abgedeckt: `Notes.ReadWrite` (von
`Notes.ReadWrite.All`), `TeamMember.Read.All` (von `TeamMember.ReadWrite.All`, „List members of team“). Beide zählen beim
Rückfall weiter (`LEGACY_SCOPES`), damit Büros mit älterer Freigabe nichts verlieren. Begründung je Recht in Klartext:
docs/onboarding/FUER-DIE-IT.md (dieselben Sätze wie in der App, i18n `scope.*`).

„Admin“ = laut permissions reference nur mit Administratorzustimmung; „MS-Regel“ = Microsofts Standardrichtlinie
`microsoft-user-default-recommended` lässt Nutzer es nicht selbst freigeben (2025/2026). Praktisch braucht jede Firma
einmal die Administratorzustimmung.

| Berechtigung | Admin | persönlich | wofür |
|---|---|---|---|
| User.Read | nein | ja | eigenes Profil, Anmeldung |
| Mail.ReadWrite | MS-Regel | ja | Ordner, Nachrichten (Delta), verschieben, kennzeichnen, Entwürfe, Projektordner anlegen |
| Mail.Send | nein | ja | senden (Entwurf → send) |
| MailboxSettings.Read | MS-Regel | ja | Outlook-Hauptkategorien, eigene Arbeitszeiten; fehlt sie, bleibt die bekannte Liste bzw. 40 h Mo–Fr |
| Calendars.ReadWrite | MS-Regel | ja | eigener Kalender inkl. Serien, Zusagen, Kalender „Bergwork Zeiten“ |
| Contacts.ReadWrite | MS-Regel | ja | eigene Kontakte |
| Tasks.ReadWrite | MS-Regel | ja | Planner (Arbeit) bzw. To Do (persönlich) |
| Notes.ReadWrite | nein | **nur persönlich** | eigene Notizbücher (Arbeitskonten: Notes.ReadWrite.All) |
| Files.ReadWrite.All | MS-Regel | ja | OneDrive, Projektablage in SharePoint (mobil/ohne Sync), Bergwork-Dateien |
| Sites.Read.All | MS-Regel | nur Arbeit | SharePoint-Site der Projektablage finden, gefolgte Sites, Listen der Site |
| Sites.Manage.All | nein (Richtlinie) | nur Arbeit | Bibliothek „berg:work-Daten“ einmal anlegen (versteckt, #344) |
| Mail.ReadWrite.Shared / Mail.Send.Shared | MS-Regel / nein | nur Arbeit | Firmenpostfach (info@) – Zugriff steuert Exchange |
| Calendars.ReadWrite.Shared | MS-Regel | nur Arbeit | Kalender der Kollegen (Freigabe in Outlook nötig) |
| Contacts.ReadWrite.Shared | MS-Regel | nur Arbeit | Unternehmenskontakte im Firmenpostfach |
| Team.ReadBasic.All, Channel.ReadBasic.All | nein | nur Arbeit | gemeinsames Team, Projektkanäle finden |
| Channel.Create | **ja** | nur Arbeit | Projektkanal anlegen |
| Channel.Delete.All | **ja** | nur Arbeit | Projektkanal beim „Projekt löschen…“ mitlöschen (Haken, zweite Rückfrage) |
| ChannelMessage.Read.All | **ja** | nur Arbeit | Kanalnachrichten lesen |
| ChannelMessage.Send | nein | nur Arbeit | in Projektkanälen schreiben, antworten, reagieren |
| ChannelMessage.ReadWrite | **ja** | nur Arbeit | eigene Kanalnachrichten bearbeiten/löschen |
| Chat.ReadWrite | MS-Regel | nur Arbeit | persönliche Chats lesen/schreiben, anheften, Bitte „Aufnahme anfragen“ |
| Notes.ReadWrite.All | nein | nur Arbeit | Team-Notizbuch, Projekt-Notizbücher in der Team-Gruppe |
| TeamMember.ReadWrite.All | **ja** | nur Arbeit | Team-Besitzer/Mitglieder → Rollen (ROLLEN.md); „Aufnehmen“, „Zum Besitzer machen“ |
| offline_access, openid, profile | nein | ja | Refresh-Token, Konto |

Die Datenbibliothek (#344): `Sites.Manage.All` steht in der Liste; berg:work legt „berg:work-Daten“ damit einmal von
einem Verwalter-Gerät aus an (`POST /sites/{id}/lists`, `list.hidden`), sonst bleibt der Zustand in `.bergwork/`.
Teammitglieder schreiben und Kanäle löschen: `scopeGranted(account, scope)` in graph/capabilities.ts
(`caps.teamMembersWrite`, `caps.channelDelete`, `caps.dataLibraryCreate`); fehlt ein Recht (ältere Freigabe), öffnet der
Knopf Teams bzw. bleibt `.bergwork/`, und die Stelle bietet den einen Zustimmungslink an.

App-Registrierung (Entra-Portal): API-Berechtigungen = genau diese Liste (TeamMember.ReadWrite.All und
Channel.Delete.All ergänzen, Notes.ReadWrite und TeamMember.Read.All entfernen), damit `.default` sie abdeckt. Die
Zustimmung direkt in der App fragt die Liste ausdrücklich an und funktioniert auch vorher.

Bewusst **nicht**: Group.ReadWrite.All, Directory.Read.All, Organization.Read.All (Admin, zu breit),
Sites.ReadWrite.All (Files.ReadWrite.All genügt), User.ReadBasic.All (nicht gebraucht – Personen kommen aus den
Team-Mitgliedern). Fehlt ein Teil der Liste (ältere Freigabe, bewusst ausgelassen), sind nur die betroffenen Teile aus
(„eingeschränkt“), statt Fehler zu werfen. Admin-Zustimmung erteilen darf nur ein
Globaler Administrator bzw. Administrator für privilegierte Rollen (<https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent>,
<https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent>).

Hinweise aus der Prüfung: `GET /organization` nennt der Berechtigungsdienst nur mit Admin-Rechten → Bergwork liest es
„best effort“ (403 → Firmenname/Domain aus der Einrichtung bzw. der eigenen Adresse). Persönliche Konten bekommen kein
`/organization`, keine `/me/joinedTeams`, keine Chats, keinen Planner, keine Sites – das prüft `capabilities.ts` vorab.

## 4. Lesen: Graph → Zustand (`pull.ts` → `map.ts`)

| Bergwork | Graph | Abbildung |
|---|---|---|
| Ich, Personen | `/me`, `/teams/{id}/members` | `Person.graph.id` = Entra-ID, lokale ID stabil aus der Entra-ID; Teamrolle → `msRoles` |
| Unternehmen | `/organization` (best effort), Einrichtungsdatei | Name, Domain, Teamname, Firmenpostfach |
| Postfächer, Ordner | `/me/mailFolders` (+childFolders), Standardordner per `wellKnownName` | Standardordner → `inbox/sent/drafts/archive/trash`, „Projekte“ + Unterordner → `projects`/`project` (ID `<postfach>:p:<projekt>`), sonstige → `custom` |
| Mail-Kategorien | `/me/outlook/masterCategories`, `/users/{firmenpostfach}/outlook/masterCategories` | Hauptliste je Postfach → `Mailbox.categories` (`displayName`, Farbe `preset0…24` → Notion-Farbe); an der Mail steht der Outlook-Name (`categories`), Verwalten in Outlook; ohne `MailboxSettings.Read` bleibt die bekannte Liste |
| Arbeitszeiten | `/me/mailboxSettings` (nur eigenes Postfach; `/users/{id}/mailboxSettings` steht nicht in der API-Beschreibung) | `workingHours` (`daysOfWeek`, `startTime`/`endTime`) → `Mailbox.workingHours` (Tage, „HH:MM“); Sollzeit = Spanne minus Mindestpause des Landesprofils, persönliche Einrichtung geht vor (`domain/regional.ts`) |
| Mails | `…/mailFolders/{id}/messages/delta` je Ordner (Zeitfenster 120 Tage), Anhänge-Metadaten per `$batch` | Delta-Links im KV-Speicher; 410/syncStateNotFound → neu von vorn; Projektordner → Konversation gebunden; neue Antworten in gebundenen Konversationen wandern (wie eine Outlook-Regel) in den Projektordner, Anhänge werden nach der Projektregel abgelegt und ihr Inhalt nachgeladen |
| Termine | `/calendarView` (−60 bis +366 Tage, UTC) + Serienstämme per `$batch` | Serie → `recurrence` (täglich/werktags/wöchentlich/monatlich/jährlich, Ende/Anzahl); fehlende Vorkommen → `exceptions`; geänderte Vorkommen → eigener Termin mit `seriesId`; Projekt in eigener Outlook-Eigenschaft; `categories` gelesen (Abwesenheitskategorien, `domain/regional.ts`), „Als abwesend zählen“ schreibt `showAs: oof` |
| Kontakte | `/me/contacts`, `/users/{firmenpostfach}/contacts` | eigene (`ownerId`) bzw. Unternehmenskontakte; Projekte in eigener Eigenschaft |
| Kanäle, Chats | `/teams/{id}/channels` (+messages mit replies), `/me/chats` (+messages, pinnedMessages) | Thread → `parentId`, Reaktionen → Emoji, gelöscht → `deleted`, angeheftet (Chats) |
| Pläne, Buckets, Aufgaben | `/groups/{team}/planner/plans`, `/planner/plans/{id}/buckets|tasks`, Details per `$batch` | Plan ↔ Projekt (gespeicherte ID oder Titel „Nummer Name“); Bedeutung je Bucket (Grundart, Eigenschaften, Symbol, Farbe) aus `projekt.json` – fehlt sie, nur ein **unbestätigter Vorschlag** aus dem Namen (`guessStatus`), den jemand im Board bestätigt; `percentComplete` 0/50/100 aus Grundart/„Zählt als erledigt“ (`plannerPercent`); Kategorien ↔ Farben; Priorität; Checkliste |
| To Do (persönlich) | `/me/todo/lists`, `…/tasks?$expand=checklistItems` | Liste ↔ Projekt, To-Do-Status ↔ Status (`todoStatus`/`statusForTodo`: Offenes vor dem Startstatus = `deferred`); die Buckets selbst stehen nur in `projekt.json`; Erinnerung, Wichtigkeit |
| Notizbücher | `/me/onenote`, `/groups/{team}/onenote` (notebooks+sections, pages, content) | Seiten-HTML → Blöcke (Vorschau), Web-/Client-Link (`graph.webUrl`/`clientUrl`) für „In OneNote öffnen“; Inhalt nur für neue/geänderte Seiten |
| Geteilte Projektmails | `<Projektordner>/.bergwork/mails/index.json` (per `$batch`, ETag) + neue `.eml` | Kopien im gedachten Postfach `share:<Projekt>` mit Herkunft; Erledigt pro Projekt; Details `docs/PROJEKTMAILS.md` |
| Projekte | Ordner der Projektablage (SharePoint-Bibliothek, persönlich OneDrive/„Projekte“) + `.bergwork/projekt.json` | Ordner ohne Datei → „Als Projekt übernehmen“ (`folderCandidates`); Ordner weg → Projekt archiviert |
| Dateien | mobil/ohne Sync: Drive-Items per `$batch` je Ebene | `FileNode.graph` (Drive-/Item-ID, ETag); Desktop: lokaler Sync-Ordner (E1) |
| Einrichtung, Vorlagen | `/drives/{driveId}/items/{itemId}:/.bergwork/einrichtung.json` = Hauptablage (seit 0.1.11; Wegweiser `.bergwork/wegweiser.json` in Bibliothekswurzel und Team-Ablage; ältere Lage Team-Ablage bzw. App-Ordner wird weiter gelesen; persönlich: App-Ordner) | `setup`, `templates` |
| persönliche Einrichtung, Geräte, Stempeluhr | `/me/drive/special/approot:/einstellungen.json`, `zeiten.json` | zusammengeführt nach ID |
| Einstellungen, die dem Konto folgen | `/me/drive/special/approot:/ansichten.json` (`all`/`desktop`/`phone`), `chat.json` | je Feld, neueste Änderung gewinnt, bedingt geschrieben mit Wiederholung (`graph/prefs-sync.ts`, ARCHITEKTUR.md) |
| Chat-Gelesen-Stand | `/me/chats` → `viewpoint.lastMessageReadDateTime`; `POST /chats/{id}/markChatReadForUser` bzw. `markChatUnreadForUser` | auch in der Teams-App gelesen |
| Zeitsegmente (Zwei-Wege) | Kalender „Bergwork Zeiten“: `/me/calendars/{id}/calendarView/delta`, Eigenschaften unbekannter Termine per `$batch` | `timecal.ts`: verschoben/umbenannt/gelöscht/neu → Segment; Regeln `ZEITEN-ANALYTICS.md` §2 |

Lokale Änderungen, die noch in der Warteschlange stehen, werden beim Lesen nicht überschrieben. Ein gestörter Bereich
(z. B. 503) bricht nicht den ganzen Abruf ab (`limited` mit „vorübergehend“); gelöscht wird nur in tatsächlich gelesenen Bereichen.

## 5. Schreiben: `diffToOps(prev, next)` → Warteschlange → Graph

Die Ansichten bleiben unverändert: Sie ändern den Zustand über `mutate`; `startGraphSync` vergleicht (250 ms
gebündelt) und überträgt. Rückgängig erzeugt die Gegenoperation.

| Änderung im Zustand | Operation | Graph |
|---|---|---|
| neuer Projektordner (`project`/`custom`) im Postfach | `mailFolder.create` | `POST …/mailFolders/{parent}/childFolders` (vorhanden → übernehmen) |
| Ordner umbenannt/verschoben/gelöscht | `mailFolder.patch/delete` | `PATCH`, `POST …/move`, `DELETE` |
| Mail gelesen, Fahne/Fälligkeit, erledigt, Kategorien | `mail.patch` | `PATCH …/messages/{id}` (`isRead`, `flag`, `categories`) |
| Mail in anderen Ordner (z. B. Projekt zuordnen) | `mail.move` | `POST …/messages/{id}/move` (wartet, bis der Projektordner existiert) |
| Entwurf | `mail.draft` | `POST …/messages` bzw. `createReply`/`createForward` + `PATCH`, Anhänge `POST …/attachments` |
| gesendet | `mail.send` | Entwurf + `POST …/send` (Unterhaltung bleibt erhalten) |
| Projektmail geteilt / Erledigt / nicht mehr geteilt | `mailShare.put/patch/delete` | `GET /me/messages/{id}/$value` → `.eml` + `index.json` (If-Match) im Projektordner; Antwort auf eine geteilte Kopie als MIME-Entwurf (`POST /me/messages`, In-Reply-To/References) |
| endgültig gelöscht | `mail.delete` | `DELETE` bzw. aus „Gelöschte“ `POST …/permanentDelete` |
| Termin neu/geändert/gelöscht | `event.create/patch/delete` | `POST/PATCH/DELETE …/events` (nur geänderte Felder) |
| Zusage | `event.respond` | `accept`/`tentativelyAccept`/`decline` |
| Vorkommen gelöscht / gelöst | `event.cancelOccurrence` / `event.detach` | Instanz suchen (`/instances`) → `DELETE` bzw. `PATCH` |
| Kontakt (nach Bestätigung) | `contact.create/patch/delete` | `/me/contacts` bzw. Firmenpostfach |
| Projektkanal, Chat | `channel.create`, `chat.create/rename` | `POST /teams/{id}/channels`, `POST /chats`, `PATCH /chats/{id}` |
| Nachricht, Antwort, Bearbeiten, Löschen, Reaktion, Anheften | `message.*` | `POST …/messages|replies`, `PATCH`, `softDelete`, `setReaction/unsetReaction`, `pinnedMessages` |
| neues Projekt | `project.folder`, `project.plan`, `project.doc` (+ Ordner/Kanal/Notizbuch/Buckets/Aufgaben über ihre Sammlungen) | Ordner in der Ablage, Planner-Plan (persönlich To-Do-Liste), `.bergwork/projekt.json` |
| Projekt umbenannt | `project.rename` | Plan-Titel (`If-Match`), To-Do-Liste |
| Bucket, Aufgabe | `bucket.*`, `task.*` | Planner mit `If-Match`; Notiz/Checkliste über `/details`; To Do inkl. Checklisteneinträge |
| Notizbuch/Abschnitt/Seite | `notebook/section/page.create` | OneNote (Team-Gruppe bzw. eigenes) |
| Einrichtung/Vorlagen, persönlich, Stempeluhr | `doc.setup/personal/time` | JSON-Datei `PUT …:/content` mit `If-Match` |
| Dateien (nur online geführte Wurzeln) | `file.create/upload/patch/delete` | Drive-Items |
| Zeitsegment beendet/geändert/gelöscht | `segment.*`, `workSegment.*` | `POST /me/calendars` (einmal), `POST …/calendars/{id}/events`, `PATCH /me/events/{id}` mit `If-Match`, `DELETE` |

**Warteschlange** (`queue.ts`): im KV-Speicher dauerhaft; gleicher Schlüssel → zusammengefasst (neueste Felder, älteste
Basis; zurück auf Basis → entfällt; Änderungen an noch nicht angelegten Einträgen gehen in der Neuanlage auf);
Reihenfolge Behälter → Inhalte → Löschungen; abhängige Operationen warten (`defer`); 429/5xx → Backoff bzw.
`Retry-After`; 401 → Token erneuern, sonst „Anmeldung erforderlich“.
Verworfen wird nur bei endgültiger Ablehnung des Servers (403, 404, 400 …). **Netz weg** (Status 0, auch beim Holen des
Tokens), **Anmeldung nötig** (Token fehlt/abgelaufen, Freigabe entzogen) und `navigator.onLine === false` pausieren nur:
kein Versuchszähler, `op.paused` + `state.graph.paused`, Banner „N Änderungen warten“ (shell/AccountBanner.tsx), beim
`online`-Ereignis sofort weiter. 429/5xx über 8 Versuche: Marke „noch nicht übertragen – versucht es weiter“, weiter alle
≤ 15 min. Abmelden/Kontowechsel legt Ausstehendes je Konto (Mandant + Objekt-ID) beiseite (`queue:parked`, graph/account.ts)
samt gesichertem Stand (statefile `keep` mit Konto); meldet sich dasselbe Konto wieder an, bietet die App „Wiederherstellen
und übertragen“ an (Prüfung An-/Abmeldung 20.11.2026).

**Konto und Rollen** (Prüfung 20.11.2026): Refresh-Tokens liegen je Konto (`refresh:<client>:<host>:<tid>:<oid>`), der
Stand ist an Mandant + Objekt-ID gebunden (Adresse darf sich ändern). Nimmt die IT eine Berechtigung zurück, erneuert die
Rust-Schicht still mit `https://graph.microsoft.com/.default` (was noch erteilt ist); die Oberfläche sieht weniger
Berechtigungen am Konto, prüft die Fähigkeiten neu und zeigt „IT hat Berechtigungen zurückgenommen“. Teamrollen: gelesene
Mitglieder ersetzen die Rollen (wer fehlt, verliert sie); fehlt das gewählte Team unter `/me/joinedTeams`, fällt die eigene
Teamrolle mit Hinweis weg; kein Abgleich über den Teamnamen. Globaler Admin: `wids`-Claim im ID-Token, sobald das
App-Manifest `groupMembershipClaims: "DirectoryRole"` setzt (keine Graph-Berechtigung; ohne Claim bleibt die Rolle unbekannt).

**Idempotenz**: Neuanlagen tragen die Bergwork-ID als Outlook-Eigenschaft (Mail, Termin, Kontakt) bzw. werden über Name
(Ordner, Kanal, Notizbuch: 409 → vorhandenes übernehmen), Titel (Planner) oder Inhalt (Nachrichten) wiedererkannt, wenn
der letzte Versuch ohne Antwort endete. Senden über Entwurf + `send` (prüft vor Wiederholung, ob schon gesendet).
Domänenfunktionen, die Einträge klonen (Vorkommen lösen, duplizieren), erben die Graph-ID des Originals – das wird
erkannt (`stripCopies`) und die geerbte Verknüpfung entfernt.

**Konflikte**: Planner, Bergwork-Dateien und Dateien mit ETag/`If-Match`. Bei 412 holt Bergwork die aktuelle Fassung: Hat
Microsoft 365 *andere* Felder geändert, wird mit frischem ETag wiederholt; *dasselbe* Feld → Microsoft 365 gewinnt, der
Eintrag bekommt `graph.conflict = { at, text }` und `state.sync` einen Eintrag „Konflikt: …“. Bergwork-Dateien werden auf
oberster Schlüsselebene zusammengeführt. 403/404 → Marke statt Endlosschleife.

## 6. Fähigkeiten (`capabilities.ts`)

| | Arbeitskonto | persönliches Konto (outlook.com) |
|---|---|---|
| Mail, Kalender, Kontakte, OneNote, OneDrive | ja | ja |
| Teams-Kanäle (lesen) / Kanalnachrichten | ja / mit Admin-Zustimmung | aus |
| Teams-Chats | ja | aus (Teams privat hat keine Graph-API) |
| Aufgaben | Planner im gemeinsamen Team | Microsoft To Do (Liste je Projekt) |
| Projektablage | SharePoint-Bibliothek | eigenes OneDrive, Ordner „Projekte“ |
| Firmenpostfach, Kollegen-Kalender, Admin-Zustimmung | ja | aus |

Erkannt am Mandanten (`9188040d-…` = persönlich) und an den erteilten Berechtigungen; bei Arbeitskonten zusätzlich je
eine Probe (keine Teams-/Exchange-Lizenz → aus statt Dauerfehler). Lokal angelegte Kanäle/Chats bleiben ohne Teams lokal.

## 7. Bergwork-Dateien in Microsoft 365 (`docs.ts`)

Was es in M365 nicht gibt, liegt als JSON in M365, damit alle Geräte dasselbe sehen:
`<Projektordner>/.bergwork/projekt.json` (Variablen, Rollen, Team, Verknüpfungs-IDs, Bergwork-Aufgabenfelder wie
Kommentare/Anlagen/Verlauf/externe Bearbeiter, **Status-Definition** `statuses` je Planner-Bucket über `graphId` bzw. ohne
Planner mit lokaler `id`; Eingang/Ausgang stehen nicht darin, sie ergeben sich aus dem Muster des Unternehmens,
`folderRoles` älterer Stände wird nicht mehr gelesen), `<Hauptablage>/.bergwork/einrichtung.json` (fester Ort
über Drive-/Item-ID, Ursprung `origin`, Verwalter `steward`, Protokoll `history`, Team `teamId`, Firmenpostfach
`companyMailbox`; Kollegen finden sie über `.bergwork/wegweiser.json` in Team-Ablage und Bibliothekswurzel – siehe
`graph/ablage.ts`, `domain/einrichtung.ts`)
(Unternehmenseinrichtung inkl. Standardablauf `workflow`, Namen der Grundarten `kindLabels`, Nummernschema
`numberScheme`, Ordner ohne Vorlage `folders`, Muster des Eingangsordners `inboxPattern`, Standardverhalten `behavior`; Vorlagen mit Ablauf,
eigenem Nummernschema), App-Ordner `einstellungen.json` (persönliche Einrichtung inkl. persönlicher Abweichung `behavior`,
Geräte) und `zeiten.json` (Stempeluhr). Vertragstest Eingangsordner/Kategorien/Einstellungen:
`src/graph/generalize.contract.test.ts`. `project.doc` wartet, bis neue Planner-Buckets ihre
Graph-ID haben; unbestätigte (geratene) Status werden nicht gespeichert. Vertragstest: `src/graph/status.contract.test.ts`
(zweites Gerät liest dieselbe Bedeutung, Planner und To Do).

## 8. Tests und Prüfmittel

| Was | Wie | Ergebnis (11.11.2026) |
|---|---|---|
| Vitest Vertragstests `src/graph/contract.test.ts` | Mock-Graph ohne Netz (`mock.fetch`), Store-Nachbau, **jede Anfrage gegen die OpenAPI-Teilmenge geprüft** | 21/21 |
| Vitest Vertragstest geteilte Projektmails `src/graph/mailshare.contract.test.ts` | Chef teilt, zweites Konto sieht, antwortet mit Headern, Erledigt pro Projekt, Lösen | 1/1 (12.11.2026) |
| Vitest Unit `src/graph/unit.test.ts` | diffToOps, Zusammenfassen, Serien, OneNote-HTML, HTTP-Client, Fähigkeiten | 19/19 |
| Rust `src-tauri/src/auth` | Entra-Nachbau: PKCE-Ablauf, Refresh, fehlende Admin-Zustimmung, `common` persönlich/Arbeit, Loopback, Deep-Link | 16/16, Clippy (deny all) sauber |
| OpenAPI | `mock-graph/extract-openapi.py` zieht aus `msgraph-metadata` (Commit `ab170ed`) genau die genutzten Pfade/Schemas → `src/graph/mock/openapi-subset.ts`; `mock/openapi.ts` prüft Pfad, Methode, Feldnamen (rekursiv, `@odata.type`, Planner-Open-Types) | 82 Pfade (seit Kern-Paket A mit `/me/messages/{id}/$value`), 605 Schemas, 0 Verstöße |
| Microsoft Dev Proxy | `mock-graph/devproxy-check.sh <devproxy> <out> work|personal`: echte Graph-Adresse → Dev Proxy (zufällige 429/500/502/503/504, RetryAfterPlugin, Best-Practice-Plugins, Minimal-Berechtigungen) → Umleitung auf den Mock | siehe Bericht; fand zwei echte Fehler (Retry-After im `$batch` missachtet; ein 500 brach den ganzen Abruf ab) – behoben |
| Minimal-Berechtigungen | `node mock-graph/minimal-permissions.mjs <out.md>` fragt Microsofts Berechtigungsdienst je Operation (Arbeit/persönlich) | führte zu ChannelMessage.ReadWrite (fehlte), Sites.Read.All statt ReadWrite, ohne User.ReadBasic.All |

Teilmenge neu erzeugen (nach neuen Graph-Anfragen schlägt der Vertragstest mit „Pfad nicht in der Graph-API-Beschreibung“ fehl):
`mock-graph/update-openapi-subset.sh <openapi.yaml> <commit> [python mit PyYAML]` (schneidet contract-, timecal- und mailshare-Vertragstest mit; YAML von
`https://raw.githubusercontent.com/microsoftgraph/msgraph-metadata/<commit>/openapi/v1.0/openapi.yaml`).

Mock lokal starten (Web-Vorschau mit echtem Ablauf oder Tauri gegen den Mock):
`npx vite-node mock-graph/serve.ts -- --port 4545 [--personal] [--no-consent] [--fresh]` (ohne Admin-Zustimmung bis
`GET /{tenant}/v2.0/adminconsent`, ohne Einrichtungsdatei – Onboarding, `src/graph/consent.contract.test.ts`), dann Web `?graphMock=http://127.0.0.1:4545`
bzw. Tauri mit `BERGWORK_GRAPH_MOCK=http://127.0.0.1:4545 BERGWORK_AUTH_AUTO_FOLLOW=1` (Anmeldung ohne Browser, nur
gegen Loopback-Mock erlaubt). Mit Browser, aber nicht dem Standardbrowser: `BERGWORK_AUTH_BROWSER=<programm>` und
`BERGWORK_AUTH_BROWSER_ARGS` (z. B. Edge mit `--user-data-dir=…`, ebenfalls nur gegen den Mock). Der Mock spricht auch `/{tenant}/oauth2/v2.0/authorize|token` mit PKCE-Prüfung.
Am Token-Endpunkt antwortet er wie Entra: nicht erteilte Rechte ergeben `invalid_grant`/AADSTS65001, nur `.default`
liefert das Erteilte (#382, `src/graph/token-codeweg-382.contract.test.ts`). Die Playwright-Tests melden sich über
`mockAuth` an, nicht über Rust; die echte Desktop-Anmeldung gegen den Mock prüft
`desktop_sign_in_against_the_js_mock` (src-tauri/src/auth/tests.rs, `--ignored`, Aufruf dort).

Dev Proxy wird nicht ins Repo/System installiert: Release-ZIP entpacken, eigenes HOME je Lauf, Zertifikat nur über
`NODE_EXTRA_CA_CERTS` für den Testprozess. Das Szenario prüft vorab ohne Token, ob die Umleitung greift.
Dev Proxy 3.3.1: Minimal-Berechtigungs-Plugin nutzt einen abgeschalteten Dienst; 4.0.0 nutzt `graph-devx-api.microsoft.com` (funktioniert).

## 9. Grenzen / offen

- Kein echter Mandant verfügbar: Business-Funktionen sind nur gegen Mock + OpenAPI + Dev Proxy geprüft; mit einem
  outlook.com-Konto lassen sich Mail, Kalender, Kontakte, OneDrive, OneNote, To Do echt testen.
- Mail-Anhänge > 3 MB (Upload-Sitzung) und Datei-Uploads > 250 MB noch nicht.
- Kanalnachrichten anheften gibt es in Graph nicht (bleibt lokal); Chat-Antworten werden als Zitat gesendet.
- Planner-Kommentare, Erinnerungen, Wiederholung: in der Projektdatei (Planner-API kennt sie nicht); To Do hat Erinnerung nativ.
- Mobil: Android seit Handy-Etappe 4 (Keystore, Deep-Link, docs/ANDROID.md); iOS fehlt noch (Schlüsselbund `apple-native`, Mac nötig).
- Gleichzeitiges Anlegen und sofortiges lokales Löschen innerhalb derselben Sekunde kann ein verwaistes Objekt in M365 lassen.
