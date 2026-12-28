# Office-Funktionsinventar (Ist-Stand vor der Ablösung)

> **Verworfen am 2026-11-13** (STATUS.md): die Inventar-Specs (`office-inventory-*.spec.ts`) sind gelöscht;
> Documents und PowerPoint gibt es in Fernwork nicht mehr, die Table-Zeilen (INV-T, INV-S) gelten für den Table-Viewer
> nur noch als Geschichte.

Stand: 2026-11-06, Basis `origin/main` (c68c69f7). Regel des Projekts: **Keine heutige Funktion darf verloren gehen.**
Dieses Dokument listet jede nutzer-sichtbare Funktion der heutigen Office-Werkzeuge von fernwork.net, wo sie im Code
liegt, was sie testet und wie man im neuen Editor prüft, dass sie erhalten blieb. Reine Bestandsaufnahme, keine Bewertung
des Zielbilds. Alles unten wurde aus dem Code gelesen; "nicht ausprobiert" heißt, dass keine App gestartet wurde.

## 0. Wie die heutigen Werkzeuge zusammenhängen (wichtig fürs Verständnis)

- `tools/office.html` ist **nur noch eine Weiterleitung** (`#sheets` -> `viewers#table`, sonst `viewers#docx`). Es gibt keine
  eigene Office-Seite mehr, keinen "Office"-Eintrag im Menü und keine Route `?doc=`/Query-Parameter. Routen sind reine
  Hash-Tabs auf `tools/viewers.html`: `#docx` (Documents), `#table` (Tables / Sheets), `#pptx` (PowerPoint).
- **Word und Sheets sind `tools/js/office.js`** (4719 Zeilen, `initDocs` Z.137-1420, `initSheets` Z.1426-4347, gemeinsame
  Helfer ab Z.4349). Die Viewer `docx-viewer.js` und `table-viewer.js` sind nur Hüllen: sie mounten `initDocs`/`initSheets`,
  setzen die "Fernwork One"-Rahmenleiste (`office-frame.js`), speichern/stellen die zuletzt geöffnete Datei wieder her und
  routen Dateien herein. Es gibt also **keinen** separaten, schreibgeschützten Tabellen-Viewer: CSV/TSV/ODS/XLSX öffnen
  immer im vollen Sheet-Editor (Abschnitt T verweist deshalb auf die S-Einträge).
- **Slides sind nur ein Viewer** (`pptx-viewer.js`, PPTXjs-Renderer). Es gibt heute keinen PPTX-Editor.
- Die Oberfläche ist durchgehend englisch hart verdrahtet. Es gibt **kein i18n-System** und keine Übersetzungsschlüssel.
- Nichts wird je hochgeladen; alle Bibliotheken liegen lokal unter `tools/vendor/` bzw. `tools/js/converters/vendor/`.

### Kürzel für vorhandene Tests (Spalte "Abdeckung")

Alle Specs unter `sites/fernwork/test/e2e/`, außer wo Pfad steht.

| Kürzel | Datei | Inhalt in einem Satz |
|---|---|---|
| E1 | `office-canvas.spec.ts` | Home verlinkt Viewers/Canvas ohne Office-Karte; Documents tippt/zählt/zoomt; Tables editiert Zellen, Spalte/Zeile+, Zoom, Insert/View-Tab |
| E2 | `office-canvas-layout.spec.ts` | Shells bleiben im Viewport; große Dokumente scrollen im Editor; Handy-Sheet hat lesbare Spalten (>=95 px) und scrollt intern |
| E3 | `office-formula-correctness.spec.ts` | Dezimalkomma/-punkt in Zellen, Summen, Formeln; `^`-Rechtsassoziativität, unäres Minus, `1/0`=`#ERR`; Prozentformat |
| E4 | `office-open-race.spec.ts` | Zuletzt gewählte Datei gewinnt bei spät fertig werdendem Lesen (Dokument und Arbeitsmappe) |
| E5 | `office-state-reset.spec.ts` | Neues Dokument ersetzt Kopf/Fuß; Fehler beim Öffnen behält Name+Inhalt; New Workbook leert Filter und Undo |
| E6 | `viewers-csv.spec.ts` | Windows-1252 + Semikolon + Umlaute; 100k-Zeilen-CSV bleibt virtualisiert |
| E7 | `viewers-docs-find.spec.ts` | Suchleiste: Enter/Shift+Enter, Esc schließt und räumt auf, Export ohne Markierungen |
| E8 | `viewers-docs-owner.spec.ts` | Druck nur aktiver Viewer; "Open with Fernwork" (CSV->Sheets, TXT->Docs); Chart-Export ohne Titel; Export aus DOCX-Vorschau; DOCX-Export mit Bild; Consent-Hinweis nicht im Druck; Kontextmenü-Esc/Fokus; Export-Menü nennt Dateinamen |
| E9 | `viewers-docx-preview.spec.ts` | DOCX öffnet als paginierte lokale Vorschau (2 Seiten, Kopfzeile, Tabelle, Bild), keine Remote-Requests, Wechsel zu "Edit (simplified)" und zurück |
| E10 | `viewers-office-phone.spec.ts` | Handy: Ribbon startet eingeklappt (Sheets und Docs), Tab-Tap klappt auf; DOCX-Vorschau lesbar und pinch-zoombar |
| E11 | `viewers-phone-work-area.spec.ts` | Statusleiste Docs im Rahmen (Handy); PPTX-Standardtext im Dark Mode schwarz; Touch-Zielgrößen; Formularfelder der Editoren 16 px |
| E12 | `viewers-pptx-jszip-isolation.spec.ts` | PPTX- und DOCX-Vorschau funktionieren in beiden Reihenfolgen (JSZip v2/v3 getrennt) |
| E13 | `viewers-sheets-keyboard.spec.ts` | Tippen ersetzt Zelle; Pfeile/F2; Tab/Enter ohne Tippverlust; Esc; Shift+Pfeile, Entf, Ctrl+Z ohne Sprung; Shift+Klick; Fokus nach Ribbon; Formelzelle zeigt Ergebnis, F2 Formel; lange Texte brechen Zeilenhöhe nicht |
| E14 | `viewers-restore-quiet.spec.ts` | Hintergrund-Restore toastet nicht; **navigiert auf `/tools/office`** (Weiterleitung) |
| E15 | `viewers-fresh-file-state.spec.ts` | Neue Mappe leert Filter+Undo; Fehler behält Mappe; Race Mappe/Dokument; Find-Reste weg; Dezimalkomma-Option (merkt sich Wahl, CSV rechnet richtig) |
| E16 | `viewers-empty-states.spec.ts` | Leere Zustände kompakt auf Handy (nur Viewer ohne docx/table; deckt `pptx` ab), Desktop zeigt Drag-Hinweis |
| E17 | `viewers-defects.spec.ts` | Kaputte XLSX wird vor SheetJS abgelehnt; PPTX-Fit passt auf Handy (960-px-Folie) |
| E18 | `user-strings-render-as-text.spec.ts` | PPTX-Druckfenstertitel und Dokument-Inhaltsverzeichnis zeigen Markup als Text |
| E19 | `file-paste.spec.ts` | Eingefügte Datei öffnet über eindeutigen Datei-Input (Test nutzt `viewers#docx`) |
| E20 | `test/smoke/matrix.spec.ts` (Block `viewers`) | Öffnet `table.csv/.xlsx/.ods`, `letter.docx/.odt/.rtf`, `notes.txt`, `deck.pptx` und prüft sichtbaren Inhalt "Fernwork" |
| U1 | `test/unit/viewers-delimited-data.test.mjs` | Trennzeichen-Erkennung, Windows-1252, BOMs, Anführungszeichen, breite Zeilen |
| U2 | `test/unit/viewers-defects.test.mjs` | Office-Signaturprüfung (Teil), PPTX-Fit-Zoom |
| U3 | `test/unit/converters/delimited-data.test.mjs` | Kopie der CSV-Logik der **Konverter** (nicht der Viewer) |

## 1. Word (Documents) - `office.js` `initDocs` + `docx-viewer.js` + `docx-preview-renderer.js`

Editor-Modell: ein `contenteditable`-Artikel (`#doc-editor`) mit Browser-`execCommand`. Undo/Redo ist das native Undo des
Browsers. Es gibt kein eigenes Dokumentmodell, keine echten Seiten (nur Papier-Optik), keine echten Stile.

### 1.1 Dateien: neu, öffnen, Formate

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-001 | Papier-Editor mit Platzhalter "Start typing…", Startinhalt "Untitled document", Rechtschreib-Squiggles des Browsers | office.js:462, 494 | E1 (Tippen, 3 words) | Leeres Dokument öffnen, Text tippen, Wortzähler und Startüberschrift prüfen |
| INV-W-002 | "New" mit Bestätigungsdialog (destruktiv), setzt Name, Kopf/Fuß, Suche zurück, erhöht `openSequence` | office.js:498-515 | E5 (Kopf/Fuß-Reset) | Text tippen, New bestätigen, Dokument ist leer, Name "document" |
| INV-W-003 | "Open"-Dateidialog mit Accept-Liste `.docx .odt .fodt .rtf .epub .html .htm .md .markdown .txt .json` | office.js:184, 516-521 | E20, E8 | Jede der Endungen über den Dateidialog laden, Inhalt erscheint |
| INV-W-004 | Datei-Eingang per Ereignis `oo-open-file-docs` (Drop auf Rahmen, OS-Dateiöffner, Einfügen) | office.js:522, docx-viewer.js:56 | E8 (TXT vom OS), E19 | Datei per Drop und per simuliertem `launchQueue` übergeben, wird geöffnet |
| INV-W-005 | DOCX lesen mit mammoth (Styles Title/Heading 1-4/Quote -> h1-h4/blockquote, b/i -> strong/em), Warnungen werden gezählt ("opened with N notes") | document-engine.js:77-95 | E9, E20 | DOCX mit Überschriften, Liste, Tabelle, Bild öffnen; Struktur bleibt erhalten |
| INV-W-006 | ODT und Flat-ODT (.fodt) lesen, "basic layout support"-Hinweis | document-engine.js:96-103 | E20 (odt) | ODT mit Absätzen/Überschrift/Liste öffnen |
| INV-W-007 | RTF lesen, **nur als Text** (Hinweis "RTF opened as simplified text") | document-engine.js:104-107 | E20 | RTF mit Fett/Kursiv öffnen; mindestens Text bleibt, Formatverlust ist heute akzeptiert |
| INV-W-008 | EPUB lesen (Kapitel zusammengefügt) | document-engine.js:116-119 | keine | EPUB mit 2 Kapiteln öffnen, beide Texte vorhanden |
| INV-W-009 | HTML/HTM lesen (Body wird übernommen) | document-engine.js:108-111 | E8 (picture.html) | HTML mit Bild+Unterstrichen öffnen |
| INV-W-010 | Markdown/.markdown lesen (marked) | document-engine.js:112-115 | keine | MD mit Überschrift, Liste, Tabelle öffnen |
| INV-W-011 | TXT lesen (Absätze an Leerzeilen) | document-engine.js:120-123 | E7, E8, E20 | TXT mit 2 Absätzen öffnen |
| INV-W-012 | Snapshot-JSON (`fernwork-doc`, auch Alt-Typ `onlineoffice-doc`) mit HTML + Kopf + Fuß lesen; falscher Typ -> Fehlermeldung | office.js:38, 1336-1342 | keine | Eigenen Snapshot exportieren und wieder öffnen; Kopf/Fuß erhalten |
| INV-W-013 | DOCX-Signaturprüfung (ZIP-Magic) vor dem Lesen: "not a valid Office package" | file-validation.js, office.js:1319 | U2 (Funktion); E17 nur für XLSX | Textdatei als `.docx` laden, Fehlermeldung, altes Dokument bleibt |
| INV-W-014 | Wettlauf-Schutz: bei mehreren Öffnungen gewinnt die zuletzt gewählte (`openSequence`) | office.js:1313-1314 | E4, E15 | Zwei Dateien schnell hintereinander, die zweite bleibt stehen |
| INV-W-015 | Fehlgeschlagenes Öffnen lässt Name und Inhalt unverändert, Fehler-Toast | office.js:1360-1365 | E5, E15 | Kaputte Datei öffnen, Alt-Dokument unverändert |
| INV-W-016 | Öffnen ersetzt Kopf-/Fußzeile und setzt Suche zurück | office.js:1352-1355 | E5, E15 | Dokument mit Kopfzeile öffnen, dann eines ohne: Kopfzeile leer |
| INV-W-017 | Toast "<EXT> opened" / "opened with N notes" | office.js:1346-1350, 1358 | keine | Öffnen zeigt Erfolgsmeldung; stiller Restore (`silent`) zeigt keine |
| INV-W-018 | Dokumentname = Dateiname ohne Endung, in Statuszeile und Export-Dateinamen | office.js:488, 1315, 1240 | E8 (#6), E11 | "letter.txt" öffnen, Name "letter", Export "letter.docx" |

### 1.2 Format: Start-Register

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-020 | Undo/Redo (Buttons, Strg+Z/Y; nativ) | office.js:166-167, 543 | keine | Tippen, Undo, Redo: Text kommt zurück |
| INV-W-021 | Ausschneiden, Kopieren (Buttons), Einfügen (Button liest nur Text per Clipboard-API, sonst Hinweis "use Ctrl+V") | office.js:530-540 | keine | Text markieren, Cut/Copy/Paste, Inhalt stimmt |
| INV-W-022 | Fett, Kursiv, Unterstrichen, Durchgestrichen | office.js:209-212 | keine | Wort markieren, jede Auszeichnung, Export enthält sie |
| INV-W-023 | Hoch-/Tiefgestellt | office.js:214-215 | keine | `x²`/`x₂` anwenden |
| INV-W-024 | Schriftart (10 Familien: Geist, Inter, System, Arial, Helvetica, Georgia, Times New Roman, Source Serif, Geist Mono, System Mono) | office.js:141-152, 550 | keine | Markierung auf Georgia setzen, `font-family` im Export |
| INV-W-025 | Schriftgröße (10-60 px, 12 Stufen) als Inline-Span | office.js:153, 553-565 | keine | Markierung auf 24 setzen |
| INV-W-026 | Textfarbe und Hervorhebungsfarbe (Farbwähler) | office.js:217-218, 573-578 | keine | Farbe setzen, Export enthält Farbe |
| INV-W-027 | Aufzählung und Nummerierung | office.js:225-226 | keine | Zwei Zeilen als `ul`, dann als `ol` |
| INV-W-028 | Einzug vergrößern/verkleinern | office.js:227-228 | keine | Einrücken, Ausrücken |
| INV-W-029 | Zeilenabstand 1.0/1.15/1.5/2.0/2.5 pro Block | office.js:230-237, 566-572 | keine | Block auf 2.0, `line-height` im Export |
| INV-W-030 | Ausrichtung links/zentriert/rechts/Blocksatz | office.js:240-243 | keine | Absatz zentrieren |
| INV-W-031 | Blockformat: Absatz, Überschrift 1-6, Zitat, Codeblock | office.js:249-259, 547 | keine | Zeile zu Überschrift 2 machen, erscheint in Gliederung |
| INV-W-032 | Stil-Vorlagen: Callout, Note, Warning, Success, Drop cap (CSS-Klassen am Block) | office.js:260-267, 983-993 | keine | Preset anwenden, Klasse sichtbar; Export-Treue ist Entscheidung |
| INV-W-033 | Formatierung entfernen (inkl. Link lösen) | office.js:579-582 | keine | Fetten Link markieren, Clear: weder fett noch Link |
| INV-W-034 | Alles markieren | office.js:1029-1032 | keine | Select all, Auswahl umfasst Dokument |

### 1.3 Einfügen

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-040 | Link einfügen (Dialog, `target=_blank rel=noopener`) | office.js:585-596 | keine | Text markieren, URL, Export enthält `<a href>` |
| INV-W-041 | Bild einfügen aus Datei (als Data-URL) | office.js:597-606 | E8 (#2 über HTML-Datei, nicht über Button) | PNG einfügen, `img` im Dokument und im DOCX-Export |
| INV-W-042 | Tabelle einfügen (zwei Dialoge Zeilen 1-20 / Spalten 1-12, Kopfzeile "Column n") | office.js:607-632 | keine | 2x3 einfügen, Tabelle im DOM |
| INV-W-043 | Tabelle: Zeile über/unter, Spalte links/rechts einfügen, Zeile/Spalte löschen (Hinweis, wenn Cursor nicht in Zelle) | office.js:679-684, 1177-1206 | keine | Je Aktion Zeilen-/Spaltenzahl prüfen |
| INV-W-044 | Aufgabenliste (Checkboxen) und "Toggle done" (alle an/aus) | office.js:633-637, 975-980 | keine | Task einfügen, Toggle setzt alle Haken |
| INV-W-045 | Horizontale Linie | office.js:638 | keine | Einfügen, `hr` vorhanden |
| INV-W-046 | Seitenumbruch (`.oo-doc-pagebreak`, druckt `page-break-after`) | office.js:639-643 | keine | Einfügen, im Druck neue Seite |
| INV-W-047 | Symbol-Dialog (28 Zeichen) und Emoji-Dialog (16) | office.js:644-655, 915-926 | keine | Zeichen einfügen |
| INV-W-048 | Gleichung (Eingabe als Klartext-Span `.oo-doc-equation`, kein Formelsatz) | office.js:902-914 | keine | Einfügen; Anzeigeform ist Entscheidung |
| INV-W-049 | Deckblatt (Titel + Untertitel + Seitenumbruch, wird vorangestellt) | office.js:927-943 | keine | Deckblatt erzeugen, steht vor dem Text |
| INV-W-050 | Lesezeichen (Anker `bm-<name>`) | office.js:944-956 | keine | Lesezeichen setzen, Anker im Dokument |
| INV-W-051 | Querverweis auf Überschrift (Nummernauswahl, Link auf `data-heading-id`) | office.js:957-974 | keine | Verweis einfügen, Klick springt |
| INV-W-052 | Fußnote (Hochzahl + Liste am Dokumentende) und Endnote | office.js:656-676, 835-855 | keine | Fußnote einfügen, Text unten |
| INV-W-053 | Zitat (Autor/Jahr/Titel) und Literaturverzeichnis (dedupliziert) | office.js:856-899 | keine | Zwei Zitate, Verzeichnis zeigt Einträge |

### 1.4 Layout, Kopf-/Fußzeile

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-060 | Seitengröße Auto/Letter/A4/Legal (CSS-Klasse am Papier) | office.js:326-331, 752-757 | keine | A4 wählen, Papierbreite wechselt |
| INV-W-061 | Ausrichtung Hoch/Quer | office.js:334-337, 758-760 | keine | Quer wählen |
| INV-W-062 | Seitenränder (ein Pixelwert für alle Seiten) | office.js:338, 766-776 | keine | Rand setzen, Innenabstand ändert sich |
| INV-W-063 | Spalten 1/2/3 (CSS-Spalten) | office.js:343-347, 761-765 | keine | 2 Spalten, Text fließt |
| INV-W-064 | Kopfzeile und Fußzeile als editierbare Felder über/unter dem Papier; werden mit DOCX/HTML/ODT/RTF/EPUB exportiert und aus Snapshot wiederhergestellt | office.js:461-463, 687-692, 1413-1415 | E5 (Ersetzen beim Öffnen) | Kopfzeile tippen, DOCX-Export enthält sie |
| INV-W-065 | Seitenzahlen ein/aus (Span "Page" mit CSS-Zähler, nur im Druck sichtbar) | office.js:779-787, office-canvas.css:1047 | keine | Aktivieren, im Druck steht eine Zahl; echte Nummer je Seite ist Zielbild |
| INV-W-066 | Wasserzeichen (Text, Standard "DRAFT") setzen/entfernen | office.js:788-809 | keine | Wasserzeichen setzen, DOM-Element vorhanden |

### 1.5 Referenzen, Gliederung

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-070 | Gliederungs-Seitenleiste aus h1-h4, Klick scrollt zur Überschrift, "No headings yet" | office.js:443-459, 1213-1233 | E18 (Markup als Text) | Drei Überschriften, Klick scrollt |
| INV-W-071 | Gliederung ein-/ausblenden (Checkbox, Einklappen-Pfeil, Wiederöffnen-Griff) | office.js:693-705 | keine | Ausblenden, Papier füllt Breite |
| INV-W-072 | Inhaltsverzeichnis einfügen und aktualisieren (Links auf Überschriften h1-h4) | office.js:812-834 | E18 (Texttreue) | TOC einfügen, Überschrift ändern, aktualisieren |

### 1.6 Überprüfen (Review)

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-080 | Rechtschreibprüfung an/aus (Browser-`spellcheck`) | office.js:996 | keine | Schalter setzt Attribut |
| INV-W-081 | Wortzählung im Detail (Wörter, Zeichen, ohne Leerzeichen, Sätze, Absätze, Lesezeit) | office.js:997-1008 | keine | Dialog zeigt erwartete Zahlen |
| INV-W-082 | Kommentar hinzufügen (Auswahl wird zu `<mark class=oo-doc-comment title=Text>`; **Anzeige nur als Tooltip**) | office.js:708-721 | keine | Kommentar anlegen, Marker vorhanden |
| INV-W-083 | Kommentar-Seitenleiste ein/aus (**bleibt leer**: nichts füllt `#doc-comments`) | office.js:465, 1010-1013 | keine | Nur dokumentiert; neuer Editor soll Kommentare auflisten |
| INV-W-084 | Alle Kommentare löschen (Bestätigung, Markierung bleibt als Text) | office.js:1014-1028 | keine | Zwei Kommentare, Clear, keine `mark` mehr, Text da |
| INV-W-085 | Suchen & Ersetzen: Leiste (Suchen, Ersetzen, Groß/Klein), Trefferzahl "n / m" | office.js:425-434, 1243-1291 | E7, E15 | Suchbegriff mit 3 Treffern zeigt "1 / 3" |
| INV-W-086 | Trefferwechsel Enter / Shift+Enter, Esc schließt und gibt Fokus in den Text | office.js:731-743 | E7 | wie E7 |
| INV-W-087 | Ersetzen (aktuell) und Alle ersetzen | office.js:1292-1302 | keine | "apple"->"pear", alle ersetzen |
| INV-W-088 | Such-Markierungen (`.oo-find-hit`) gelangen nie in Dokument oder Export | office.js:4547, 737-743 | E7 | Export bei offener Suche enthält kein `oo-find-hit` |

### 1.7 Ansicht, Statusleiste, Druck

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-090 | Zoom: Buttons, "100 %"-Reset, Strg+Plus/Minus/0 (Faktor 1,1; 35-250 %) | office.js:1035-1072 | E1 (Strg+- -> 91 %) | Strg+- zeigt 91 % |
| INV-W-091 | Strg+Mausrad-Zoom und Zwei-Finger-Pinch auf dem Papier | office.js:1073-1096 | keine | Wheel mit Strg ändert Prozentanzeige |
| INV-W-092 | Fokus-Modus (blendet Seitenleisten aus) | office.js:1097-1099 | keine | Schalter, Gliederung unsichtbar |
| INV-W-093 | Absatzmarken anzeigen (¶, ↵) | office.js:1100-1102, css:1063 | keine | Schalter zeigt ¶ |
| INV-W-094 | Theme-Umschalter hell/dunkel (setzt `data-theme`, Ereignis `oo-theme-change`) | office.js:1103-1107 | keine | Klick wechselt `data-theme` |
| INV-W-095 | Druck: nur das Papier (Kopf, Text, Fuß), keine Chrome/Seitenleisten/Ribbon/Statusleiste | office.js:526, 4365; office-canvas.css:1072 ff. | E8 (Documents prints the paper only) | Druck-Emulation, nur Papier sichtbar |
| INV-W-096 | Statusleiste: Name, Wörter, Zeichen, ~Lesezeit | office.js:467-470, 1234-1241 | E1, E11 | "3 words" nach Tippen |
| INV-W-097 | Ribbon-Register Home/Insert/Layout/References/Review/View, Pfeiltasten wechseln, Handy: eingeklappt, Chevron zum Falten | office.js:158-183, 4669-4719 | E1, E10 | Tab-Wechsel mit Pfeil; auf Handy startet gefaltet |
| INV-W-098 | Auswahl wird beim Klick auf Ribbon-Buttons gemerkt und wiederhergestellt (Format wirkt auf die Markierung) | office.js:1109-1164 | keine | Wort markieren, Fett-Button, Wort ist fett |

### 1.8 Export (Format-Auswahl + Download; im Viewer als Export-Menü)

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-100 | Export **DOCX** über html-docx-js 0.3.1 (altChunk mit MHT-HTML, Kopf/Fuß als Block oben/unten, `orientation: portrait`); behält Bilder und Inline-Format | office.js:1374-1377 | E8 (#2) | Export öffnen: Text, Bild, Unterstrichen vorhanden |
| INV-W-101 | Export **ODT** (htmlToOdt) | office.js:1378-1380, document-engine.js | keine | ODT erzeugen, wieder öffnen: Text gleich |
| INV-W-102 | Export **RTF** (htmlToRtf) | dito | keine | RTF erzeugen, Text vorhanden |
| INV-W-103 | Export **EPUB** | dito | keine | EPUB erzeugen, entpackt gültig |
| INV-W-104 | Export **HTML** (eigenes Gerüst, Kopf/Fuß als Div, Stil für Kommentar/Fußnoten/Umbruch) | office.js:1381-1382, 4630-4649 | E7, E8 (#1) | HTML enthält Text, Kopf, Fuß |
| INV-W-105 | Export **Markdown** über eigenen Konverter (h1-h4, p, strong, em, code, a, blockquote, li immer als "- ", Tabellen nur als Text); **nicht** turndown wie bei den Konvertern | office.js:1383-1384, 4595-4624 | E8 (#1, Inhalt) | Überschrift, Liste, Link werden korrekt; Tabellen-Treue ist Entscheidung |
| INV-W-106 | Export **Text** | office.js:1385-1386, 4625-4629 | E8 (#1) | Reintext ohne Markup |
| INV-W-107 | Export **Print/PDF** = Browser-Druckdialog (kein PDF-Erzeugen im Code) | office.js:1387-1389 | keine | Auswahl öffnet Druck; Ziel: echtes PDF oder Druck erhalten |
| INV-W-108 | Export **Snapshot JSON** (`type fernwork-doc`, `version 2`, HTML, Kopf, Fuß), Dateiname `<name>.fernwork-doc.json` | office.js:1390-1400 | E8 (#6 Name) | Snapshot exportieren, importieren, gleiches Dokument |
| INV-W-109 | Export-Menü nennt pro Format den konkreten Dateinamen, gruppiert (Documents / Web and text / Other) | docx-viewer.js:180-218 | E8 (#6) | Menü zeigt `letter.docx` usw. |
| INV-W-110 | Sicherheit: `cleanDocHtml` entfernt script/style/iframe/object/embed, `on*`-Attribute, `javascript:`-URLs bei jedem Setzen und Export | office.js:4542-4555 | E18 (TOC) | Dokument mit `<script>` und `onclick` öffnen: beides weg |

### 1.9 DOCX-Seitenvorschau (Viewer-Teil)

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-W-120 | DOCX öffnet **zuerst** als layouttreue, schreibgeschützte, paginierte Vorschau (docx-preview 0.3.6, Kopf-/Fußzeilen, Fuß-/Endnoten, Bilder base64, `experimental`) | docx-preview-renderer.js:20-47 | E9, E20 | Mehrseitiges DOCX: Seitenzahl, Kopfzeile, Tabelle, Bild |
| INV-W-121 | Umschalter "Page preview" / "Edit (simplified)" mit Hinweistext; Vorschau-Knopf bleibt für Nicht-DOCX gesperrt | docx-viewer.js:33-36, 103-116 | E9 | Wechsel hin/zurück, Hinweis "simplify pages" |
| INV-W-122 | Beim ersten Wechsel zu Edit wird das DOCX per mammoth in den Editor konvertiert | docx-viewer.js:241-248 | E9 | Editor enthält Absatztext des DOCX |
| INV-W-123 | Export aus der Vorschau exportiert **die sichtbare** Datei (synchronisiert vorher) | docx-viewer.js:202, 232-237 | E8 (#1) | Erst TXT, dann DOCX öffnen, Export enthält nur das DOCX |
| INV-W-124 | Vorschau-Zoom: Einpassen beim Öffnen/Resize, Handy: Textspalte füllt Breite; Pinch und Strg+Rad zoomen (0,2-4); Handzoom stoppt das Mitlaufen | docx-viewer.js:64-101 | E10 | Auf 390 px: Text lesbar, Pinch vergrößert |
| INV-W-125 | Fehler in der Vorschau fällt auf den vereinfachten Editor zurück (Toast "Page preview failed") | docx-viewer.js:152-160 | keine | Defektes DOCX: Editor öffnet statt Abbruch |
| INV-W-126 | Vorschau läuft ohne CDN/Remote-Requests (vendored) | docx-preview-renderer.js:4-5 | E9 | Netzwerk sperren, Vorschau funktioniert |

## 2. Sheets (Tables / Sheets) - `office.js` `initSheets` + `table-viewer.js`

Modell: `sheets[]` mit `headers` (Spaltennamen), `rows` (Strings; Formel = String mit `=`), Zusatzfelder
`styles/comments/hyperlinks/images/validations/conditionalRules/merges/frozenRows/frozenCols`, Schlüssel `"zeile:spalte"`.
**Die erste Zeile einer importierten Datei wird zur Kopfzeile** (`headers`), die Rasterzeile 1 ist die zweite Dateizeile
(`rowsToSheet`, Z.4412). Formelbezüge zählen ab der Rasterzeile, nicht ab Dateizeile 1.

### 2.1 Raster, Auswahl, Bearbeiten, Tastatur

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-S-001 | Raster (Tabelle, Spaltenbuchstaben A.. aus `columnName`, Zeilennummern), Standard 30 Zeilen x 12 Spalten | office.js:4369, 2972-2993 | E1 (14 Spaltenköpfe nach Spalte+) | Leere Mappe: 30x12, Köpfe A-L |
| INV-S-002 | Virtualisierung ab >1000 Zeilen (Fenster 180 Zeilen, Spacer, Scroll-Nachladen) | office.js:1844-1847, 1884-1896, 2960-2968 | E6 (100k Zeilen, <1000 Zellen im DOM) | 100k-Zeilen-CSV laden, scrollen, letzte Zeile erreichbar |
| INV-S-003 | Zellmodi "ready / enter / edit": Tippen ersetzt, F2 oder Doppelklick bearbeitet Rohwert, Zelle zeigt sonst formatierten Wert | office.js:3199-3257, 3285-3334 | E13 | Tippen ersetzt; F2 zeigt Formel; Esc stellt Ergebnis wieder her |
| INV-S-004 | Enter -> eine Zeile tiefer, Tab/Shift+Tab -> Spalte, Pfeiltasten (nicht im Edit-Modus), Esc bricht Bearbeitung ab | office.js:3292-3318, 3350-3369 | E13 | Tippen schnell mit Tab/Enter, nichts geht verloren |
| INV-S-005 | Bereichsauswahl: Maus ziehen, Shift+Klick, Shift+Pfeile; Auswahl-Rahmen | office.js:3112-3147, 3336-3349 | E13 | Shift+Pfeile wählt 2x2; Shift+Klick erweitert |
| INV-S-006 | Touch: Langdruck (260 ms) startet Bereichsauswahl, Ziehen erweitert | office.js:3149-3197 | keine | Touch-Emulation: Langdruck+Ziehen markiert Bereich |
| INV-S-007 | Spaltenkopf klicken wählt Spalte, Zeilenkopf klicken wählt Zeile | office.js:3081-3110 | keine | Klick auf Kopf markiert alle Zellen |
| INV-S-008 | Spaltenkopf umbenennen (Doppelklick, Text bleibt als Name) | office.js:3082-3095 | keine | Kopf doppelklicken, "Umsatz" tippen, Export-Kopf stimmt |
| INV-S-009 | Entf/Rücktaste leert den **gesamten** markierten Bereich | office.js:3319-3324 | E13 | Bereich markieren, Entf, alle leer, Ctrl+Z bringt zurück |
| INV-S-010 | Formelleiste (Zellverweis "A1", fx-Feld, Enter übernimmt) | office.js:1830, 2476-2485, 3392-3396 | E1 (sichtbar) | Wert in Leiste tippen, Enter, Zelle zeigt Wert |
| INV-S-011 | Nach dem Fokus auf das Raster zurück: Ribbon-Aktionen (Maus/Stift) geben die Tastatur an die Zelle zurück | office.js:2460-2473 | E13 | Fett klicken, weitertippen landet in der Zelle |
| INV-S-012 | Undo/Redo (Buttons, Strg+Z, Strg+Shift+Z, Strg+Y), Stapel 60, Auswahl und Scroll bleiben | office.js:2503-2548, 2494-2498 | E13 (Ctrl+Z ohne Sprung) | 3 Änderungen, 3x Undo, 3x Redo |
| INV-S-013 | Kopieren/Ausschneiden/Einfügen mit Formaten (internes Clipboard) + Text als TSV in die System-Zwischenablage; Einfügen liest TSV aus der System-Zwischenablage | office.js:2654-2701 | keine | Bereich kopieren und woanders einfügen, Formate bleiben |
| INV-S-014 | "Clear" leert Zellen (Wert, nicht Format) | office.js:1946-1949 | keine | Zelle leeren, Format bleibt |
| INV-S-015 | Statusleiste "n sheets · N cells · Name · Importinfo" + Auswahlstatistik (Bereich, count, sum, avg) | office.js:3397-3416 | E6, E8 (Status) | Zahlen markieren: Summe stimmt |
| INV-S-016 | Mobil: Ribbon gefaltet, Raster scrollt intern, Spalten >= 95 px | office.js:4683-4707, css | E2, E10 | Wie E2/E10 |

### 2.2 Zeilen, Spalten, Blätter, Struktur

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-S-020 | Zeile/Spalte einfügen und löschen (Ribbon: **unterhalb/rechts** der Auswahl; Mindestens 1 Zeile/Spalte bleibt). Formeln, Stile und Verbünde werden dabei **nicht** verschoben | office.js:1952-1955, 2703-2726 | E1 (Spalte+, Zeile+) | Zeile einfügen, Zeilenzahl +1 |
| INV-S-021 | Zellen verbinden / Verbund aufheben (Verbund überlappt -> alter fällt weg; Colspan/Rowspan; verdeckte Zellen) | office.js:2728-2744, 3006-3017 | keine | A1:B2 verbinden, ein Feld mit colspan/rowspan |
| INV-S-022 | Fixieren: Zeilen bis Auswahl, Spalten bis Auswahl, Fixierung aufheben (Sticky-Zellen) | office.js:2096-2098, 3032-3033; css:1374 | keine | Zeile 1 fixieren, beim Scrollen bleibt sie sichtbar |
| INV-S-023 | Sortieren auf-/absteigend nach aktiver Spalte (`localeCompare` numerisch; Spaltenkopf-Menü sortiert Spalte) | office.js:2086-2087, 2746-2750 | keine | Spalte mit 10, 9, 2 sortiert 2, 9, 10 |
| INV-S-024 | Filter "Zeilen mit Spalte enthält Text" (Groß/Klein egal), Filter aufheben; wird beim Mappenwechsel verworfen | office.js:2074-2085, 2959 | E5, E15 (Reset) | Filter setzen, Zeilenzahl sinkt, aufheben |
| INV-S-025 | Duplikate entfernen (ganze Zeile) | office.js:2088-2093 | keine | 3 Zeilen mit 1 Doppelter -> 2 |
| INV-S-026 | Text in Spalten (Trennzeichen oder "tab") | office.js:2288-2303 | keine | "a,b,c" -> drei Zellen |
| INV-S-027 | "Format as table" (Rahmen, fette Kopfzeile, Zebra) | office.js:2345-2356 | keine | Auswahl formatieren, Rahmen/Zebra vorhanden |
| INV-S-028 | Pivot (Häufigkeit eines Spaltenwerts in neuem Blatt) und Schnellanalyse (Anzahl, Summe, Mittel, Min, Max) | office.js:2304-2344 | keine | Spalte mit "x,x,y" -> Pivot x=2, y=1 |
| INV-S-029 | Blätter: hinzufügen, umbenennen (max 40 Zeichen), duplizieren, löschen (mind. 1, Bestätigung); Tab-Leiste | office.js:2119-2157, 2932-2946 | E1 (Button sichtbar) | Blatt anlegen, umbenennen, löschen |
| INV-S-030 | Neue Mappe (Bestätigung) setzt Name, Filter, Verlauf zurück | office.js:1899-1916 | E5, E15 | Daten, New, 30x12 leer, Undo leer |

### 2.3 Format

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-S-040 | Schriftart (Sans, Inter, Arial, Georgia, Mono) und Größe (10-28 px) pro Zelle | office.js:1474-1495, 1960-1961 | keine | Zelle auf Georgia/22 |
| INV-S-041 | Fett, Kursiv, Unterstrichen, Durchgestrichen (Strg+B/I/U gibt es im Raster **nicht** als Tastenkürzel) | office.js:1962-1964, 2160 | E13 (Ribbon-Fett) | Fett setzen, `font-weight` |
| INV-S-042 | Schrift- und Füllfarbe | office.js:1965-1966 | keine | Fülle setzen, Hintergrund sichtbar |
| INV-S-043 | Ausrichtung horizontal (links/zentriert/rechts) und vertikal (oben/mittig/unten), Textumbruch | office.js:1969-1971 | E13 (Zeilenhöhe bei langem Text) | Umbruch an: Zelle bricht um |
| INV-S-044 | Rahmen: alle, außen, oben, rechts, unten, links, keine (1 px, `#525252`) | office.js:2631-2652 | keine | Außenrahmen um 2x2 |
| INV-S-045 | Zahlenformat: Auto, Zahl, Ganzzahl, Währung USD, EUR, Prozent, wissenschaftlich, Datum, Zeit, Datum+Zeit, Text; Buttons $ und %; Dezimalstellen +/- | office.js:1521-1535, 3508-3538 | E3 (Prozent, Komma) | 1 -> 100 %; 0,02 -> 2 % |
| INV-S-046 | Dezimalkomma-Option (Ansicht > Numbers), merkt sich Wahl in `localStorage fw:sheet-decimal`, Browser-Locale wird ignoriert; wirkt auf Anzeige, Eingabe und Formeltrenner | office.js:1848-1851, 1928-1935, 4353-4359 | E3, E15 | Option an: "1,5" rechnet; unter dt. Locale ohne Option bleibt Punkt |
| INV-S-047 | Zahlenparser (Tausender/Dezimal, Klammer-Negativ, %, Währungszeichen, Exponent) | office.js:3555-3602 | E3 (teilweise) | "(1.234,50)" = -1234,5 |
| INV-S-048 | Bedingte Hervorhebung "Spalte enthält Text" mit Farbe | office.js:2054-2073, 3469-3473 | keine | Regel anlegen, Treffer farbig |
| INV-S-049 | Datenvalidierung (Liste erlaubter Werte), Ablehnung mit Toast | office.js:2037-2053, 2597-2601 | keine | Liste "a,b", "c" wird abgelehnt |
| INV-S-050 | Hyperlink auf Zellen (Link wird `<a target=_blank>`) | office.js:1990-2005, 3437 | keine | Link setzen, Zelle ist Link |
| INV-S-051 | Zellkommentar (Marker + Tooltip, Dialog, leer = löschen) und "Alle Kommentare löschen" | office.js:2018-2033, 2362-2374 | keine | Kommentar anlegen, Tooltip zeigt Text |
| INV-S-052 | Bild in Zelle (Thumbnail; Zellwert wird `[image: name]`) | office.js:2006-2017, 3433 | keine | Bild wählen, Thumbnail in Zelle |
| INV-S-053 | "Shape" einfügen: nur Textplatzhalter `[shape: rect]`, wird nicht gezeichnet | office.js:2248-2262 | keine | Nur dokumentieren; Zielbild entscheidet |
| INV-S-054 | Sparklines Linie/Balken aus Auswahl, entfernen (**Code-Lektüre: `normalizeSheet` übernimmt `sparklines` nicht, vermutlich geht der Wert beim Neuzeichnen verloren; nicht ausprobiert**) | office.js:2263-2285, 3441-3458, 4391-4411 | keine | Sparkline setzen, Zelle zeigt Mini-Diagramm nach Neuzeichnen |
| INV-S-055 | Namen definieren und auflisten (Name -> Bereich). **Namen werden in Formeln nicht aufgelöst**, `normalizeSheet` behält `names` nicht | office.js:2222-2245 | keine | Name anlegen; in Formel verwenden (heute: Text) |
| INV-S-056 | Zellen sperren/entsperren (nur gestrichelte Optik, keine Schutzwirkung) | office.js:2375-2391, 3488 | keine | Sperren, kein Schutz (Verhalten dokumentieren) |

### 2.4 Suchen, Ansicht, Menüs

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-S-060 | Suchen (nächster Treffer, Enter), Zelle springt und wird fokussiert; "No match found" | office.js:2099-2100, 2751-2768 | keine | Begriff in Zelle 5, Suche springt |
| INV-S-061 | Alle ersetzen (nur Textzellen, Groß/Klein wird beachtet, Anzahl-Toast) | office.js:2101-2116 | keine | "a"->"b" in 3 Zellen: "Replaced 3" |
| INV-S-062 | Zoom: Buttons, Strg+Plus/Minus/0, Strg+Mausrad am Cursor, Pinch (30-250 %) | office.js:1853-1879, 2393-2444 | E1 | wie E1 (91 %) |
| INV-S-063 | Gitternetz und Überschriften ein/aus; Theme-Umschalter | office.js:2445-2455 | keine | Haken weg: Klasse am Shell |
| INV-S-064 | Druck: nur das Raster (kein Ribbon, kein Rahmen, kein Appbar) | office.js:1927, 4365; css:1072 ff. | E8 (Sheets prints the grid only) | Druck-Emulation |
| INV-S-065 | Kontextmenü Zelle: Cut/Copy/Paste, Zeile oben/unten, Spalte links/rechts einfügen, Zeile/Spalte löschen, Verbinden, Aufheben; Esc schließt, Pfeile/Home/End, Fokus zurück, bleibt im Viewport | office.js:4206-4294 | E8 (#5) | Rechtsklick, Pfeil, Esc, Fokus auf Zelle |
| INV-S-066 | Zeilenkopf-Menü (Zeile oben/unten/löschen) und Spaltenkopf-Menü (Spalte links/rechts/löschen, Sortieren A-Z / Z-A) | office.js:4296-4342 | E8 (#5) | Rechtsklick auf Köpfe, Menü öffnet/schließt |
| INV-S-067 | Ribbon-Register Home/Insert/Formulas/Data/Review/View | office.js:1434-1439 | E1 | Tabs wechseln |
| INV-S-068 | "Open" im Data-Register und "Paste" (zweiter Zugang) | office.js:2357-2358 | keine | Buttons lösen Dateidialog/Einfügen aus |

### 2.5 Formeln

Parser: Shunting-yard (`evaluateFormula` Z.3606), Tokenizer Z.3736. Formel beginnt mit `=`. Fehleranzeige `#ERR`
(Ausnahme/ungültig), `#NA`, `#NAME?`, `#VALUE!`, `#REF!`. **Nicht unterstützt**: Verweise auf andere Blätter,
Spalten-/Zeilenbereiche (`A:A`), Matrixformeln, Namen, `$` wird ignoriert (keine absoluten/relativen Bezüge beim Kopieren),
keine Formelanpassung bei Einfügen/Löschen/Sortieren.

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-S-070 | Operatoren `+ - * / ^ &`, Vergleiche `= <> < > <= >=`, unäres +/-, Prozentzeichen, Klammern; `^` rechtsassoziativ, unäres Minus bindet schwächer als `^`; Division durch 0 = `#ERR` | office.js:3695-3735, 3736-3814 | E3 | `=2^3^2`=512; `=-2^2`=-4 |
| INV-S-071 | Zellbezüge `A1` (auch `$A$1`, `$` wird gestrichen) und Bereiche `A1:B3`; Strings in `"…"`; `TRUE`/`FALSE` | office.js:3774-3810 | keine | `=SUM(A1:A3)` nach Eingabe |
| INV-S-072 | Argumenttrenner `,` oder `;`; bei Dezimalkomma nur `;` | office.js:3742 | E3 | `=SUM(1;2)` bei Dezimalkomma |
| INV-S-073 | AutoSum-Buttons SUM, AVERAGE, MIN, MAX, COUNT (setzt Formel mit erkanntem Bereich über der Zelle in die Formelleiste) | office.js:1606-1620, 2185-2204 | keine | Spalte mit 3 Zahlen, Zelle darunter, Sum: `=SUM(B1:B3)` |
| INV-S-074 | Funktionsliste (Picker) in 8 Gruppen; Hilfe-Button; "Recalculate" | office.js:1625-1680 (HTML), 2205-2219 | keine | Funktion wählen, Formelleiste zeigt `=FN(…)` |
| INV-S-080 | **Mathe:** SUM, SUMSQ, PRODUCT, ABS, ROUND, ROUNDUP, ROUNDDOWN, CEILING, FLOOR, INT, TRUNC, MOD, POWER, SQRT, SIGN, EXP, LN, LOG (auch 2-arg), LOG10, LOG2, SIN, COS, TAN, ASIN, ACOS, ATAN, ATAN2, DEGREES, RADIANS, RAND, RANDBETWEEN, PI | office.js:3893-3953 | E3 (nur Operatoren) | Je Funktion ein Referenzwert |
| INV-S-081 | **Statistik:** AVERAGE (Alias AVG), MIN, MAX, COUNT, COUNTA, COUNTBLANK, MEDIAN, MODE, VAR (VARIANCE), STDEV (STDEVS), COUNTIF, COUNTIFS, SUMIF, SUMIFS, AVERAGEIF | office.js:3895-3924, 3977-4013 | keine | Wertereihe mit bekannten Ergebnissen |
| INV-S-082 | **Logik:** IF, IFS, IFERROR, IFNA, AND, OR, NOT, XOR, TRUE, FALSE | office.js:3954-3976 | keine | `=IF(A1>1;"a";"b")` |
| INV-S-083 | **Nachschlagen/Bezug:** VLOOKUP, HLOOKUP, XLOOKUP, INDEX, MATCH (nur exakter Treffer), ROW, COLUMN, ROWS, COLUMNS, INDIRECT (nur eine Zelle) | office.js:4108-4170 | keine | Kleine Tabelle, Lookup liefert richtigen Wert |
| INV-S-084 | **Text:** CONCAT, CONCATENATE, TEXTJOIN, LEFT, RIGHT, MID, LEN, UPPER, LOWER, PROPER, TRIM, REPT, SUBSTITUTE, REPLACE, FIND, SEARCH, CHAR, CODE, VALUE, TEXT (nur Mini-Muster `0.0`, `%`, `$`) | office.js:4014-4055 | keine | Je Funktion ein Textbeispiel |
| INV-S-085 | **Datum/Zeit:** NOW, TODAY, DATE, YEAR, MONTH, DAY, HOUR, MINUTE, SECOND, WEEKDAY, DAYS, EOMONTH, NETWORKDAYS (ohne Feiertage; Ergebnisse als ISO-Text) | office.js:4056-4080 | keine | `=YEAR(DATE(2026;11;6))`=2026 |
| INV-S-086 | **Finanz:** PMT, FV, PV, NPV | office.js:4081-4107 | keine | PMT-Referenzwert |
| INV-S-087 | **Info/Fehler:** ISBLANK, ISERROR, ISNUMBER, ISTEXT, ISLOGICAL, ISEVEN, ISODD, NA, ERROR.TYPE; unbekannte Funktion = `#NAME?` | office.js:4171-4180 | keine | Prüfen, dass jede Funktion existiert (Liste = 116 Case-Labels inkl. Aliasse) |
| INV-S-088 | Kriterien in COUNTIF/SUMIF/…: `>`, `<`, `>=`, `<=`, `<>`, `=` plus Zahlen- oder Textvergleich (keine Platzhalter `*`/`?`) | office.js:4183-4200 | keine | `=COUNTIF(A1:A5;">2")` |

### 2.6 Import (Sheets)

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-S-090 | Öffnen-Dialog Accept: `.xlsx .xls .ods .csv .tsv .json .ndjson .jsonl` | office.js:1457 | E20 | Je Endung öffnen |
| INV-S-091 | XLSX/XLS/ODS lesen über SheetJS 0.18.5 (`table-formats.js`): **nur angezeigte Werte** (`raw:false`), alle Blätter, leere Blätter weg; Formeln, Stile, Verbünde, Spaltenbreiten, Diagramme, Namen gehen verloren | office.js:2816-2828 | E20, E17 | XLSX mit Formel öffnen: Wert da, Formel weg (heute) |
| INV-S-092 | Signaturprüfung für xlsx/ods (ZIP) und xls (Compound File) vor SheetJS | file-validation.js, office.js:2821 | E17, U2 | Kaputte Datei -> Alert "not a valid Office package" |
| INV-S-093 | CSV/TSV: Dekodierung UTF-8, BOM, UTF-16 LE/BE, Windows-1252; Trennzeichen-Erkennung Komma, Semikolon, Tab oder Pipe-Zeichen (TSV erzwingt Tab); Anführungszeichen/CRLF; Parsing im Web Worker; Statusinfo "semicolon · Windows-1252" | delimited-data.js, delimited-worker.js, office.js:2809-2815, 2847-2865 | E6, U1 | Windows-1252-CSV mit `;` und Umlauten |
| INV-S-094 | JSON (Snapshot, Array von Objekten, Array von Arrays, Objekt mit Array-Werten = mehrere Blätter) und NDJSON/JSONL (Zeilenfehler mit Nummer) | office.js:2799-2808, 4419-4437 | keine | JSON-Array öffnen: Spalten = Schlüssel |
| INV-S-095 | Snapshot `fernwork-sheet` (auch `onlineoffice-sheet`) enthält Stile, Verbünde, Kommentare etc. | office.js:39, 4420 | keine | Snapshot exportieren/öffnen: Formate erhalten |
| INV-S-096 | Wettlauf-Schutz, Fehler behält die Mappe, Reset von Filter/Undo/Suchfeldern bei neuer Datei | office.js:2792-2845, 2515-2522 | E4, E5, E15 | wie E15 |

### 2.7 Export (Sheets)

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-S-100 | **XLSX** (alle Blätter, Blattname max 31 Zeichen, **Formeln werden als berechnete Werte geschrieben**, Zahlen erkannt, führende 0 bleibt Text, keine Stile/Verbünde) | office.js:2870-2892 | E20 (Konverter-Smoke, nicht der Editor) | Mappe mit Formel exportieren, in Excel Werte vorhanden |
| INV-S-101 | **ODS** (gleiche Logik, MIME ODS) | office.js:2889-2892 | keine | ODS erzeugen und wieder öffnen |
| INV-S-102 | **CSV** und **TSV** des aktiven Blatts (Kopfzeile + Zeilen, Anführungszeichen-Escaping) | office.js:2893-2896, 4438-4448 | keine | Zelle mit Komma/Zeilenumbruch exportieren |
| INV-S-103 | **JSON** (Datensätze nach Kopfname; mehrere Blätter = Objekt je Blatt) | office.js:2897-2898, 2912-2918 | keine | Zwei Blätter -> Objekt mit zwei Schlüsseln |
| INV-S-104 | **HTML** (eine Tabelle je Blatt mit Überschrift) | office.js:2899-2900, 2919-2928 | keine | HTML enthält alle Blätter |
| INV-S-105 | **Snapshot JSON** (`fernwork-sheet` v2), Dateiname `<name>.fernwork-sheet.json` | office.js:2901-2903 | keine | Round-Trip erhält Formate |
| INV-S-106 | Export-Menü (Gruppen Spreadsheet / Data / Fernwork) mit Dateiname und Umfang je Format ("all sheets", "active sheet", "records by header") | table-viewer.js:65-108 | keine | Menü zeigt `workbook.xlsx · all sheets` |
| INV-S-107 | **Diagramm** aus Auswahl (Erste Spalte = Beschriftung, letzte Spalte = Werte) als **SVG-Download**: Bar, Column, Line, Pie; Area und Scatter in der Liste, fallen aber auf Bar zurück; **kein Diagramm im Raster**, kein automatischer Titel | office.js:1590-1600, 2770-2787, 4471-4535 | E8 (Sheets chart export, 4 Typen) | Chart exportieren, SVG enthält Beschriftungen, keinen Titel |

## 3. Slides (PowerPoint) - `pptx-viewer.js` + `pptx-layout.js`

Nur Ansicht. Es gibt keinen Slide-Editor, keine Foliennavigation, keinen Präsentationsmodus, keine Notizen, keinen Export
nach PPTX.

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-P-001 | PPTX öffnen (Dropzone und Dateidialog, **nur `.pptx`**), Datei-Eingang `oo-open-file-pptx` | pptx-viewer.js:290-305 | E17, E20, E16 (Leerzustand) | `deck.pptx` laden, Folien sichtbar |
| INV-P-002 | Signaturprüfung (ZIP) | pptx-viewer.js:142 | keine (U2 nur Funktion) | Textdatei als `.pptx`: Fehler-Toast |
| INV-P-003 | Rendern mit PPTXjs (jQuery-Plugin, JSZip v2, D3 für Diagramme): Text, Listen, Bilder, Tabellen, Formen, Diagramme; best effort | pptx-viewer.js:36-67, 140-200 | E20, E17 (nur Hülle) | Deck mit Text/Bild/Tabelle/Diagramm: Inhalte sichtbar |
| INV-P-004 | Fallback bei Renderfehler/Timeout (10 s): nur Text je Folie aus `slideN.xml` | pptx-viewer.js:209-248 | keine | Defektes PPTX: Folientexte erscheinen |
| INV-P-005 | Statuszeile "N slide(s)" bzw. "(text-only fallback)" | pptx-viewer.js:200, 247 | keine | Folienzahl stimmt |
| INV-P-006 | Zoom: +, -, Einpassen, Pinch, Strg+Rad, Linksziehen schiebt; automatisches Einpassen (max 60 %) bei Resize; 10-300 % | pptx-viewer.js:106-131, 254-257; pptx-layout.js | E17 (Handy-Fit), U2 | 960-px-Folie passt auf 390 px |
| INV-P-007 | Einmaliger Hinweis "rendering is best-effort - use Print / PDF" | pptx-viewer.js:134-138 | keine | Erstes Öffnen zeigt Toast |
| INV-P-008 | Export-Menü: **Print/PDF** (neues Fenster, Seitenumbruch je Folie) und **Folientext .txt** | pptx-viewer.js:94-101, 259-278 | E18 (Titel als Text) | Text-Export enthält alle Folientexte |
| INV-P-009 | Dateichip: "Open another file…", "Close file" | geo-frame.js:126-135 | keine | Close zeigt Dropzone wieder |
| INV-P-010 | Weitere Datei auf die offene Ansicht ziehen ersetzt | geo-frame.js:210-224 | keine | Drop auf offenes Deck |
| INV-P-011 | Wiederherstellen der zuletzt geöffneten Datei (Spinner "Restoring presentation…") | pptx-viewer.js:310-317 | keine | Neu laden, Deck wieder da |
| INV-P-012 | JSZip v2/v3-Trennung zwischen PPTX und DOCX-Vorschau auf derselben Seite | pptx-viewer.js:49-55, 165-171 | E12 | Reihenfolge-Test |
| INV-P-013 | Dark Mode: Standardtext schwarz auf weißer Folie | viewers-docs.css | E11 | Dark-Theme, Folientext sichtbar |
| INV-P-014 | Dateiname erscheint im Druckfenster-Titel als Text (kein Markup) | pptx-viewer.js:264, 250 | E18 | Dateiname mit `<b>` bleibt Text |
| INV-P-015 | Leerer Zustand: Handy-Karte "Choose a PowerPoint file", Desktop-Drag-Hinweis | geo-frame.js:404 | E16 | wie E16 |
| INV-P-016 | PPTXjs lokal geladen (`tools/vendor/pptxjs-1a9260b`), kein CDN | pptx-viewer.js:36 | keine | Netz sperren, Deck rendert |

## 4. Tabellen-Viewer (CSV / TSV / ODS / XLSX / XLS / JSON)

Die Tab-Ansicht "Tables / Sheets" **ist** der Sheet-Editor. Hier stehen nur die Eigenheiten der Viewer-Hülle und der
Einzelseiten; Sortieren/Filtern/Suchen/Formate siehe Abschnitt 2 (S-023, S-024, S-060, S-061).

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-T-001 | Hülle mountet `initSheets` in `#tab-table`, zeigt Name, Undo/Redo, Export-Menü in der Fernwork-One-Rahmenleiste (Quick-Bar des Editors wird versteckt, Buttons werden verschoben, nicht neu gebaut) | table-viewer.js:15-108; office-frame.js:27-91 | E13, E8 (#5) | Rahmenleiste zeigt Name und Export, Undo/Redo funktionieren |
| INV-T-002 | Eingangsformate: **xlsx, xls, ods, csv, tsv, json, ndjson, jsonl** (nicht: xlsb, xlsm, numbers, fods, ods-Formeln) | office.js:1457; viewers.html:extToViewer | E20 | Alle acht Endungen laden |
| INV-T-003 | Dateichip-Menü (New workbook, Open…) | office-frame.js:56-61 | keine | Menü öffnet Dialog |
| INV-T-004 | Ablegen einer Datei auf den Editor öffnet sie (blauer Dropzustand) | table-viewer.js:110-127 | keine | Drop-Event |
| INV-T-005 | OS-Dateiöffner (`launchQueue`) -> Tab `#table` -> Datei, auch wenn office.js noch lädt | table-viewer.js:20-27 | E8 (CSV vom OS) | wie E8 |
| INV-T-006 | Wiederherstellen der zuletzt geöffneten **Originaldatei** (nicht der Änderungen) mit Spinner "Restoring sheet editor…", still (kein Toast) | table-viewer.js:49-57 | E14 (nur Toast-Stille) | Datei öffnen, Seite neu laden, Mappe wieder da |
| INV-T-007 | Landeseiten `csv-viewer`, `xlsx-viewer`, `ods-viewer` verlinken auf `viewers#table` | tools/*-viewer.html | keine | Link-Ziel prüfen |
| INV-T-008 | Heim-Dateiwähler: Dateiart "sheet" (xlsx xls ods csv tsv numbers) -> "Open" in Viewers Tables / Sheets (`.numbers` hat dort keinen Treffer) | assets/kit/files.js:6-20, 134-138 | keine | Datei auf Start ziehen, "Open" öffnet Tab |
| INV-T-009 | Alt-Zugänge zu CSV-Daten: Konverter (nicht Teil der Ablösung) | siehe Abschnitt 6 | E20 | unberührt |

## 5. Gemeinsam: Sitzung, Navigation, Export, Rahmen

| ID | Funktion | Fundort | Abdeckung | Testidee |
|---|---|---|---|---|
| INV-G-001 | Seite `tools/viewers.html` mit Tabs per Hash (`#docx`, `#table`, `#pptx`, …); Tab-Leiste ist versteckt, die Navigation passiert über Seitenleiste/Chips; Titel pro Tab | viewers.html:96-117; nav.js:240-300 | E1, E20 | `viewers#table` öffnet Sheets, Titel "Tables / Sheets - File Viewers" |
| INV-G-002 | Seitenleiste/Pillen "Documents", "Tables / Sheets", "PowerPoint (PPTX)" (Kategorie "Viewers") | nav.js:43-57 | E1 (Home-Link) | Navigation zeigt drei Einträge, Auswahl wechselt Hash |
| INV-G-003 | Registry: Blätter `viewer-table`, `viewer-documents`, `viewer-pptx` mit Beschreibung und Suchwörtern (z. B. "excel", "word", "powerpoint", "ppt", "odp"), Presets `csv-viewer`, `xlsx-viewer`, `ods-viewer`, `docx-viewer`, `odt-viewer`, `rtf-viewer`, `pptx-viewer`; Aliase `word-viewer`, `excel-viewer`, `powerpoint-viewer`, `open-file` | assets/kit/registry.js:98-113, 207-212 | keine | Befehlsleiste: "excel" findet Tables / Sheets |
| INV-G-004 | Weiterleitung `tools/office.html` -> `viewers#sheets` wird zu `#table`, sonst `#docx`; `noindex`; wird vom Service Worker vorab geladen | office.html; sw.js:231 | E14 (nutzt `/tools/office`) | `/tools/office` landet auf Documents |
| INV-G-005 | Landeseiten (8): `docx-viewer`, `odt-viewer`, `rtf-viewer` -> `#docx`; `csv-viewer`, `xlsx-viewer`, `ods-viewer` -> `#table`; `pptx-viewer` -> `#pptx`; `office` -> Weiterleitung. Alle in Sitemap und SW-Vorabliste | tools/*.html; sw.js:144-154; sitemap.xml | keine | Jede Seite lädt, "Open tool" führt zum Tab |
| INV-G-006 | Heim-Dateiwähler und Übergabe: `actionsFor` (doc/slides/sheet) -> Viewer-Leaf; `handoff` legt Dateien in IndexedDB `fw-handoff` (max 2 min), `deliverHandoff` füttert das sichtbare Datei-Input des Ziel-Tabs (bis 10 s Wartezeit); Endungen `.doc`, `.pages`, `.ppt`, `.odp`, `.key`, `.numbers` sind als "Dokumentart" erkannt, die Viewer akzeptieren sie nicht | assets/kit/files.js:1-20, 111-147; shell.js:952-985 | keine | Datei auf Start -> "Open" -> Tab zeigt Datei; `.doc` zeigt Hinweis |
| INV-G-007 | PWA `file_handlers`: docx-Gruppe (`.docx .odt .fodt .rtf .epub .html .htm .md .markdown .txt`) -> `viewers#docx`; table-Gruppe (`.csv .tsv .ndjson .jsonl .xlsx .xls .ods`) -> `viewers#table`; `.pptx` -> `viewers#pptx`; `launch_handler` navigate-existing | manifest.webmanifest:26, 132-190, 482 | E8 (CSV, TXT) | Manifest enthält die Endungen weiterhin |
| INV-G-008 | `setupFileOpenRouter`: launchQueue -> Hash-Wechsel -> `oo-open-file-<viewerId>`; Zuordnung Endung -> Tab: `md/markdown/mdx` -> markdown, `txt` -> docx, `json/ndjson/jsonl` -> table, usw. | file-open.js; viewers.html:131-153 | E8 | OS-Start mit json öffnet Sheets |
| INV-G-009 | Sitzung: letzte **Originaldatei** je Viewer (`docx`, `table`, `pptx`) im IndexedDB `oo-viewer-sessions`, Versionsschloss `APP_STORAGE_VERSION`, Löschen bei "New"/"Close". **Änderungen im Editor werden nicht gespeichert**; kein Autosave, kein "Speichern" (nur Download) | assets/viewer-session.js; app-version.js | E14 (nur Stille) | Datei öffnen, Seite neu laden: Datei da; Änderungen darf der neue Editor zusätzlich sichern |
| INV-G-010 | Stilles Wiederherstellen (kein Toast aus unsichtbarem Viewer), Spinner nur bei Wartezeit | viewer-session.js:239-263 | E14 | wie E14 |
| INV-G-011 | Globales Einfügen von Dateien (Strg+V) öffnet im aktiven Viewer über das sichtbare Datei-Input, nicht bei Eingabefeldern | assets/file-paste.js | E19 | wie E19 |
| INV-G-012 | Dropzone-Hülle: Drag-Hinweis/Handy-Wortlaut, Eingang `oo-open-file-<id>` | assets/dropzone.js | E16 | Handy-Leerzustand |
| INV-G-013 | Druck-CSS: nur der aktive Viewer, nie Appbar, Toasts, Consent-Hinweis | office-canvas.css:1072 ff. | E8 (Sheets/Docs/Markdown, #4) | wie E8 |
| INV-G-014 | Dialoge (`ooPrompt/ooConfirm/ooAlert`) und Toasts für alle Editor-Abfragen (Tabelle, Link, Kommentar, Name…) | assets/dialog.js; assets/toast.js | E15 (alert), E8 | Aktionen mit Dialog lassen sich per Tastatur bedienen |
| INV-G-015 | Theme-Ereignis `oo-theme-change` (Docs/Sheets-Umschalter, Seite hört mit) | office.js:1106, 2454 | keine | Umschalter ändert Seiten-Theme |
| INV-G-016 | Tastenkürzel Docs: Browser-Standard (Strg+B/I/U/Z/Y/X/C/V/A), Strg+Plus/Minus/0, Strg+Rad, Enter/Esc in Suche; **kein** Strg+S/F/P-Handling im Code (Strg+F ist Browser-Suche, Strg+P Browser-Druck) | office.js:1060-1078, 731-735 | E1, E7 | Tabelle der Kürzel prüfen |
| INV-G-017 | Tastenkürzel Sheets: Pfeile, Enter, Tab, Shift+Tab, Shift+Pfeile, F2, Esc, Entf/Rücktaste, Strg+Z/Y/Shift+Z/C/X/V, Strg+Plus/Minus/0 | office.js:2489-2499, 3285-3334, 2397 | E13 | wie E13 |
| INV-G-018 | Handy: Ribbon startet gefaltet, Chevron, Tab-Tap öffnet; Formularfelder 16 px; Touch-Ziele 44 px | office.js:4683-4707; css:463-480, 1685-1760 | E10, E11, E2 | wie E10/E11 |
| INV-G-019 | Rahmenleiste "Fernwork One" (Dateichip, Undo/Redo, Export-Menü, Gruppen, Dateinamen in Menüpunkten) | office-frame.js | E8 (#6) | Menü zeigt Namen |
| INV-G-020 | Service Worker: Vorabliste für `viewers.html`, `docx-viewer.js`, `docx-preview-renderer.js`, `file-validation.js`, `delimited-data.js`, `delimited-worker.js`, `table-viewer.js`, `office-frame.js`, `document-engine.js`, `office.js`, `office-canvas.css`, `docx-preview-*.js`; `CACHE_VERSION` `oo-v168-20261106a`. **Nicht vorab geladen**: `pptx-viewer.js`, `pptx-layout.js`, `html-docx.js`, `table-formats.js`, `pptxjs`, `document-formats.js` | sw.js:20, 143-154, 200-238 | E20 (online), keine Offline-Prüfung | Offline-Test: Editor öffnet nach einem Besuch |
| INV-G-021 | SEO/Metadaten und Klartext für Crawler in `viewers.html` (Formatliste, noscript-Aufzählung) | viewers.html:6-9, 64-94 | keine | Text nennt weiter die unterstützten Formate |
| INV-G-022 | Datenschutz: kein Upload; E8/E9 prüfen keine Remote-Requests für Docs | alle | E9, E17 | Netzwerkprotokoll leer |
| INV-G-023 | i18n | - | - | **Keine Schlüssel vorhanden.** Neue Oberfläche kann Englisch bleiben; Entscheidung festhalten |
| INV-G-024 | Statusleiste bei jedem Wechsel; Name im Rahmen aktualisiert sich (`onStatus`) | office.js:3401; table-viewer.js:35 | E8 | Dateiname erscheint im Chip |

## 6. Abhängigkeiten

### 6.1 Konverter-Werkzeuge (bleiben unberührt)

Alle hängen an `tools/converters.html` (Hash-Tabs `#documents`, `#table-convert`, `#data`) und `tools/js/converters.js`; ihre
Einzelseiten sind reine Landeseiten, die auf `converters#…` zeigen.

| Seite | Ziel-Tab | Hängt ab von |
|---|---|---|
| `docx-to-pdf`, `docx-to-txt`, `odt-to-pdf`, `odt-to-docx`, `rtf-to-pdf`, `html-to-pdf`, `markdown-to-pdf` | `converters#documents` | `js/converters/documents-converter.js` -> **`js/file-engines/document-engine.js`** -> `js/converters/vendor/document-formats.js` (mammoth, marked, turndown), `js/converters/vendor/html2pdf.bundle.min.js`, `tools/vendor/jszip-3.10.1/jszip.min.js` |
| `csv-to-xlsx`, `xlsx-to-csv`, `ods-to-xlsx`, `xlsx-to-ods` | `converters#table-convert` | `js/converters/table-converter.js` -> **`js/converters/vendor/table-formats.js`** (SheetJS 0.18.5), eigene Kopie `js/converters/delimited-data.js` |
| `csv-to-json`, `json-to-csv` | `converters#data` | `js/converters/data-converter.js`, `js/converters/delimited-data.js` |

### 6.2 Gemeinsam genutzte Module (Viewer/Editor <-> Konverter) - nicht mit entfernen

| Modul | Genutzt von (Viewer/Editor) | Genutzt von (Konverter) | Folge beim Entfernen der Viewer |
|---|---|---|---|
| `tools/js/file-engines/document-engine.js` | `office.js` (Öffnen: ODT/RTF/EPUB/HTML/MD/TXT/DOCX; Export ODT/RTF/EPUB) | `documents-converter.js` | **Bleibt.** Änderungen dort wirken auf beide |
| `tools/js/converters/vendor/document-formats.js` (mammoth, marked, turndown) | über `document-engine.js` | über `document-engine.js` | Bleibt |
| `tools/js/converters/vendor/table-formats.js` (SheetJS) | `office.js` `ensureXlsx` (setzt `window.XLSX`) | `table-converter.js` | Bleibt |
| `tools/vendor/jszip-3.10.1/jszip.min.js` und `jszip.esm.js` | `document-engine.js` (DOCX/ODT/EPUB), `pptx-viewer.js` Fallback (ESM) | `document-engine.js` | Bleibt |
| `tools/js/converters/vendor/html2pdf.bundle.min.js` | - | `document-engine.js` (PDF) | Bleibt |
| `assets/utils.js`, `toast.js`, `dropzone.js`, `kit/shell.js` | alle | alle | Bleibt |
| `assets/viewer-session.js` | docx-, table-, pptx-Viewer, auch PDF-Tools und andere Viewer | `pdf-tools.js` (Spinner) | Bleibt (viele Nutzer) |
| `tools/js/viewers/geo-frame.js` | `office-frame.js`, `pptx-viewer.js` | - | Bleibt (DXF/IFC/… nutzen es) |
| `tools/viewers-docs.css` | Docs/Sheets/PPTX-Rahmen | - | enthält auch Markdown-/SVG-/Datenbank-Regeln |
| `tools/office-canvas.css` | Docs, Sheets | **`tools/canvas.html`** (Draw, Mind Map, Mermaid, Image-Tools-Canvas-Klassen) | **Nicht löschen**, nur Docs/Sheets-Regeln lösen |
| `tools/js/viewers/delimited-data.js` | `office.js`, `delimited-worker.js` | - (Konverter haben eigene Kopie) | Kann mit dem Sheet-Editor gehen; U1 wandert mit |
| `tools/js/viewers/file-validation.js` | `office.js`, `docx-preview-renderer.js`, `pptx-viewer.js` | - | Mit Viewern entfernbar, falls Ersatz Signaturen prüft |
| `html-docx-js-0.3.1`, `docx-preview-0.3.6`, `pptxjs-1a9260b` | nur Viewer | - | Mit Viewern entfernbar (auch `scripts/vendor-viewer-deps.mjs`, `LICENSES`, `check-licenses`) |

### 6.3 Stellen, die bei Ablösung angepasst werden müssen

- `assets/nav.js` (TOOLS, Viewers-Untereinträge), `assets/kit/registry.js` (Z.98-113, Aliase), `assets/kit/files.js` (`actionsFor`, `EXT`),
  `manifest.webmanifest` (`file_handlers`), `viewers.html` (`extToViewer`, sr-only/noscript-Texte, Tab-Container `#tab-table/#tab-docx/#tab-pptx`),
  `sw.js` (Vorabliste + `CACHE_VERSION`), `sitemap.xml`, `tools/office.html` + 7 Landeseiten, `tools/js/viewers.js` (Z.13-25).
- Tests, die DOM-IDs der alten Editoren kennen (`#doc-editor`, `#sheet-file`, `.oo-sheet-cell`, `#docv-*`, `#pptv-*`, `#tblv-*`):
  E1, E3, E5, E6, E7, E8, E9, E10, E11 (zwei Tests), E13, E15, E17, E20. E14 und E1 hängen zusätzlich an `/tools/office` bzw. am fehlenden "Office"-Katalogeintrag.
- Docs-Wächter: `scripts/check-boundaries.mjs` und `.githooks/pre-push` prüfen `docs/` nicht (kein Pflichtindex); `AGENTS.md` Zeile 23 nennt die
  Unterordner von `docs/` und könnte `office/` später ergänzen.

## 7. Bekannte Lücken und Auffälligkeiten im Ist-Stand (als Ablöse-Entscheidungen zu behandeln)

1. Docs: Kommentar-Seitenleiste ist leer, Kommentare nur als Tooltip (INV-W-082/083). Seitenzahlen nur im Druck, keine echten Seiten/Seitenumbruch-Berechnung.
2. Docs: DOCX-Export ist ein HTML-Block in einem DOCX-Container (altChunk), kein echtes WordprocessingML; ODT/RTF/EPUB-Export und RTF/EPUB-Import sind einfach (siehe `document-engine.js`).
3. Docs: Markdown-Export hat einen eigenen Konverter (Tabellen werden Text, nur h1-h4, Listen immer "-"), die Konverter-Seite nutzt turndown. Unterschied heute vorhanden.
4. Docs: PDF-Export ist nur der Browser-Druckdialog.
5. Sheets: XLSX/ODS-Import verliert Formeln/Stile/Verbünde; XLSX/ODS-Export schreibt nur Werte. Erste Datei-Zeile wird Kopfzeile, Formelbezüge sind dadurch um 1 versetzt gegenüber Excel.
6. Sheets: Namen, Formen, Sparklines sind vermutlich nur teilweise wirksam (Namen nie in Formeln, Formen nur Text, Sparklines evtl. durch `normalizeSheet` verloren - Code-Lektüre, nicht ausprobiert). Kommentar im Dateikopf nennt "drag-fill", im JS gibt es keinen Füllgriff (nur CSS `.oo-sheet-fill-handle`).
7. Sheets: Diagramm = SVG-Download, nicht im Blatt; Typen Area/Scatter fallen auf Bar zurück. Keine Spaltenbreiten/Zeilenhöhen-Ziehen, keine Mehrfachfilter, keine Formelanpassung bei Zeilen-/Spaltenänderung.
8. Sheets: Funktionsumfang 116 Case-Labels (Liste in INV-S-080..087). Nicht vorhanden u. a.: SUMPRODUCT, LARGE/SMALL, RANK, MAXIFS/MINIFS, EDATE, DATEDIF, IRR, unscharfes VLOOKUP/MATCH, Matrixformeln, Blattverweise.
9. Slides: nur Ansicht (PPTXjs), keine Navigation/Präsentation/Notizen; `.ppt`/`.odp` werden von der Suche versprochen, vom Viewer aber nicht angenommen.
10. Sitzung: gespeichert wird nur die geöffnete Originaldatei, nicht die Bearbeitung; ein Neuladen verliert Änderungen (kein Autosave, kein Warnhinweis beim Verlassen im Code).
