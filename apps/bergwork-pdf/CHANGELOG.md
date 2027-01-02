# Änderungen – berg:work PDF

Versionshinweise der Desktop-App. `scripts/release.mjs` liest den Abschnitt der Version (Deutsch und English) und
schreibt ihn ins Update-Manifest; die App zeigt ihn im Update-Dialog. Ältere Stände (0.1.0) waren interne Builds
ohne Updater.

## 0.1.10 – 2027-01-02

### Deutsch

- Pläne, deren Schraffur aus tausenden kleinen Bildern besteht, lassen die App bei „PDF bearbeiten“ nicht mehr hängen und werden nicht mehr blau zugemalt.
- Ein Klick auf so eine Schraffur nimmt die ganze Fläche, und viele Objekte auf einmal zu löschen geht schnell.
- Künstlich fette Überschriften bleiben nach der ersten Textänderung bearbeitbar. Bisher konnten sie danach gesperrt sein.

### English

- Plans whose hatching is made of thousands of small pictures no longer hang the app at “Edit PDF” and are no longer covered in blue.
- A click on such a hatch takes the whole area, and deleting many objects at once is quick.
- Headings made bold with an outline can still be edited after the first change. Until now they could end up locked.

## 0.1.9 – 2026-12-31

### Deutsch

- Erste Version für den Mac, für Intel und Apple-Chips.
- Mac: Speichern, Drucken und der Doppelklick auf eine PDF laufen über die Fenster des Systems. Vor dem Beenden fragt die App nach ungespeicherten Änderungen.
- Handy: Springst du mit „Weiter“ zu einem Kästchen, bleibt es im Bild, auch wenn sich dabei die Tastatur schließt.

### English

- First version for the Mac, for Intel and Apple chips.
- Mac: saving, printing and double-clicking a PDF use the windows of the system. Before quitting, the app asks about unsaved changes.
- Phone: when “Next” takes you to a checkbox, it stays in sight even if the keyboard closes at that moment.

## 0.1.8 – 2026-12-31

### Deutsch

- Stürzt die App ab, während du in ein Textfeld schreibst, ist der Text nach dem Neustart wieder da, auch wenn du noch nicht gespeichert hast.
- Linux: Ziehst du gleich nach dem Tippen eine Datei ins Fenster oder öffnest sie im Dateimanager, fehlen keine Buchstaben mehr.
- Linux: Internet- und Mail-Links in PDFs öffnen sich jetzt im Browser und im Mailprogramm.
- Lässt sich ein Link nicht öffnen oder ist er aus Sicherheitsgründen gesperrt, sagt die App das.
- Handy: Beim Schreiben bleiben „Speichern“ und „Fertig“ immer sichtbar, Fett und Textfarbe sind ohne Wischen da.

### English

- If the app crashes while you are writing in a text field, the text is there again after the restart, even if you have not saved yet.
- Linux: when you drag a file into the window or open it from the file manager right after typing, no letters are lost any more.
- Linux: web and mail links in PDFs now open in the browser and the mail program.
- If a link cannot be opened or is blocked for safety reasons, the app says so.
- Phone: while you write, “Save” and “Done” always stay in sight, and bold and text colour are there without swiping.

## 0.1.7 – 2026-12-31

### Deutsch

- Wer nach Strg+S weiterschreibt und mit Esc aufhört, behält den neuen Text. In 0.1.6 ging er verloren.
- Reicht der Arbeitsspeicher für eine große PDF voraussichtlich nicht, sagt die App das beim Öffnen und fragt vor dem Speichern nach.
- Handy: Im Querformat bleibt die Zeile, in der du schreibst, auch auf langsamen Geräten über der Tastatur.
- Handy: Tippst du auf einen Link, der aus Sicherheitsgründen nicht geöffnet wird, sagt die App das.
- Beim Export als Bild stimmt die angezeigte Größe für die gewählte Seite.
- Der Hinweis bei PDFs mit Passwort ist jetzt auch auf Deutsch, unter Linux auch der Titel der Dateifenster.

### English

- Words typed after Ctrl+S stay when you finish with Esc. In 0.1.6 they were lost.
- If there is probably not enough memory for a large PDF, the app says so when you open it and asks before saving.
- Phone: in landscape, the line you are writing stays above the keyboard on slow devices too.
- Phone: when you tap a link that is not opened for safety reasons, the app says so.
- When exporting as an image, the size shown is right for the chosen page.
- Linux: the file windows have a title in the language of the app.

## 0.1.6 – 2026-12-30

### Deutsch

- berg:work PDF gibt es jetzt auch auf Deutsch.
- Seiten lassen sich direkt auf eine eingetippte Seitenzahl verschieben. Das geht auch bei langen PDFs sofort.
- Nach Strg+S bleibt das Textfeld offen, du kannst gleich weiterschreiben. Strg+Z nimmt danach auch die letzte Formatierung zurück.
- Auf langsamen Rechnern steht eine neue Zeile schon beim Tippen an der richtigen Stelle.
- Ein neu geöffnetes PDF startet mit der Hand. Zum Ändern „PDF bearbeiten“ wählen.
- Rahmen um Links lassen sich ausblenden, auch wenn sie in der Datei stehen.
- Dauert das Speichern beim Schließen lange, kannst du weiterarbeiten statt zu warten.
- Linux: Die Ansicht mit der mittleren Maustaste zu verschieben, fügt keinen markierten Text mehr ein.
- Android: Im Querformat sind alle Werkzeuge erreichbar. Suche und Knöpfe sind größer, Kommentare gut lesbar, und die Leisten oben und unten haben die Farbe der App.

### English

- berg:work PDF is now available in German too.
- Pages can be moved straight to a page number you type. This is instant in long PDFs too.
- After Ctrl+S the text field stays open, so you can go on typing. Ctrl+Z then takes back the last formatting too.
- On slow computers, a new line is in the right place while you type.
- A newly opened PDF starts with the hand. Choose “Edit PDF” to change it.
- Borders around links can be hidden, even when they are part of the file.
- If saving takes long while closing, you can keep working instead of waiting.
- Linux: moving the view with the middle mouse button no longer pastes marked text.
- Android: all tools can be reached in landscape. Search and buttons are larger, comments are easy to read, and the bars at the top and bottom have the colour of the app.

## 0.1.5 – 2026-12-29

### Deutsch

- Linux: Wer schnell tippt und sofort danebenklickt, verliert keine Buchstaben mehr.
- Öffnet man eine zweite PDF, während man noch in ein Textfeld schreibt, bleibt der getippte Text erhalten.
- Strg+S während des Speicherns wird nicht mehr übergangen: Die letzte Änderung wird danach mitgespeichert.
- Fehlt ein Zeichen in allen Schriften, nennt die Meldung berg:work PDF.

### English

- Linux: typing fast and clicking beside the text at once no longer loses letters.
- Opening a second PDF while still typing in a text field keeps the typed text.
- Ctrl+S while a save runs is no longer skipped: the last change is saved right after it.
- When no font has a character, the message names berg:work PDF.

## 0.1.4 – 2026-12-28

### Deutsch

- Windows: Große PDFs lassen sich wieder speichern. Ab etwa 100 MB blieb die App bei „Saving…“ stehen, die Datei blieb unverändert.
- Große Dateien brauchen beim Öffnen und Speichern weniger Arbeitsspeicher.
- Klappt das Speichern nicht, nennt die App die Datei und den Grund. Das Dokument bleibt als geändert markiert.
- Strg+S direkt nach Ausschneiden oder Einfügen speichert beides mit, auch wenn der Rechner stark ausgelastet ist.
- Wer während des Speicherns weiterarbeitet, bekommt keine falsche Meldung mehr, die Datei sei außerhalb geändert worden.
- Nach dem Wiederherstellen und „Undo“ stehen Anmerkungen aus der Datei weiter in der Ebenenliste.
- PDFs über 256 MB lassen sich nur ansehen. Die App sagt das jetzt und bietet nicht mehr an, Änderungen zu verwerfen, die es nicht gibt.

### English

- Windows: large PDFs can be saved again. From about 100 MB on, the app stayed at “Saving…” and the file was left unchanged.
- Large files take less memory when they are opened and saved.
- If a save fails, the app names the file and the reason. The document stays marked as changed.
- Ctrl+S right after Cut or Paste saves both, also on a busy computer.
- Working on while a file is saved no longer brings up a false notice that it was changed outside the app.
- After a restore and Undo, marks from the file stay in the list of layers.
- PDFs above 256 MB can only be viewed. The app now says so and no longer offers to discard changes that do not exist.

## 0.1.3 – 2026-12-27

### Deutsch

- Nach einem langsamen Start kommen die Dokumente der letzten Sitzung zurück; kann die App gerade nicht sichern, sagt sie es.
- Eine Datei ist nach dem Update nur noch einmal offen, ungespeicherte Änderungen liegen vorn.
- Eingefügte Seiten aus einer anderen Datei sind immer in der gespeicherten Datei, auch nach vorherigem Löschen oder Verschieben. Löschen, Drehen und Verschieben treffen immer die gewählte Seite.
- Eine gelöschte Anmerkung und danach eine gelöschte Seite lassen sich beide zurückholen, ohne dass das Dokument gesperrt wird.
- Vor dem Speichern eines geschwärzten PDFs nennt die App Anhänge und Eigenschaften, die noch in der Datei stecken, und lässt sie auf Wunsch weg.
- Schwärzen erfasst jetzt auch Textfelder, Formen, ausgefüllte Formulare und Scans, die Suche findet auch getrennte Wörter. Namen in Ebenen, Links und Seitenbeschriftungen prüfst du bitte selbst.
- Mit einer älteren Version geschwärzte Dateien bitte aus dem Original neu schwärzen.
- Beim Speichern eines kennwortgeschützten PDFs fragt die App, ob die Kopie geschützt bleiben soll.
- Nach „Mit Passwort schützen“ lässt sich die Datei wieder normal speichern. Scheitert ein Export, sagt es die App.
- Textfelder sehen beim Weiterschreiben schon so aus wie danach. Kopien behalten Fett, Farbe und Größe einzelner Wörter.
- Auf duplizierten Seiten lassen sich Formen, Kommentare und Maße unabhängig ändern. Nach dem Zuschneiden sitzen Rahmen und Klickflächen richtig.
- Beim Zuschneiden steht jetzt dabei, dass der Rand nur ausgeblendet ist; „Redact“ entfernt ihn endgültig.
- Neu: Suchen und Ersetzen mit Strg+H, einzeln oder alle auf einmal. Was nicht ersetzt werden kann, steht mit Grund in einer Liste.
- Neu: Bilder ersetzen. Das neue Bild wird ganz in den alten Rahmen eingepasst und nicht verzerrt.
- Neu: Bilder zuschneiden. Der abgeschnittene Teil bleibt in der Datei, bis du „Delete cropped areas“ wählst.
- Gelöschte und ersetzte Bilder stecken nicht mehr unsichtbar in der gespeicherten Datei.
- Neu: Text direkt in Rechtecke und andere Formen schreiben.
- Textfelder in eigener Schrift lassen sich kopieren und in andere Dokumente einfügen.
- Fett, Kursiv und eine neue Schrift wirken auf das markierte Wort. Getippte Umlaute und ß bleiben auch bei PDFs mit ungewöhnlichen Schriften sichtbar.
- Neu: Maßketten. „Done“ in der Leiste oder ein Doppeltipp beendet sie, jedes Maß behält seinen eigenen Maßstab, und ein gewähltes Maß lässt sich an seiner Mitte verschieben.
- Formulare speichern den zuletzt eingegebenen Wert. Bei Kommentaren bleiben Antworten und Status bei „Undo“ und beim Wechsel zwischen Dokumenten erhalten.
- „Undo“: Lässt sich ein Schritt nicht zurücknehmen, nennt die App ihn, und die übrigen Schritte gehen weiter.
- Die Suche ersetzt den alten Begriff beim Tippen. Tastenkürzel gehen nach dem Drucken weiter.
- „Ende“ und „Pos1“ zeigen das Ende der letzten und den Anfang der ersten Seite, statt leerem Hintergrund. „Bild auf“ und „Bild ab“ halten dort ebenfalls an.
- Entf und F2 treffen immer das zuletzt angeklickte Objekt, auch solange eine Seite noch lädt.
- Neue dunkle Darstellung „Graphit“.
- Neue Schrift für „berg:work“ und ein neues Zeichen für PDF, auch in der Taskleiste.
- Linux: Drucken geht jetzt. Gedruckt werden Seitenbilder mit 150 dpi, höchstens 300 Seiten auf einmal; für scharfen Druck die PDF speichern und in einem anderen Programm drucken.
- Linux: Einfügen bei leerer Zwischenablage beendet die App nicht mehr.
- Linux: Bilder aus der Zwischenablage lassen sich einfügen.
- Linux: Datei-Dialoge schlagen den eigenen Ordner vor.
- Scheitert ein Update, kommt PDF in der alten Version zurück und sagt es.
- „Save as“ überschreibt keine Datei mehr, die gerade geöffnet ist.
- Windows: Speichern geht auch auf Netzlaufwerken, auf denen man Dateien nur ändern darf.
- Windows: Updates bleiben nicht mehr stehen, wenn ein anderes Programm die alte Datei kurz festhält.
- Android-App: Mehrere geteilte Dateien und eine gleich danach geöffnete kommen zuverlässig an. Beim Speichern prüft die App die geschriebene Datei und sagt es, wenn sie das nicht bestätigen kann.

### English

- After a slow start, the documents of your last session come back; if the app cannot save right now, it tells you.
- After an update a file is open only once, with unsaved changes in front.
- Pages inserted from another file are always in the saved file, even after deleting or moving pages first. Delete, rotate and move always hit the chosen page.
- A deleted annotation and a page deleted after it can both be brought back, without the document getting locked.
- Before saving a redacted PDF, the app names attachments and properties still in the file and leaves them out if you wish.
- Redaction now also covers text boxes, shapes, filled-in forms and scans, and the search finds hyphenated words. Please check names in layers, links and page labels yourself.
- Please redact files that were redacted with an older version again, from the original.
- When saving a password-protected PDF, the app asks whether the copy should stay protected.
- After “Protect with password” the file can be saved normally again. If an export fails, the app says so.
- Text boxes look the same while you type as they do afterwards. Copies keep bold, color and size of single words.
- On duplicated pages, shapes, comments and measurements can be changed on their own. After cropping, frames and click areas sit where they should.
- When cropping, the app now says that the margin is only hidden; “Redact” removes it for good.
- New: find and replace with Ctrl+H, one by one or all at once. Anything that cannot be replaced is listed with the reason.
- New: replace pictures. The new picture is fitted into the old frame as a whole and is not stretched.
- New: crop pictures. The part you cut off stays in the file until you choose “Delete cropped areas”.
- Deleted and replaced pictures no longer stay hidden in the saved file.
- New: write text directly in rectangles and other shapes.
- Text boxes in your own font can be copied and pasted into other documents.
- Bold, italic and a new font apply to the marked word. Typed umlauts and ß stay visible, even in PDFs with unusual fonts.
- New: dimension chains. “Done” in the bar or a double tap finishes them, each measurement keeps its own scale, and a chosen measurement can be moved by its middle.
- Forms save the last value entered. Comment replies and status are kept on Undo and when switching documents.
- Undo: if a step cannot be undone, the app names it, and the other steps go on.
- Search replaces the previous term as you type. Keyboard shortcuts keep working after printing.
- End and Home show the end of the last page and the start of the first, not an empty background. Page Up and Page Down stop there, too.
- Delete and F2 always act on the object clicked last, even while a page is still loading.
- New dark look “Graphite”.
- New lettering for “berg:work” and a new mark for PDF, in the taskbar too.
- Linux: printing works now. It sends page images at 150 dpi, at most 300 pages at a time; for sharp prints, save the PDF and print it from another program.
- Linux: pasting with an empty clipboard no longer closes the app.
- Linux: pictures can be pasted from the clipboard.
- Linux: file dialogs suggest your own folder.
- If an update fails, PDF comes back in the previous version and says so.
- “Save as” no longer overwrites a file that is currently open.
- Windows: saving also works on network drives where you may only change files.
- Windows: updates no longer stall when another program briefly holds the old file.
- Android app: several shared files and one opened right after arrive reliably. When saving, the app checks the written file and tells you if it cannot confirm it.

## 0.1.2 – 2026-12-22

### Deutsch

- „KI-Assistent verbinden“ im Menü: Claude Code, Codex, Claude Desktop oder VS Code arbeiten mit berg:work PDF auf diesem Rechner, ohne Server.
- Für Agenten auch über die Befehlszeile: `--mcp-install`, `--mcp-status`, `--mcp-uninstall`.
- Fehlerbericht und Rückmeldungen aus Agentenprüfungen verbessert.
- Der Windows-Installer spricht Deutsch, wenn Windows auf Deutsch eingestellt ist, sonst Englisch.
- Android-App: Nach „Fertig“ beim Schreiben steht die Seite wieder wie vorher. Ein Tipp ins Formularfeld setzt den Cursor wieder unter den Finger. „Rückgängig“ und „Speichern“ bleiben erreichbar. Größere Schrift in den Android-Einstellungen startet die App nicht mehr neu.

### English

- "Connect AI assistant" in the menu: Claude Code, Codex, Claude Desktop or VS Code work with berg:work PDF on this computer, without a server.
- For agents on the command line too: `--mcp-install`, `--mcp-status`, `--mcp-uninstall`.
- Bug report and findings from agent checks improved.
- The Windows installer speaks German when Windows is set to German, English otherwise.
- Android app: after "Done" while writing, the page is back where it was. A tap into a form field puts the cursor under the finger again. "Undo" and "Save" stay in reach. A larger font in the Android settings no longer restarts the app.

## 0.1.1 – 2026-12-21

### Deutsch

- Erste Testversion mit Updates aus der App: Ist eine neue Version geladen, steht oben „Update bereit – neu starten“.
- Installer für Windows (je Benutzer, ohne Adminrechte) und Linux (AppImage, .deb), mit Lizenz-Kurzfassung.

### English

- First test version with updates from inside the app: once a new version is downloaded, the title bar shows
  "Update ready – restart".
- Installers for Windows (per user, no admin rights) and Linux (AppImage, .deb), with a short licence summary.
