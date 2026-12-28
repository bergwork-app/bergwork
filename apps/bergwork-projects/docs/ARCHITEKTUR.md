# Bergwork Projects – Aufbau (Neubau November 2026)

Entwicklerdokument, kein Nutzerzitat. Originalanweisungen: `interne Notiz`.

## Das Kernproblem (wichtigster Abschnitt)

Heute ist in Büros das **Programm die Hauptebene und das Projekt nur Unterebene**: Outlook, Teams, Planner, Kalender,
OneNote haben jeweils ein eigenes Ablagesystem und damit eine eigene, parallele Kopie der Projektaufteilung (Mailordner,
Kanäle, Pläne, Notizbuch-Abschnitte). Dokument-Programme (CAD, Word, Excel) haben das Problem nicht – sie öffnen Dateien
aus der einen gemeinsamen Ordnerstruktur. Bergwork Projects **dreht die Hierarchie um**: Projekt = Hauptreiter (links),
Programme = Unterreiter (oben). Die Daten bleiben vollständig in Microsoft 365; Bergwork ist die projektzentrierte
Oberfläche darüber. Branchenneutral (die mitgelieferten Branchenvorlagen sind nur Beispiele).

- **Ein Projekt ist primär ein Ordner** auf dem geteilten Laufwerk / SharePoint / OneDrive. Alles andere nimmt, was das
  jeweilige Programm passend anbietet (Outlook-Ordner, Teams-Kanal im gemeinsamen Team, OneNote-Notizbuch/Abschnitt …).
- Desktop arbeitet auf dem lokal synchronisierten OneDrive-Ordner (schnell), mobil direkt auf OneDrive/SharePoint.
- Kern ist die Projekt-Zentrierung. Stempeluhr (optional), Vorlagen, Variablen, Mail-Erledigt-Haken sind Extras.
- Keine Externen. Rechnungen eher später in eigener Software.
- Selten Gebrauchtes (Signaturen, Regeln, Abwesenheit, Teams-/OneNote-Einstellungen) nicht nachbauen, sondern direkt im
  Microsoft-Programm öffnen. Notes = OneNote-Betrachter + „In OneNote bearbeiten“.
- Maßstab: Alles, was man in einem Programm mindestens einmal im Monat braucht, geht in Bergwork.
- Rollen aus Microsoft übernehmen (Admin-Zustimmung, Team-Besitzer/Mitglieder, SharePoint-/Exchange-Rechte), Bergwork
  ergänzt nur „darf Projekte anlegen“ / „darf Vorlagen ändern“.

## Grundentscheidungen (vom Nutzer, nicht ändern)

- Titelleiste mit Bergwork-Icon und Wortmarke in **Bergschrift** („berg:work“ + PROJECTS). Keine Pfadleiste
  („Unternehmen › Projekt › Mail“) – die UI macht den Kontext schon klar. Kein Projektkopf, der wiederholt, was links steht.
- Die Reiter Dateien/Mail/Aufgaben/… sind die prominente Hauptnavigation des Inhaltsbereichs.
- Projektleiste: Umschalter Persönlich/Unternehmen **filtert nur die Liste**; die Bereiche selbst sind eigene Einträge
  („Alex Weber“, „Unternehmen“) wie Seiten in der Notion-Seitenleiste. Keine „Heute“-Startseite (wäre doppelt).
- Links **eine** Projektleiste: großer Umschalter **Persönlich / Unternehmen**, darunter Projekte.
  Projekt = Name + Zahl offener Aufgaben/Mails, darunter eigener Fortschrittsbalken mit Prozent (rot → orange → grün).
  Persönlich filtert auf Projekte mit eigener offener Arbeit; „Wartet extern“ und „Erledigt“ zugeklappt.
  Unten „+ Neues Projekt“. Rechtsklick → „Als Vorlage speichern“. Mail auf Projekt ziehen → ganze Konversation zugeordnet.
- Oben Reiter: Dateien, Mail, Aufgaben, Chat, Kalender, Kontakte, Notes, Auswertung (Unternehmen zusätzlich Projekte, Mitarbeiter, Vorlagen).
- **Auswertung** ist ein Reiter wie die Programme – in allen drei Bereichen (persönlich: meine Arbeitszeit und wofür;
  Projekt: Zeit, Budget, Abrechnung; Unternehmen: Projekte im Vergleich, Auslastung nur mit Freigabe). Begründung:
  Die Hierarchie Projekt › Programm gilt auch hier; ein eigener globaler Analytics-Bereich wäre ein zweiter Ort.
  Der Kalender bleibt der Ort zum Korrigieren einzelner Segmente, die Zeitleiste die Stempeluhr. Details, Sync-Regeln,
  Datenschutz: `docs/ZEITEN-ANALYTICS.md`.
- Unten über die ganze Breite: links Arbeitszeit (Start, Dauer, Play/Pause/Ende), rechts aktuelle Tätigkeit.
- Angedockte Flächen, keine schwebenden Inseln; vertikale Trennlinien ziehbar; Vorschau nur bei Auswahl.
- Kein unnötiger Text (keine Erklärsätze, keine „Demo“-Hinweise, keine doppelte Projektübersicht).
- HimmelCAD-Builder-Library (`packages/ui-bergwork/schliff/library`, unverändert) mit ihren Radien/Greyscale-Tokens. Farben nur als Daten
  (Fortschritt, Aufgabenfarben) und mit Library-Bedeutung (Blau = laufende Arbeit, Gelb = in Arbeit, Rot = Fehler).
- Jedes Modul muss sein Gegenstück wirklich ersetzen können (Dateien ↔ Explorer, Mail ↔ Outlook, Aufgaben ↔ Planner,
  Chat ↔ Teams, Kalender ↔ Outlook-Kalender, Notes ↔ OneNote).
- Mobil bedienbar.

## Notion-Anmutung

Ruhige Seiten mit großem Titel und Eigenschaften (Variablen/Rollen) im Seitenkopf, Reiter wie Notion-Ansichten,
Datenbank-Toolbar je Ansicht (`.app-toolbar`: links Ansicht/Filter, rechts Suche + Neu), Hover-Aktionen in Zeilen,
Inline-Bearbeitung statt Pflicht-Dialogen, Side-Peek rechts für Details (`.app-peek`), Befehlspalette Strg K,
Rückgängig/Wiederholen global (Strg Z / Strg Y), Notion-Farbpalette für Aufgaben.

## Code

```
src/
  domain/       types.ts (Datenmodell V2), seed.ts (Beispieldaten), selectors.ts, time.ts, mail.ts, templates.ts, dates.ts, id.ts
  store/        store.ts (Zustand, mutate, undo/redo, localStorage), patches.ts (Undo-Patches), nav.ts (Hash-Routing), ui.ts
  ui/           primitives.tsx, menu.tsx (Kontextmenüs über vendor Menu), panes.tsx (ziehbare Spalten), ui.css
  shell/        TitleBar, Sidebar, PageHeader (Titel, Eigenschaften, Reiter), TimeBar, CommandPalette, Overlays
  features/     registry.tsx + je Reiter ein Ordner (files, mail, tasks, chat, calendar, contacts, notes, projects, company)
  (UI-Library: packages/ui-bergwork/schliff/library, unverändert, Hashprüfung: npm run test:ui-sources)
```

- Zustand ändern nur über `mutate(label, draft => …)` (Immer-Entwurf: nur geänderte Pfade werden kopiert).
  Rückgängig speichert je Schritt nur die Gegenänderung als Patches (`src/store/patches.ts`, Listeneinträge per ID)
  und wendet sie auf den aktuellen Zustand an; Änderungen von außen (`applyExternal`: Microsoft 365, Platte) kommen nie
  in den Verlauf und werden nie zurückgenommen. Domänenlogik als reine Funktionen `(draft: State, …) => void`
  in `src/domain/*.ts`, damit später Rust/Electron/Microsoft-Graph-Adapter dieselben Befehle ausführen.
- Ansichten bekommen `{ scope, projectId, item }`. Auswahl mit `selectItem(id)` in der URL merken.
- Microsoft-Anbindung ist in dieser Ausbaustufe simuliert (Outlook-Ordner, Teams-Kanal, OneDrive, OneNote im
  lokalen Datenmodell, Protokoll in `state.sync`). Kein Backend.
- **Grundidee statt Einzelfall:** Jedes neue Feature geht durch die Overfitting-Prüfliste
  (VERALLGEMEINERUNG.md §4):
  Werte sind Daten (Seed, Vorlage, Einrichtung), Code kennt nur Bedeutungen; kein Verhalten am Anzeigenamen; die
  Bedeutung liegt in Microsoft 365, damit alle Geräte dasselbe sehen.
- **Projektmails im Team, Eingang, Zuständigkeit** (Kern-Paket A, `docs/PROJEKTMAILS.md`): zugeordnete Mails als
  Kopie im Projektordner für das Projektteam (`domain/mail-share.ts`, Erledigt pro Projekt), Zahl am eigenen Namen =
  Unsortiertes (`domain/intake.ts`), nicht zugewiesene Aufgaben optional für eine Rolle (`domain/responsibility.ts`,
  `countsFor` statt `assigneeIds.includes(me)`), Projekt aus Mail, Sichtbarkeit der Firmenpostfächer.
- **Module und Benennung** (Verallgemeinerung Paket 7): welche Programme ein Unternehmen nutzt (Aufgaben, Chat,
  Notes, Stempeluhr, Auswertung) steht in `domain/modules.ts` – ein nicht genutztes Modul hat keinen Reiter
  (`store/nav.ts` `tabsFor` filtert über `setTabFilter`), keine Verknüpfung, keine Suche, keine API-Werkzeuge; eine
  Person blendet Reiter für sich aus. Projekttitel, Ordner, Outlook-Ordner, Kanal und OneNote heißen wie die
  Bezeichnung des Projekts (= Ordnername, beide Richtungen, `domain/naming.ts`, seit 20.11.2026; keine Muster mehr).

- **Onboarding** (Phase F, `docs/onboarding/ONBOARDING.md`): Willkommen/Anmeldung (`shell/SignIn.tsx`), erster Start
  mit Chef-/Mitarbeiter-Pfad, Rundgang mit Clips, Kontext-Tipps und „Vollen Umfang freischalten“ (Admin-Zustimmung
  optional, Anleitung für die IT als PDF/Mail) in `features/onboarding/firstrun/`, Logik in `domain/firstrun.ts`,
  `domain/access.ts`, `domain/it-guide.ts`; nur geladen, wenn `personalSetup[me].firstRun` existiert.

## Große Datenmengen (Performance-Regeln)

Maßstab ist ein Büro nach drei Jahren (`?seed=gross`: 300 Projekte, 30 000 Mails, 47 000 Zeitsegmente …), Messung und
Zahlen in `docs/PERFORMANCE.md`. Regeln für neuen Code:

- **Nie „über alle Daten je Zeile/Projekt“.** Nachschlagen über die Indexe in `domain/indexes.ts` (Aufgaben/Mails/
  Tätigkeiten je Projekt, Mails je Konversation/Ordner, Chat je Kanal, Termine/Tätigkeiten per ID …). Sie gelten je
  Version einer Liste (der Store meldet übernommene Zustände, `markStateCommitted`); in Entwürfen und Tests liefern sie
  `null`, die Selektoren rechnen dann direkt. Kennzahlen der Projektleiste merken sich `selectors.ts` je Version von
  Aufgaben/Status/Mails/Einstellungen (`memoOn`).
- **In `mutate` nicht über große Entwurfslisten laufen.** `d.mails.filter/find` legt für jeden Eintrag einen
  Immer-Proxy an; stattdessen `where`/`findIn`/`rawItems` aus `domain/draft.ts` (prüft an Rohwerten, holt nur die
  Treffer als Entwurf). Entfernen: `d.x = rawItems(d.x).filter(…)`.
- **Indexe teilen Struktur:** Gruppen (Aufgaben/Mails je Projekt, Mails je Konversation …) bleiben dieselbe Liste,
  solange sich ihr Inhalt nicht ändert; der Mail-Index wird nach einer Änderung fortgeschrieben statt neu gebaut
  (`indexes.ts`, `alignedChanges`). Abgeleitetes je Gruppe deshalb an der Gruppe merken (Kennzahlen der Projektleiste
  je Projekt), nicht am ganzen `s.mails`. Zeiträume (Arbeitszeit, Tätigkeiten) über `intervalsBetween` (nach Beginn
  sortiert), nicht über alle Segmente.
- **Feine Store-Abos:** `useAppState()` zeichnet bei jeder Änderung – nur für Ansichten, die fast alles lesen. Hülle und
  Teile, die wenige Bereiche brauchen: `useSelect(s => …)` (flach verglichen) bzw. `useStateOf(s => [s.x, …])`; UI und
  Navigation ebenso (`useUIValue("propsPeek")`, `useNavPlace()` ohne Auswahl). Die Hülle ist in `App.tsx` `memo`
  (mit der Sprache als Prop, damit ein Sprachwechsel ohne Neuladen sie neu zeichnet). Wer im Zeichnen `getState()`
  liest (z. B. `tabsFor` über die Module), braucht ein eigenes Abo (`useSelect(() => tabsFor(nav))`).
- **Lange Listen fenstern:** `ui/windowed.tsx` (`Windowed`, ab 120 Zeilen nur der sichtbare Ausschnitt, auch Tabellen,
  Board-Spalten, Projektleiste und Notizbaum – Bäume als flache Zeilenliste). Sortieren mit einem `Intl.Collator`,
  nicht `localeCompare(…, "de")` je Vergleich.
- **Suchfelder:** Eingabe sofort zeichnen, Filtern über `useDeferredValue`.
- **Speichern** ist inkrementell (`platform/persist.ts`): Schnappschuss in Scheiben + Journal mit den Patches seit dem
  letzten Speichern (Desktop `state.json` + `state.journal`, Web großer Stand in IndexedDB). Änderungen von außen
  (`applyExternal`) zeichnen die Oberfläche höchstens einmal je Bild neu.
- **Große Bereiche bei Bedarf:** Der gespeicherte große Stand liegt im Zeilenformat (`platform/sections.ts`): Mails,
  Zeitsegmente, Termine, Chat, Notizseiten, Dateien, Arbeitszeit und Kontakte sind nach dem Start noch Text und werden
  beim ersten Zugriff (synchron, Verhalten gleich) bzw. im Leerlauf nach der ersten Ansicht geparst. Was die erste
  Ansicht nur als Zahl daraus braucht (Gruppen und offene Zahl der Projektleiste, Eingang, Zahl am Reiter Mail,
  laufende Tätigkeit, Zeit je Aufgabe), kommt bis dahin aus dem gespeicherten Auszug (`domain/digest.ts`, Werte in
  `digestSteps`); Abos hängen solche Bereiche über `peekSection(s, "mails")` an. Prüfen, welcher Zugriff sofort
  parst: `globalThis.__bwTraceLazy = true` (Konsole). Leerlaufarbeit nach dem Start (Dateiabgleich, Vorrechnen) wartet
  auf `whenHydrated()` bzw. läuft über `warmWhenIdle`.
- **Startpfad schlank:** Ansichten, Microsoft-Abgleich (`graph/sync`), Tauri-Bibliotheken und Prüfmandanten werden
  nachgeladen; `npm run build` prüft das Bundle-Budget (`scripts/bundle-budget.mjs`), `npm test` das
  Performance-Budget der Kernoperationen (`domain/perf-budget.test.ts`).

## Status (Grundart + Eigenschaften)

Status einer Aufgabe = ihr Bucket. Jeder Status hat Name, Symbol, Farbe, Reihenfolge (frei), eine feste **Grundart**
(`open | active | waiting | done | canceled`, wie Jira-Statuskategorien/Linear-Workflow-Typen) und einzeln
überschreibbare **Eigenschaften** (Zählt als erledigt, Zählt im Fortschritt, Steht in „Meine Aufgaben“, Projekt
wartet, Erinnerungen, Beendet Zeit, Prüfung, Startstatus). „Prüfung“ ist bei keiner Grundart Standard; das Recht
„Prüfung abschließen“ (Unternehmenseinstellungen › Rechte, `domain/approval.ts`) greift nur an solchen Status. Fehlt eine Eigenschaft, gilt der Standard der Grundart (`domain/status.ts`,
`KIND_INFO`). Alle Ansichten rechnen nur darüber (`selectors.ts`: `isCompleted`, `isOpenTask`, `isActionable`,
`progressOf`, `openCountOf`, `personalGroup`, `companyGroup`) – nie über den Namen.

- Ebenen: Unternehmen (`setup.workflow`, Namen der Grundarten `setup.kindLabels`) → Vorlage (`template.buckets`) →
  Projekt (Buckets, beim Anlegen kopiert). Invarianten: ≥ 1 erledigter und ≥ 1 offener Status, genau ein Startstatus,
  nie erledigt/verworfen (`checkWorkflow`, `normalizeDefault`).
- Projektübergreifende Boards: Spalten nach Grundart (Statusmarke auf der Karte) oder gleichnamige Status
  zusammen; Ablegen in eine Grundart → aktueller Status, sonst Startstatus bzw. erster dieser Art.
- Microsoft 365: Bedeutung je Planner-Bucket in `projekt.json` (`statuses`), Planner 0/50/100 % und To-Do-Status aus
  Grundart/Eigenschaften; fremde Buckets ohne Eintrag sind ein unbestätigter Vorschlag (Board: „Grundart bestätigen“).
- Oberfläche: Status-Editor (`features/tasks/StatusEditor.tsx`) in Projekteinstellungen › Status, Vorlagen und
  Unternehmenseinstellungen › Neue Projekte; im Board Rechtsklick auf den Spaltenkopf → „Status bearbeiten“.
- Datenstand 3: ältere Stände (feste Bucketklasse `cls`) werden beim Laden verlustfrei migriert (`migrateState`,
  gleiche Darstellung und Rechnung, Test `status.test.ts`).

## Ordner, Nummer, Dokumentvorlagen, Unternehmensvorlagen (Kern-Paket B, 12.11.2026)

- **Ordner → Projekte** (`domain/folder-projects.ts`): mehrere „Ordner ohne Projekt“ auf einmal anlegen
  (`importFolders`), beliebigen Ordner der Unternehmens-/eigenen Ablage zum Projektordner machen (Dateien-Rechtsklick
  „Als Projekt …“, `instantiate({ fromNodeId })` → `adoptFolder`: Inhalt wird umgehängt, die Wurzel übernimmt die
  Graph-ID des Ordners, damit der Abgleich nichts löscht), weitere Ordner eines Projekts (NAS, CAD …) als
  zusätzliche Wurzeln (`FileRoot.linked`, `rootsFor` des Projekts; am Desktop Ordnerwahl, Index und Überwachung
  wie bei „Meine Dateien“).
- **Nummer vergeben** (`numbering.ts` `assignNumber`): nächste freie Nummer nach Schema; Outlook-Ordner, Kanal,
  OneNote und Projektordner werden nur auf Wunsch angeglichen (Umbenennen-Dialog; den Projektordner benennt man
  in SharePoint/Explorer um, weil alle Geräte ihn synchronisieren).
- **Neu aus Vorlage …** (`domain/doc-templates.ts`, `domain/docx-fill.ts`, `features/files/fromTemplate.ts`):
  DOCX/DOTX aus dem Vorlagenordner des Unternehmens (`setup.docTemplatesFolder`, Pfad in der Unternehmensablage)
  bzw. der Projektvorlage (`template.docFolder`), f{}-Platzhalter wie in Mail-Vorlagen, über Läufe und Absätze
  hinweg ersetzt; optional PDF über die OneDrive-Dateikonvertierung (`graph/convert-pdf.ts`). Derselbe Dienst als
  Schnittstelle (`document_templates_list`, `document_from_template`) für Apps.
- **Unternehmensvorlagen** (`domain/company-presets.ts`, Pakete `domain/presets/*.json`, Format
  `bergwork.company-preset` v1): Status-Ablauf, Projektvorlagen (Ordner, Aufgaben mit Unterpunkten, Eigenschaften,
  Rollen), Nummernschema, Benennung, Module, Mail-Kategorien (Vorschlag, angelegt wird in Outlook), Landesprofil,
  Anhangsregel, Termin-Eigenschaft, Vorlagenordner. Anwenden immer mit Vorschau und nur ergänzend
  (`planPreset`/`applyPreset`; Standardwerte gelten als „nicht eingestellt“). ÖbVI und Agentur sind aus den
  Beispielmandanten abgeleitet (`company-presets.test.ts`, `UPDATE_PRESETS=1` erzeugt neu), „Allgemein“ entsteht in
  Nutzersprache. Auswahl vorerst in Unternehmenseinstellungen › Neue Projekte; das Onboarding nutzt dieselbe Funktion.
- **Termin der Projekttabelle** (`domain/deadline.ts`): Datums-Eigenschaft aus `setup.deadlineVariable`, sonst die
  erste Datums-Eigenschaft des Projekts (Rechtsklick auf den Spaltenkopf oder Unternehmenseinstellungen).

## Projekt bzw. Bereich in eigenem Fenster (Punkt 53, 21.11.2026; „Ich“ und Unternehmen 0.1.20)

Rückmeldung 20.11.: Projekte als eigenes Fenster öffnen – nur dieses Projekt mit seinen Reitern, ohne Unternehmen und
andere Projekte, um zwei Projekte nebeneinander zu vergleichen. Üblicher Weg wie Outlook (Mail im eigenen Fenster)
und Explorer: ein Programm, mehrere Fenster, ein Datenstand. Desktop-App; die Web-Vorschau zeigt mit `?fenster=<id>`
nur die Ansicht (Playwright `tests/projektfenster.spec.ts`), ohne Knopf und ohne Abgleich.

- **Fenster** (`src-tauri/src/fenster.rs`): je Ort höchstens eines – Ort ist ein Projekt oder ein Bereich („Ich“ =
  `personal`, Unternehmen = `company`; Rückmeldung 23.11.: auch den eigenen Bereich und das Unternehmen so
  öffnen). Kennung `fenster-<Hash des Orts>`, erneutes Öffnen holt es nach vorn. Seite
  `index.html?fenster=<id>#/project/<id>/<reiter>` bzw. `index.html?bereich=personal#/personal/<reiter>`. Lage je Ort
  im `localStorage` (`platform/fenster.ts`, Schlüssel Projekt-ID bzw. `bereich:<…>`), beim Öffnen auf vorhandene
  Bildschirme geprüft; aus der Seitenleiste gezogen beginnt es am Zeiger. Dialoge (Ordnerwahl, „Öffnen mit“,
  Eigenschaften) sind modal zum aufrufenden Fenster. Ein Bereichsfenster zeigt nur seinen Bereich: Projekte (auch
  aus dem Reiter Projekte des Unternehmens) öffnet das Hauptfenster.
- **Ein Store** (üblicher Weg bei Web-Technik mit mehreren Fenstern, z. B. Slack/Electron + Redux): Das Hauptfenster
  führt – Abgleich mit Microsoft 365, Dateiwächter, Index, Speichern, Automationen, Erinnerungen und Rückgängig laufen
  nur dort. Projektfenster sind Abbilder (`store/fenster-*.ts`):
  - Start: `fenster-start.ts` meldet sich an (`hallo`); das Hauptfenster speichert, hält weiteres Schreiben an
    (`persist.ts` `holdWrites`) und nennt die Nummer des Stands; das Projektfenster liest den gespeicherten Stand wie
    die App beim Start (große Bereiche erst bei Bedarf) und meldet `geladen`.
  - Eigene Änderungen (`mutate`, `applyExternal`) sind sofort sichtbar und gehen als Patches ans Hauptfenster
    (`applyFromWindow`: wie `mutate` mit Rückgängig-Eintrag bzw. wie `applyExternal`). Das Hauptfenster schickt
    höchstens einmal je Bild einen Schub (`diff` seit dem letzten, Bestätigungen je Fenster, Verlauf). Noch nicht
    bestätigte eigene Änderungen werden über jeden Schub neu angewendet (`fenster-abbild.ts`); ohne sie ist das
    Abbild genau der Stand des Hauptfensters. Fehlt ein Schub, lädt das Projektfenster neu.
  - Ohne offene Projektfenster rechnet das Hauptfenster nichts (kein `diff`, kein Ereignis).
  - Microsoft 365 im Projektfenster nur lesend mit derselben Anmeldung (`graph/follower.ts`); „Jetzt abgleichen“ und
    „Senden rückgängig“ laufen über `callLeader` im Hauptfenster.
  - Ereignisse immer mit Ziel hören (`{ target: label }`): Tauri liefert gezielte Ereignisse sonst auch an Hörer
    anderer Fenster.
- **Bedienung (seit 0.1.22):** Ein eigenes Fenster entsteht aus einem Tab (herausziehen bzw. Rechtsklick „In eigenem
  Fenster öffnen“, Abschnitt „Tabs“) oder wie bisher, indem man eine Projekt- bzw. Bereichszeile aus dem App-Fenster
  zieht. Strg W schließt das eigene Fenster. Titelleiste: Projektname bzw. eigener Name/Firmenname, Suche,
  Rückgängig, Übertragungen, „Zurück ins Hauptfenster“ (dort wieder als Tab, Ereignis `hauptfenster` mit `tab`).
  Orte außerhalb (Suche, Links) öffnet das Hauptfenster.
- **Ziehen zwischen Fenstern** (`features/dnd/fenster-ziehen.ts`), abgelegt wird mit denselben Aktionen wie im
  Fenster; Dateien werden zwischen Fenstern immer kopiert (Umschalt verschiebt), im selben Fenster wie im Explorer
  (`domain/drop-mode.ts`,
  INTERAKTION.md Abschnitt 5):
  - Mail- und Dateizeilen ziehen nativ; das Quellfenster meldet den Inhalt per Ereignis an die anderen (`ziehen`),
    das Ziel erkennt das fremde Ziehen am Kennzeichen `application/x-bergwork-drag`.
  - Zeiger-Ziehen (Anhänge, Aufgaben, Kontakte, Notizen, Termine) bleibt beim Quellfenster, auch außerhalb: es fragt
    Rust nach dem Fenster unter dem Zeiger (`fenster_unter`) und schickt ihm Position und Inhalt (`zeiger`,
    `ablegen`); dort wird das Ziel hervorgehoben und abgelegt.
  - Kopieren/Verschieben auf der Platte führt der Dateiabgleich im Hauptfenster aus (`platform/filesync.ts`, einzeln
    je Element mit Fortschritt); die Übertragungsliste des Hauptfensters geht an die eigenen Fenster
    (`uebertragungen`, `setMirrored` in `platform/transfers.ts`).
- **Schließen:** Hauptfenster zu, solange Projektfenster offen sind → versteckt sich und schließt mit dem letzten
  Projektfenster (bzw. bleibt im Infobereich, wenn Automationen im Hintergrund laufen). „Beenden“ im Infobereich
  schließt zuerst die Projektfenster. Design und Sprache folgen in allen Fenstern (`storage`-Ereignis).
- **Startpfad:** Rolle in `platform/index.ts`, alles andere nachgeladen; dynamische Importe nur aus Chunks, die
  Store/Oberfläche schon enthalten (sonst zerlegt Rollup den Startpfad in mehr Dateien).

## Tabs rechts neben der Hauptansicht (0.1.22)

Rückmeldung 23.11.: neue Tabs statt neuer Fenster; ab mehreren Tabs eine Leiste am rechten Rand, die
nur Symbole zeigt und beim Überfahren aufklappt; 24.11.: so freigegeben, Tabs nicht in der Mitte. Konzept: `interne Notiz fenster-tabs-konzept`
(Variante A; offene Fragen vom Leitstand entschieden: Leiste ab dem ersten Tab, Projektzeile aus dem Fenster ziehen
bleibt ein Fenster, als Tab nur Orte und Ordner).

- **Ein Tab ist kein zweites Fenster:** zweite Ansicht im selben WebView auf demselben Store, kein Abbild, kein
  Abgleich. Gezeichnet wird nur der aktive Tab (`features/registry.tsx`, dieselben Ansichten wie links).
- **Zwei Seiten, eine Navigation je Seite** (`store/nav.ts`): Die Hauptansicht hält die Adresse (Hash). Ein Tab hält
  seinen Ort selbst (`Pane`, `store/tabs.ts` `paneOf`). Ansichten bekommen Ort und Auswahl als Props; `navigate`,
  `selectItem`, `openItem` gehen an die Seite mit Fokus (zuletzt angeklickt, F6; `setActivePane`), in den Ansichten
  über `usePaneNav` an die eigene Seite (auch aus Effekten und beim Ablegen). Tastenkürzel der Ansichten und Kopieren/
  Einfügen (`ui/clipboard.ts`) wirken nur in der Seite mit Fokus (`usePaneGate`). Ein Tab bleibt bei seinem Ort:
  andere Orte öffnet die Hauptansicht.
- **Zustand** je Gerät im `localStorage` (`bergwork-projects:fenster-tabs`: Tabs mit Ort, Reiter, Auswahl, Reihenfolge,
  aktiver Tab, Anteil der Breite), nicht im Konto-Abgleich und nicht in `.bergwork/*.json`. Ordner-Tabs
  (`kind: folder`) zeigen den Reiter Dateien in einem Ordner, Laufwerk (Wurzel-ID) bzw. „Dieser PC“ (`dieser-pc`).
- **Startpfad:** nur der Merker, ob es Tabs gibt (`TABS_KEY`, `useTabsWanted`) und `openInTab`/`canOpenTabs` in `store/nav.ts`; Leiste,
  Tab-Fläche und Zustand (`shell/tabs/TabArea.tsx`, `store/tabs.ts`) laden nach, sobald es Tabs gibt oder ein Projekt
  gezogen wird.
- **Leiste** (`shell/tabs`): ganz rechts, Rahmenfläche ohne Schatten, 48 px; nach 400 ms ruhigem Verweilen
  aufgeklappt 232 px, die Hauptansicht behält ihre Breite (sie rechnet mit der zugeklappten Leiste). Teiler mit Anteil
  je Gerät; unter 2 × 420 px eine Seite zur Zeit. Tab herausziehen (32 px links neben der Leiste bzw. aus dem Fenster)
  → `detachTab` öffnet das eigene Fenster von heute (`platform/fenster.ts`).
- **Ziehen:** Projekte (auch „Ich“/Unternehmen) auf die Leiste = Tab an der Stelle; andere Zugarten federn über einem
  Tab. Dateien zwischen den Seiten: kopieren, Umschalt verschiebt (`domain/drop-mode.ts`, INTERAKTION.md).
- **Kürzel:** Strg T (gezeigter Ort in neuem Tab; ersetzt Strg Umschalt N), Strg W, Strg Umschalt T, Strg Tab,
  Strg 1 … 9, F6, Strg Alt B (Tab-Seite ein-/aufklappen), in der Befehlssuche Strg Enter (Treffer als Tab).
  Maustasten Zurück/Vor in einem Tab: dessen Verlauf.
- **Einklappen** (Rückmeldung 24.11.: zugeklappt, der Tab bleibt aber bestehen): Klick auf den aktiven Tab klappt die
  Tab-Seite ein (links volle Breite, Tabs bleiben), Klick auf einen Tab klappt mit ihm auf. Derselbe gemerkte Zustand
  wie „Hauptansicht gezeigt“ im schmalen Fenster (`shown`).
- **Bezugsbreite** (Konzept 2.7c): Die aufgeklappte Leiste macht die gezeigte Seite nur enger. Breiten-Hooks der
  Ansichten zählen den Zuschlag `usePaneSlack()` (store/nav.ts) dazu, der Container `main` der Tab-Fläche
  (`.tabs-pane-ref`) ist so breit wie bei zugeklappter Leiste. Was nicht mehr passt, läuft rechts unter den Rand.
- **Wieder hineinziehen** (Rückmeldung 24.11.: auch wieder hineinziehen können): Ein eigenes Fenster an
  der Titelleiste über die Tab-Leiste des Hauptfensters ziehen und loslassen = Tab an dieser Stelle, mit Reiter und
  Auswahl; das Fenster schließt. `store/fenster-andocken.ts` fragt Rust (`fenster_andock_lage`: Zeiger, linke Taste,
  App-Fenster darunter außer dem gezogenen) und nutzt das Zeiger-Ziehen zwischen Fenstern (`zeiger`/`ablegen`, Antwort
  `abgelegt`); ohne Tastenzustand (Linux/macOS) gilt 600 ms Stillstand als Loslassen.

## Sprachen (Deutsch/Englisch)

- `src/i18n/`: eigene kleine Lösung ohne Laufzeit-Paket. `de.ts` ist die Quelle aller Schlüssel (immer im Bundle,
  Rückfall), `en.ts` hat denselben Typ und wird als eigener Chunk erst geladen, wenn Englisch gebraucht wird.
- Texte nur über `t("bereich.schluessel", { platzhalter })` – Schlüssel und Platzhalter sind typisiert (Tippfehler =
  TS-Fehler). Plural als `{ one, other }` mit Parameter `count` (Intl.PluralRules). Wo eine Datei `t` schon als Variable
  nutzt (Aufgabe, Vorlage …), heißt der Import `t as tr`. React-Elemente im Satz: `tn()`.
- Formatierung immer über Intl in der aktuellen Sprache: `domain/dates.ts` (`fmtDate`, `fmtTime`, `fmtDateRange`,
  `weekdayLabels` …, `hhmm` für Eingabefelder), `i18n/format.ts` (`fmtNumber`, `fmtCurrency`, `fmtPercent`, `fmtList`),
  Tastenkürzel `kbd("Mod Shift N")` (Strg/Ctrl/⌘). Nie feste `"de-DE"` oder Monatsnamen.
- Sprache: Standard = Systemsprache (Desktop: Betriebssystem über `app_info.locales`, Web: `navigator.languages`),
  umschaltbar in „Meine Einstellungen“ (Systemsprache/Deutsch/English), folgt dem Microsoft-Konto (Rückmeldung 21.11.2026,
  ersetzt „pro Gerät“; Ausnahme „Nur auf diesem Gerät“, siehe „Einstellungen, die dem Konto folgen“), sofort wirksam: der
  Arbeitsbereich wird mit `key={lang}` neu aufgebaut, Modul-Konstanten mit Texten sind Funktionen oder Getter.
- Nicht übersetzt: Nutzerdaten, Namen aus Microsoft 365, Mail-Inhalte, Beispieldaten (`seed()` läuft immer deutsch,
  `inLang("de", …)`). Neue Daten (Standardordner, Buckets, Outlook-Zeitkalender) entstehen in Nutzersprache; erkannt
  wird über IDs/Eigenschaften, nie über Namen (Zeitkalender: Extended Property `BergworkKind = time-calendar`;
  Platzhalter der Anhangsregel `{Datum}`/`{Date}` und Ordnerrolle `{Eingang}`/`{Incoming}` in beiden Sprachen;
  f{}-Platzhalter der Vorlagen werden sprachneutral gespeichert – `f{project.name}` –, deutsch angezeigt und eingegeben
  als `f{projekt.name}`, beide Schreibweisen gelten immer; Nummernschema `{JJ}`/`{YY}` ebenso).
- Export: CSV/XLSX mit Spaltenköpfen und Werten in Nutzersprache (CSV deutsch mit `;` und Dezimalkomma, englisch mit
  `,`), JSON (`bergwork.time`, Version 2) mit stabilen englischen Schlüsseln und Werten.
- Desktop (Rust): `src-tauri/src/i18n.rs` mit `tr(de, en)` / `trf!(de, en, …)`; die Sprache meldet das Frontend
  (`set_locale`), vorher gilt die Systemsprache.
- Prüfung: `scripts/i18n.test.mjs` (Teil von `npm test`) schlägt fehl bei hart kodiertem deutschem UI-Text in
  `src/` (Scanner `scripts/i18n-scan.mjs`; Ausnahmen nur für Daten mit Kommentar `i18n-ignore`) und wenn Deutsch und
  Englisch nicht dieselben Schlüssel, Platzhalter und Pluralformen haben. Playwright läuft auf Deutsch
  (`locale: "de-DE"`), `tests/i18n.spec.ts` prüft die Kernpfade auf Englisch.

## Einstellungen, die dem Konto folgen (Etappe Synchron, 21.11.2026)

Rückmeldung 21.11.2026: alles über das Microsoft-Konto synchronisieren, auch Sprache, Design und Ansichten; Ansichten
getrennt nach PC und Handy; je Einstellung ein Schalter „Nur auf diesem Gerät“.

- **Ein Baustein** `domain/account-prefs.ts` (Speicher) und `ui/useAccountPref.ts` (`useAccountPref(key, vorgabe)`,
  `prefMap(prefix)`) statt der früher kopierten localStorage-Helfer in Aufgaben, Kalender, Dateien, Projekte,
  Auswertung, Chat, Mobil-Reitern, Bild-Freigaben, Sprache und Design. Sofort lokal wirksam (auch ohne Anmeldung, in
  der Demo), der Abgleich schreibt ihn nachgeladen (`graph/prefs-sync.ts`).
- **Dateien im OneDrive-App-Ordner** (Recht `Files.ReadWrite.All` ist schon erteilt, keine neuen Rechte):
  `ansichten.json` mit den Abschnitten `all` (Sprache, Design, Bild-Freigaben), `desktop` und `phone` (Ansichten,
  Mobil-Reiter); `chat.json` (Gelesen-Stand, stumm, zugeklappte Abschnitte, Entwürfe ohne Anhänge). Jedes Feld trägt
  seinen Änderungszeitpunkt (`{ v, at }`, gelöscht `{ at, del }`, Grabsteine 60 Tage): zusammengeführt wird je Feld,
  die neueste Änderung gewinnt.
- **Schreiben** = lesen (ETag zuerst), zusammenführen, bedingt schreiben (`If-Match`); 412 → von vorn (bis vier
  Versuche, sonst später erneut). Gebündelt ~3 s nach der letzten Änderung, beim Verlassen der App sofort.
- **`einstellungen.json` Format 2**: jedes Feld der persönlichen Einrichtung (`setup.<feld>`) und jedes Gerät
  (`device.<id>`) ist ein eigener Schlüssel; bei 412 gewinnt je Schlüssel die eigene, neuere Änderung, alles andere
  bleibt (vorher war die ganze persönliche Einrichtung ein Schlüssel: Handy und PC kollidierten). `personalSetup` und
  `devices` werden als Spiegel für App-Stände bis 0.1.16 mitgeschrieben. Wer die Datei noch nie gelesen hat, schreibt
  nicht blind, sondern führt zusammen.
- **Chats**: Gelesen-Stand zusätzlich in Teams (`viewpoint` lesen, `markChatReadForUser`/`markChatUnreadForUser`,
  Recht `Chat.ReadWrite`), stimmt also auch in der Teams-App.
- **Angeheftetes im Projektkanal** (Graph kennt Anheften nur in Chats): `projekt.json` › `channelPins` (Graph-ID der
  Nachricht → wer, wann), fürs ganze Projektteam wie in Teams; Dateien ohne den Schlüssel lassen den lokalen Stand.
- **Abgleich beim Zurückkehren** (Fenster wieder sichtbar bzw. im Vordergrund, höchstens alle 30 s); am Handy kein
  Takt im Hintergrund.
- **Am Gerät bleiben** Maße, Scrollstand, aufgeklappte Bäume, zuletzt offener Ort, Anhänge von Chat-Entwürfen.
- **Übernahme**: Beim ersten Start übernimmt der Speicher die alten lokalen Werte einmal, mit einem Zeitpunkt älter
  als jede echte Änderung (gewinnen nur, wo das Konto noch nichts hat); die alten Schlüssel bleiben unangetastet.
- **Handy/Web liest die Ablage je Ort einmal** (`pull.ts` `pullOnlineRoots`, gleiches Modell wie
  `src-tauri/src/places.rs`, Identität `driveId/itemId`): Projektordner in der Unternehmensablage werden aus deren
  Lesen herausgeschnitten statt doppelt gelesen (Mock: 536 → 271 Ordner-Auflistungen, 832 → 540 Anfragen je Abgleich).
