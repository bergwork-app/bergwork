# Änderungen – berg:work Projects (Desktop-App)

Versionshinweise für das Update-Fenster der App. Je Version ein Abschnitt `## <Version> – <Datum>` mit `### Deutsch`
und `### English` (Zeilen mit `- ` werden Aufzählungspunkte). `scripts/release.mjs` übernimmt den Abschnitt der
gebauten Version in `latest.json` und bricht ab, wenn er fehlt. Ablauf: docs/RELEASE.md.

## 0.1.109 – 2027-01-01

### Deutsch

- Erste Version für den Mac, für Intel und Apple-Chips.
- Die Sprachwahl bleibt auch beim sofortigen Neuladen erhalten.
- Beim ersten Abgleich erscheinen Projekte schon vor den Mails und lassen sich einzeln auswählen.
- Der Hinweis zur fehlenden Verbindung verschwindet, sobald Microsoft 365 wieder antwortet.
- Fehlerberichte schwärzen mehr Namen, Pfade und Zugangsdaten.

### English

- First version for the Mac, for Intel and Apple chips.
- Your language choice is saved even if you reload immediately.
- During the first sync, projects appear before mail and can be selected as they load.
- The connection warning clears as soon as Microsoft 365 responds again.
- Error reports hide more names, paths and credentials.

## 0.1.108 – 2026-12-31

### Deutsch

- Erste Version für den Mac, für Intel und Apple-Chips.
- Die Sprachwahl bleibt auch beim sofortigen Neuladen erhalten.
- Beim ersten Abgleich erscheinen Projekte schon vor den Mails und lassen sich einzeln auswählen.
- Der Hinweis zur fehlenden Verbindung verschwindet, sobald Microsoft 365 wieder antwortet.
- Große DWG-Vorschauen brauchen unter Windows weniger Arbeitsspeicher.
- Bei langsamer Festplatte können Versand und Abgleich früher weiterlaufen.
- Fehlerberichte schwärzen mehr Namen, Pfade und Zugangsdaten.

### English

- First version for the Mac, for Intel and Apple chips.
- Your language choice is saved even if you reload immediately.
- During the first sync, projects appear before mail and can be selected as they load.
- The connection warning clears as soon as Microsoft 365 responds again.
- Large DWG previews use less memory on Windows.
- Sending and syncing can resume sooner on slow disks.
- Error reports hide more names, paths and credentials.

## 0.1.107 – 2026-12-29

### Deutsch

- Auf Android landen Dateien, Anhänge und Protokolle unter „Downloads“. Du kannst sie gleich öffnen oder teilen.
- Projekte, Dateien und andere Listen zeigen beim Laden den Fortschritt, sobald er bekannt ist. Bei Lesefehlern kannst du es direkt dort erneut versuchen.
- Am Handy bleibt beim Zurückgehen die Scrollstelle erhalten. Der nächste Tipp öffnet den Ordner.
- Termine: An Gäste geht nur, was du genau so bestätigt hast. Ändert sich etwas oder startet die App neu, fragt sie noch einmal.
- Termine: Schließt du die Frage beim Absagen, Zusagen oder Ausladen, bleibt der Termin, wie er war.
- Rückgängig: Eine zurückgenommene Zusage, Absage oder Löschung geht nicht mehr hinaus, auch nicht nach Arbeit ohne Netz.
- Dateien: Gelöschtes verschwindet online erst nach zehn Sekunden. Holst du es vorher zurück, bleibt es dort unberührt.
- Dateien: Änderungen von Kollegen bleiben erhalten, wenn du gleichzeitig eine Datei bearbeitest, umbenennst oder ihren Ordner löschst.
- Projekte: Benennen zwei gleichzeitig um, geht kein Name mehr still verloren. Die Zuordnung eines Termins bleibt, wenn du das Löschen zurücknimmst.
- Konto wechseln: Wartende Änderungen, Einstellungen und Chat-Entwürfe bleiben bei dem Konto, zu dem sie gehören.
- Abmelden: Auch nach mehrmaligem Abmelden kommt beim Wiederherstellen alles zurück, was noch nicht übertragen war.
- Dateien: Große Dateien brauchen unter Windows viel weniger Arbeitsspeicher, die App bleibt dabei flüssig.
- Kalender von Kollegen, die du nur lesen darfst, lassen sich nicht mehr versehentlich ändern.

### English

- On Android, files, attachments and logs go to Downloads. You can open or share them right away.
- Projects, files and other lists show progress when available. If loading fails, you can retry in the list.
- On your phone, going back keeps your scroll position. Tap the next folder to open it.
- Events: guests only get exactly what you confirmed. If something changes or the app restarts, it asks again.
- Events: if you close the question when cancelling, accepting or removing a guest, the event stays as it was.
- Undo: an answer, cancellation or deletion you took back no longer goes out, not even after working offline.
- Files: deleted files disappear online only after ten seconds. If you restore them before that, they stay untouched there.
- Files: changes by colleagues are kept when you edit or rename a file or delete its folder at the same time.
- Projects: when two people rename at once, no name is lost silently. An event keeps its project if you undo the deletion.
- Switching accounts: waiting changes, settings and chat drafts stay with the account they belong to.
- Signing out: even after signing out several times, restoring brings back everything that was not yet transferred.
- Files: large files need far less memory on Windows, and the app stays responsive.
- Calendars of colleagues that you can only read can no longer be changed by accident.

## 0.1.106 – 2026-12-27

### Deutsch

- Mail: Antworten gehen an die Antwortadresse, wenn der Absender eine angegeben hat, zum Beispiel bei Kontaktformularen.
- Mail: Eine ganz eingetippte Adresse bleibt, wie sie ist. Bisher konnte ein ähnlicher Kontakt sie ersetzen.
- Mail: Zwei aus Excel kopierte Adressen werden zwei Empfänger. Bisher ging die Mail nur an einen, angezeigt war der andere.
- Mail: Strg+Enter sendet auch an den Empfänger, der gerade eingetippt wird.
- Dateien: In sehr großen Ordnern öffnet die Schnellansicht immer die angeklickte Datei. Bisher konnte es eine andere sein.
- Projects trägt überall wieder sein eigenes Zeichen: in der App, im Installer und in den kurzen Filmen im Rundgang.

### English

- Mail: replies go to the reply address if the sender has set one, for example with contact forms.
- Mail: an address typed in full stays as it is. Before, a similar contact could replace it.
- Mail: two addresses copied from Excel become two recipients. Before, the mail went to only one while the other was shown.
- Mail: Ctrl+Enter also sends to the recipient you are still typing.
- Files: in very large folders, “Quick look” always opens the file you clicked. Before, it could be a different one.
- Projects shows its own mark everywhere again: in the app, in the installer and in the short tour clips.

## 0.1.105 – 2026-12-27

### Deutsch

- „Nur für mich“ gilt bei neuen Projektmails jetzt auch nach dem Senden. War das Teilen von Projektmails eingeschaltet,
  konnten sie bisher trotzdem beim Projektteam landen. Bitte die App auf allen eigenen Geräten aktualisieren.
- „Mailanhänge ablegen“ lässt Mails aus, die nur für dich sind. Teilst du sie später, werden die Anhänge nachgeholt.
- Geht eine Mail nicht hinaus, steht sie in den Benachrichtigungen, bis sie gesendet, gelöscht oder abgehakt ist.
- Arbeiten mehrere gleichzeitig an einer Aufgabe, einem Termin, einem Kontakt oder den Kategorien einer Mail, bleibt
  erhalten, was die anderen geändert haben. Niemand wird mehr versehentlich ausgetragen oder ausgeladen.
- Strg Z nimmt dabei nur die eigene Änderung zurück.
- Kontakte: Handy- und Privatnummern bleiben in Outlook, was sie sind. Ändern zwei dasselbe Feld, gilt Outlook, und die
  eigene Eingabe lässt sich noch kopieren.
- Entwürfe: In Outlook ergänzte Anhänge und Empfänger bleiben erhalten. Hat sich ein Entwurf dort geändert, geht er erst
  hinaus, wenn du ihn angesehen hast.
- Termine: Hat ein Kollege inzwischen Gäste eingeladen, fragt berg:work Projects vor dem Senden nach. Einzelne Termine einer
  Serie werden nicht mehr versehentlich neu angelegt. Bricht die Verbindung ab, geht keine Einladung doppelt hinaus.
- Teams-Besprechungen behalten ihren Beitrittslink. Ihre Beschreibung lässt sich nur noch in Outlook ändern.
- Papierkorb leeren löscht keine Mails mehr, die inzwischen zurückgeholt wurden.
- Dateien: Umbenennen und Verschieben machen Änderungen von Kollegen nicht mehr rückgängig. „Ersetzen“ überschreibt keine
  neuere Fassung. Gleichnamige Mailanhänge werden beide abgelegt.
- Dateien: Verschieben in ein anderes Projekt kommt an. Geht zwischen zwei Ablagen nur Kopieren, sagt die App es, und die
  Datei bleibt, wo sie ist. Bisher konnte sie dabei im Papierkorb landen.
- Dateien: Holst du eine gelöschte Datei zurück, die online schon gelöscht ist, sagt die App es. Sie liegt dann im Papierkorb
  von Microsoft 365. Kopien nie geöffneter Dateien sind nicht mehr leer. Umbenennen während des Hochladens bleibt erhalten.
- Kalender: „Ganze Serie“ ändert Uhrzeit, Dauer und „Ganztägig“ für alle Termine, frühere bleiben stehen. Einzeln geänderte
  Termine werden dabei zurückgesetzt, die App fragt vorher.
- Kalender: Serien mit fester Anzahl enden nicht mehr nach gut zwei Jahren. Ganztägige Serien bleiben über die Zeitumstellung
  richtig. Erinnerung „Keine“ schaltet sie auch in Outlook aus.
- Aufgaben: Anhänge bleiben beim Kopieren, Duplizieren und Wiederholen erhalten. Bei Checklisten gibt es keine falschen
  Konflikte mehr.
- Aufgaben mit Dateien aus Microsoft To Do werden beim Ausschneiden in ein anderes Projekt kopiert, das Original bleibt.
- Mail: Der Absender eines gespeicherten Entwurfs lässt sich wechseln, die Mail geht dann von dort hinaus.
- Mail: Leere Anhänge gehen mit hinaus, und reine Formatierungen kommen im Entwurf in Outlook an.
- Kalender von Kollegen, die nur zum Lesen freigegeben sind, lassen sich nicht mehr versehentlich ändern.
- Planner: Inzwischen geänderte Aufgaben werden nicht mehr ohne Hinweis gelöscht.
- Ein Update startet erst, wenn alles gespeichert ist.
- Netzlaufwerk: Ein umbenannter oder gelöschter Projektordner entsteht beim Start nicht mehr leer neu.
- Mit subst eingehängte Laufwerke werden nicht mehr mit ihrem Ziel verwechselt.
- Sehr große Ordner: Der erste Klick zählt, Strg A zeigt die ganze Auswahl, und die Pfeiltasten wählen die nächste Zeile.
- Mail: „Ältere Mails laden“ gibt es auch in „Alle Mails“, in den Projektmails und im Verlauf. Warnzeichen,
  „Trotzdem zählen“ und die Suche in älteren Mails stehen jetzt auch im Verlauf.
- Handy: Neue Mail, Wischen und Mehrfachauswahl gehen auch im Verlauf.
- Eine Mail zuordnen und ihre Anhänge ablegen lässt sich mit einem Strg Z zurücknehmen.
- Linux: Einfügen bei leerer Zwischenablage beendet die App nicht mehr.
- Windows: Das Update wartet, wenn ein anderes Programm gerade eine Datei der App benutzt.
- Haken in angekreuzten Kästchen sind wieder zu sehen.
- Neuer dunkler Modus in Graphit.
- Neues Logo und neue Schrift für berg:work.
- Beispieldaten und Rundgang zeigen jetzt ein allgemeines Büro.

### English

- “Only for me” now also applies to new project emails after they are sent. If sharing project emails was turned on, they
  could still reach the project team before. Please update the app on all your devices.
- “File email attachments” skips emails that are only for you. If you share them later, the attachments are filed then.
- If an email does not go out, it stays in the notifications until it is sent, deleted or ticked off.
- When several people work on the same task, event, contact or email categories, everyone’s changes are kept. Nobody is
  removed or uninvited by accident any more.
- Ctrl Z only takes back your own change.
- Contacts: mobile and home numbers stay what they are in Outlook. If two people change the same field, Outlook wins and
  you can still copy what you entered.
- Drafts: attachments and recipients added in Outlook are kept. If a draft was changed there, it only goes out after you
  have looked at it.
- Events: if a colleague has invited guests in the meantime, berg:work Projects asks before sending. Single events of a
  series are no longer created again by accident. If the connection drops, no invitation goes out twice.
- Teams meetings keep their join link. Their description can only be changed in Outlook.
- Emptying the recycle bin no longer deletes emails that were restored in the meantime.
- Files: renaming and moving no longer undo changes made by colleagues. “Replace” does not overwrite a newer version. Email
  attachments with the same name are both filed.
- Files: moving to another project arrives there. If only copying works between two storages, the app says so and the file
  stays where it is. Before, it could end up in the recycle bin.
- Files: if you restore a file that is already deleted online, the app says so. It is then in the Microsoft 365 recycle bin.
  Copies of files you never opened are no longer empty. Renaming during an upload is kept.
- Calendar: “Whole series” changes time, length and “All day” for all events, earlier ones stay. Events changed individually
  are reset, the app asks first.
- Calendar: series with a fixed number of events no longer end after about two years. All-day series stay correct when the
  clocks change. Reminder “None” also turns it off in Outlook.
- Tasks: attachments are kept when copying, duplicating and repeating. Checklists no longer cause false conflicts.
- Tasks with files from Microsoft To Do are copied when you cut them into another project, the original stays.
- Mail: you can change the sender of a saved draft, the email then goes out from there.
- Mail: empty attachments are sent along, and formatting changes reach the draft in Outlook.
- Colleagues’ calendars that are shared read-only can no longer be changed by accident.
- Planner: tasks changed in the meantime are no longer deleted without notice.
- An update only starts once everything is saved.
- Network drive: a renamed or deleted project folder is no longer created again empty at start.
- Drives connected with subst are no longer mixed up with their target.
- Very large folders: the first click counts, Ctrl A shows the whole selection, and the arrow keys select the next row.
- Mail: “Load older emails” is also available in “All emails”, in project emails and in the conversation view. Warning
  signs, “Count anyway” and the search in older emails are now in the conversation view too.
- Phone: new email, swiping and multiple selection also work in the conversation view.
- Assigning an email and filing its attachments can be undone with one Ctrl Z.
- Linux: pasting with an empty clipboard no longer closes the app.
- Windows: the update waits when another program is using one of the app’s files.
- Check marks in ticked boxes are visible again.
- New dark mode in graphite.
- New berg:work logo and lettering.
- Sample data and tour now show a general office.

## 0.1.103 – 2026-12-23

### Deutsch

- Linux: Nach einem Update startet die App verlässlich wieder. Beim Update auf diese Version kann sie noch einmal
  geschlossen bleiben, dann bitte von Hand starten.
- Nach dem Zurückgehen auf eine frühere Version bleibt ein von Hand gesuchtes Update angeboten.
- Die Beispieldaten enthalten nur noch erfundene Adressen und reservierte Telefonnummern.

### English

- Linux: the app reliably starts again after an update. When updating to this version it may stay closed once more; please
  start it by hand in that case.
- After going back to an earlier version, an update you searched for yourself stays available.
- The sample data now contains only made-up addresses and reserved phone numbers.

## 0.1.102 – 2026-12-22

### Deutsch

- Endet die App unerwartet, gehen Mails, Teams-Nachrichten und Einladungen danach nicht mehr doppelt hinaus. Lässt sich
  nicht klären, ob etwas schon gesendet wurde, fragt berg:work Projects nach.
- Nicht gesendete Teams-Nachrichten gehen nach einem Neustart nicht mehr von selbst hinaus.
- Nach dem Wiederherstellen einer Sicherung fragen Automationen, bevor sie für frühere Ereignisse noch einmal Nachrichten
  verschicken.
- Android: Die App bleibt beim Start nicht mehr hängen, wenn sich das System im Hintergrund ändert. Erledigte Änderungen
  werden danach nicht ein zweites Mal übertragen.
- Handy: Hinweise mit zwei Knöpfen sind wieder ganz lesbar.
- Die Kürzel mehrerer Personen stehen mit Abstand nebeneinander.

### English

- If the app ends unexpectedly, emails, Teams messages and invitations no longer go out twice afterwards. If it can’t tell
  whether something was already sent, berg:work Projects asks.
- Unsent Teams messages no longer go out by themselves after a restart.
- After restoring a backup, automations ask before sending messages again for earlier events.
- Android: the app no longer freezes at start when the system changes in the background. Completed changes are not
  transferred a second time afterwards.
- Phone: notices with two buttons are fully readable again.
- The initials of several people are shown with space between them.

## 0.1.101 – 2026-12-22

### Deutsch

- Menüeinträge reagieren am Touchscreen auch auf einen längeren Fingertipp.
- Ist ein selbst gewählter Ordner gelöscht oder sein Laufwerk nicht da, zeigt der Überblick es an und bietet den
  passenden Ausweg.
- Ein gelöschter, selbst zugeordneter Projektordner wird beim Start nicht mehr leer neu angelegt.

### English

- On a touchscreen, menu entries also respond to a longer press.
- If a folder you chose yourself was deleted or its drive is not connected, the overview says so and offers the right
  way out.
- A deleted project folder that you had assigned yourself is no longer created again empty at start.

## 0.1.100 – 2026-12-22

### Deutsch

- Fenster und Ansichten erscheinen verlässlich, auch bei laufender Stempeluhr und auf langsamen Rechnern. Lässt sich ein
  Teil nicht laden, kommt ein Hinweis mit „Neu laden“ statt eines Fehlerbilds über der ganzen App.
- Kommt eine Rückfrage eines KI-Assistenten, während du tippst, nimmt sie deine Eingaben nicht mehr an.
- Die Projektübersicht zeichnet sich beim Einlesen von Ablagen nicht mehr ständig neu.
- Hängt OneDrive einen Ordner kurz nacheinander zweimal um, folgt die selbst gewählte Ablage jetzt dem neuen Ort.
- Android: Status- und Navigationsleiste behalten ihre Farbe (seit 0.1.99). Die App baut sich bei geänderter Schrift-
  oder Anzeigegröße nicht mehr neu auf.

### English

- Windows and views appear reliably, even while the time clock is running and on slow computers. If a part cannot be
  loaded, a notice with “Reload” appears instead of an error covering the whole app.
- If a question from an AI assistant appears while you are typing, it no longer takes your input.
- The project overview no longer redraws constantly while storage locations are being read.
- If OneDrive moves a folder twice in quick succession, a storage location you chose yourself now follows to the new
  place.
- Android: the status and navigation bars keep their colour (since 0.1.99). The app no longer rebuilds itself when the
  font size or display size changes.

## 0.1.99 – 2026-12-22

### Deutsch

- KI-Assistent verbinden: Die Schnittstelle bleibt beim Verbinden an, schon verbundene Assistenten verlieren ihre
  Verbindung nicht. „Verbunden“ steht nur noch da, wenn die Schnittstelle wirklich antwortet. Das behebt den Fehler aus
  0.1.97 und 0.1.98.
- Neu: Codex, Claude Code, Claude Desktop und VS Code lassen sich auch über die Befehlszeile eintragen
  (`--mcp-install`), zum Beispiel vom Assistenten selbst. berg:work Projects fragt dann einmal nach. Dazu gibt es
  `--mcp-status` und `--mcp-uninstall`.
- Vor dem Eintragen gesicherte Einstellungen eines Assistenten werden nicht mehr überschrieben. Ein eigener
  Einstellungsordner von Claude Code (`CLAUDE_CONFIG_DIR`) wird beachtet.
- Anmeldung: Fehlt noch die Freigabe der IT, zeigt die App verlässlich die passende Seite.

### English

- Connect AI assistant: the interface stays on while connecting, and assistants already connected keep their
  connection. “Connected” is shown only when the interface really answers. This fixes the error in 0.1.97 and 0.1.98.
- New: Codex, Claude Code, Claude Desktop and VS Code can also be connected from the command line (`--mcp-install`), for
  example by the assistant itself. berg:work Projects then asks once. There are also `--mcp-status` and
  `--mcp-uninstall`.
- An assistant’s settings that were backed up before connecting are no longer overwritten. A separate settings folder of
  Claude Code (`CLAUDE_CONFIG_DIR`) is respected.
- Sign-in: if your IT has not granted access yet, the app reliably shows the matching page.

## 0.1.98 – 2026-12-22

### Deutsch

- Die Initialen aller Personen stehen jetzt im selben gedeckten Grau statt in einer eigenen Farbe je Person.
- Auf den Tipp-Karten ist „Verstanden“ im hellen und im dunklen Design gut lesbar.
- KI-Assistent verbinden (seit 0.1.97 enthalten): Unter „Meine Einstellungen“ › „Verbindungen“ verbindet berg:work
  Projects Claude Code, Codex, Claude Desktop und VS Code mit einem Klick und trennt sie ebenso wieder. Das Fenster zeigt
  vorher, was geschrieben wird; das Zugangstoken liegt im Schlüsselbund, nicht in einer Datei.

### English

- Everyone’s initials now use the same muted grey instead of a colour per person.
- On the tip cards, “Got it” is easy to read in the light and the dark design.
- Connect AI assistant (included since 0.1.97): under “My settings” › “Connections”, berg:work Projects connects Claude
  Code, Codex, Claude Desktop and VS Code with one click and disconnects them the same way. The window shows beforehand
  what is written; the access token is kept in the keychain, not in a file.

## 0.1.97 – 2026-12-21

### Deutsch

- Die neue Oberfläche „Tinte“ ist lesbarer: Text in echtem Schwarz bzw. Weiß, Emoji im dunklen Design mit Kontur,
  eigene Emoji für den Status, Zähler als Emoji-Ziffern, dazu ein neues Symbol für App und Installation.
- Beim Umbenennen eines Projektordners versucht berg:work es nach dem Freigeben kurz erneut, falls Windows den Ordner
  noch festhält; das Protokoll nennt die Wiederholungen.

### English

- The new “Ink” look is easier to read: text in true black or white, emoji with an outline in the dark design, own
  emoji for the status, counters as emoji digits, plus a new icon for the app and the installer.
- When renaming a project folder, berg:work retries briefly after releasing it if Windows still holds the folder; the
  log names the retries.

## 0.1.96 – 2026-12-21

### Deutsch

- Ein Projekt umbenennen benennt jetzt auch seinen Ordner auf dem PC zuverlässig um: berg:work gibt den Ordner selbst
  frei, und zieht OneDrive nach zwei Minuten nicht nach, benennt die App ihn selbst um – nur wenn es nachweislich
  derselbe Ordner ist. Ist der Ordner gerade in einem Programm geöffnet, sagt der Hinweis, in welchem.

### English

- Renaming a project now reliably renames its folder on the PC too: berg:work releases the folder itself, and if
  OneDrive does not follow within two minutes, the app renames it – only when it is provably the same folder. If the
  folder is open in a program, the notice says which one.

## 0.1.95 – 2026-12-21

### Deutsch

- Große Dateien (über 4 MB) und Anhänge in Chat und Kanälen kommen jetzt auch an, wenn Microsoft 365 die
  Upload-Sitzung ablehnt: berg:work lädt dann direkt hoch (bis 250 MB) und vermerkt den Grund im Protokoll.
- Dateien, die nur online liegen, lassen sich jetzt auch hinausziehen und mit Strg+C kopieren; statt „unerwarteter
  Fehler“ gibt es eine verständliche Meldung.
- Die Android-App startet wieder.

### English

- Large files (over 4 MB) and attachments in chat and channels now arrive even when Microsoft 365 refuses the upload
  session: berg:work then uploads directly (up to 250 MB) and notes the reason in the log.
- Files that are only online can now be dragged out and copied with Ctrl+C; instead of “unexpected error” there is a
  clear message.
- The Android app starts again.

## 0.1.94 – 2026-12-21

### Deutsch

- Antworten werden wieder zuverlässig ihren Mails zugeordnet.
- Abgleich mit dem Team robuster: Planner-Pläne kommen nach einem Neustart reihum dran, eine verweigerte Kalenderfreigabe
  wird seltener neu versucht, die Teams-Drosselung hält Planner nicht mehr auf, leere Dateien und abgebrochene Uploads
  laufen wieder durch.
- Büros mit älterer Freigabe sehen klar: „3 neue Funktionen brauchen einmal eure Freigabe“, die Knöpfe sind beim Namen
  genannt; der Hinweis passt jetzt dazu, ob es um eine erste oder eine ergänzende Freigabe geht.
- Protokoll-ZIP und Info-Datei zeigen die Zeiten in Ortszeit.
- Die Android-App lässt sich wieder bauen.

### English

- Replies are matched to their mails reliably again.
- Team sync is more robust: Planner plans take turns after a restart, a refused calendar permission is retried less
  often, Teams throttling no longer holds up Planner, empty files and broken uploads go through again.
- Offices with an older approval see clearly: “3 new features need your approval once”, with the buttons named; the
  notice now fits whether it is a first or an additional approval.
- The log ZIP and info file show times in local time.
- The Android app builds again.

## 0.1.93 – 2026-12-21

### Deutsch

- Ein neuer Ordner, den man in einer synchronisierten Ablage gleich umbenennt, kommt jetzt richtig in Microsoft 365 an.
  Ein dabei entstandener doppelter „Geisterordner“ wird beim ersten Start aufgeräumt.
- Neu im Kontomenü: „Für Firmen…“ und „Fehlerbericht erstellen…“ (ohne Namen und Pfade). Im Info-Dialog stehen
  „Lizenz und Rechtliches“ und die Firmenlizenz.
- Die Seite „Für deine IT“ nennt die Lizenz jetzt richtig.

### English

- A new folder renamed right away in a synced storage now reaches Microsoft 365 correctly. A duplicate “ghost folder”
  left by this is cleaned up on the first start.
- New in the account menu: “For enterprise…” and “Create bug report…” (without names and paths). The About dialog
  shows “License and legal” and the enterprise licence.
- The page “For your IT” now names the licence correctly.

## 0.1.92 – 2026-12-20

### Deutsch

- Jedes Projekt kann jetzt ein eigenes Emoji bekommen: im Projekt-Steckbrief auswählen, es erscheint dann in der
  Seitenleiste und im Projektkopf.
- Feinschliff am neuen Aussehen: graue Schrift bleibt auch beim Überfahren gut lesbar, das Datum im Chat verdeckt
  beim Scrollen keinen Text mehr.
- Einfachere Einrichtung: eine Liste aller Rechte und eine einzige Zustimmung. Fehlt nur noch die Freigabe der IT,
  zeigt das ein grauer Punkt am Profilbild; die neue Seite „Für deine IT“ erklärt, was zu tun ist. Wer selbst
  Administrator ist, kommt nach der Anmeldung direkt zur Freigabe.

### English

- Each project can now have its own emoji: pick it in the project card, and it shows in the sidebar and the project
  header.
- Polish for the new look: grey text stays readable on hover too, and the chat date no longer covers text while
  scrolling.
- Simpler setup: one list of all permissions and a single consent. If only your IT's approval is missing, a grey dot
  on your profile picture shows it, and the new page “For your IT” explains what to do. Administrators go straight to
  the approval after signing in.

## 0.1.91 – 2026-12-20

### Deutsch

- Neues, ruhigeres Aussehen „Tinte“: klare weiße bzw. tiefschwarze Flächen, Tinte statt Blau als Akzentfarbe, feinere
  Ecken und eine schmalere Titelleiste.
- Fehlt die Hauptablage auf diesem PC, kommt dazu nur noch ein Hinweis; einmal ausgeblendet, bleibt er aus, bis sich
  die Lage ändert.

### English

- New, calmer “Ink” look: clean white or deep black surfaces, ink instead of blue as the accent colour, finer corners
  and a slimmer title bar.
- If the main storage is missing on this PC, there is now only one notice about it; once hidden, it stays hidden until
  the situation changes.

## 0.1.90 – 2026-12-19

### Deutsch

- Ohne eingerichtetes Firmenteam lädt berg:work nicht mehr alle 15 Sekunden alles neu; das spart Anfragen und Akku.
- Nach „Liste leeren“ bleibt die Aktivitäten-Liste zu und öffnet sich nicht ungefragt wieder.

### English

- Without a company team set up, berg:work no longer reloads everything every 15 seconds; this saves requests and battery.
- After “Clear list” the activity list stays closed and no longer reopens by itself.

## 0.1.89 – 2026-12-19

### Deutsch

- Punktwolken, die nur online liegen, zeigen jetzt die Draufsicht: bis 100 MB von selbst, größere auf Knopfdruck mit
  Fortschritt und Abbrechen. Dateien aus OneDrive, die noch nicht auf dem PC liegen, werden dafür einmal geholt.

### English

- Point clouds that are only online now show the top view: up to 100 MB on their own, larger ones on request with
  progress and cancel. OneDrive files not yet on the PC are fetched once for this.

## 0.1.88 – 2026-12-19

### Deutsch

- Punktwolken im neueren LAS-1.4-Format (z. B. von aktuellen Scannern) öffnen schneller und sparsamer in der
  Draufsicht; auch sehr große Dateien bleiben bedienbar.

### English

- Point clouds in the newer LAS 1.4 format (e.g. from current scanners) open faster and use less memory in the top view;
  very large files stay usable too.

## 0.1.87 – 2026-12-19

### Deutsch

- „Nach Updates suchen …“ direkt nach dem Start zeigt jetzt immer ein Ergebnis: Läuft die Prüfung schon, wartet die Suche
  auf sie und öffnet dann den Update-Dialog bzw. meldet „ist aktuell“.

### English

- “Check for updates …” right after the start now always shows a result: if a check is already running, the search waits
  for it and then opens the update dialog or reports “up to date”.

## 0.1.86 – 2026-12-19

### Deutsch

- Ist ein Update bereit, rückt die Suche in der Titelleiste beiseite, statt vom Knopf „Update bereit“ überdeckt zu werden.
- Der Rückweg auf die vorige Fassung wird abgelehnt, wenn sie die heutigen Daten nicht lesen kann.
- „Update bereit“ steht auch im Kontomenü der Web-Fassung.

### English

- When an update is ready, the search in the title bar makes room instead of being covered by the “Update ready” button.
- Going back to the previous version is refused when that version cannot read today’s data.
- “Update ready” also appears in the account menu of the web version.

## 0.1.85 – 2026-12-19

### Deutsch

- Beim Zuweisen einer Aufgabe zeigt ein kleines Mail-Zeichen an jedem Kollegen, dass Planner ihm eine Mail schickt –
  ohne dass man mit der Maus darüberfahren muss, auch am Handy.

### English

- When assigning a task, a small mail sign next to each colleague shows that Planner will send them a mail – no need to
  hover, also on the phone.

## 0.1.84 – 2026-12-19

### Deutsch

- Untermenüs (z. B. „Zuweisen“, „Farbe“, „Kategorisieren“) öffnen sich zuverlässig mit einem Klick, auch am
  Touchscreen und mit der Tastatur; vorher konnte der Klick ein gerade geöffnetes Untermenü wieder schließen.

### English

- Submenus (such as “Assign”, “Colour”, “Categorise”) open reliably with one click, also on touchscreens and with the
  keyboard; before, the click could close a submenu that had just opened.

## 0.1.83 – 2026-12-19

### Deutsch

- Wird der OneDrive-Ordner umbenannt oder verschoben, findet berg:work die Ablage nach wenigen Sekunden wieder.
- Wurde ein Projektordner in Microsoft 365 gelöscht, bleibt das Projekt aktiv: Ein Hinweis bietet „Wiederherstellen“
  (Papierkorb in SharePoint), „Neu anlegen“ und „Archivieren“; nichts geht still verloren.
- Automationen: Einstellungen im Projekt wirken sofort; was darüber hinaus wirkt (anderes Projekt, Person, Ordner
  außerhalb), gilt erst nach der Freigabe.
- Aufgaben zuweisen schickt keine Planner-Mail ohne Rückfrage, auch nicht bei schnellem Wechsel.

### English

- When the OneDrive folder is renamed or moved, berg:work finds the storage within seconds.
- When a project folder was deleted in Microsoft 365, the project stays active: a hint offers “Restore” (SharePoint
  recycle bin), “Create again” and “Archive”; nothing is lost silently.
- Automations: settings inside the project apply at once; anything reaching further (another project, a person, a folder
  outside) applies only after approval.
- Assigning tasks never sends a Planner mail without asking, even when switching quickly.

## 0.1.82 – 2026-12-18

### Deutsch

- Wird der OneDrive-Ordner neu eingehängt (anderer Name oder Ort), findet berg:work die Ablage nach wenigen Sekunden
  wieder; der Überblick zeigt je Ablage, ob sie automatisch erkannt oder selbst gewählt ist. Nichts wird in Microsoft 365
  gelöscht.
- Fehlt ein Projektordner in Microsoft 365, meldet berg:work das nach spätestens 2 Minuten mit „Im Überblick zeigen“ und
  „Erneut versuchen“, statt still zu warten.

### English

- When the OneDrive folder is mounted again (new name or place), berg:work finds the storage within seconds; the
  overview shows for each storage whether it was detected automatically or chosen by hand. Nothing is deleted in
  Microsoft 365.
- When a project folder is missing in Microsoft 365, berg:work says so within 2 minutes, with “Show in overview” and
  “Try again”, instead of waiting silently.

## 0.1.81 – 2026-12-18

### Deutsch

- Der Überblick nennt bei dauerhaften Fehlern die Automation, die sie auslöst; ein Klick öffnet sie.

### English

- When errors keep coming, the overview names the automation behind them; one click opens it.

## 0.1.80 – 2026-12-18

### Deutsch

- Namen von Bibliotheken, Ordnern und Plänen stimmen jetzt immer, auch direkt nach dem Start; vorher konnte dort ein
  interner Platzhalter wie „common.projects“ stehen. Schon so gespeicherte Namen werden beim Start berichtigt.

### English

- Names of libraries, folders and plans are now always right, also right after the start; before, an internal
  placeholder such as “common.projects” could show there. Names already saved like that are corrected at the start.

## 0.1.79 – 2026-12-18

### Deutsch

- Neuer „Überblick“ im Kontomenü statt „Microsoft 365“ und „Ablagen“: Verbindung, Ablagen und Anfragen an einem Ort.
- Überblick › Team: wie die Ablagen bei den Kollegen synchronisiert sind (mit der Bibliothek „berg:work-Daten“).
- Neue Projekt- und Mailordner entstehen zuerst in Microsoft 365. Eine zweite Mail vom selben Absender am selben Tag
  landet im vorhandenen Ordner statt in einem neuen „(2)“. Der Überblick zeigt doppelte und verwaiste Ordner.

### English

- New “Overview” in the account menu instead of “Microsoft 365” and “Storage”: connection, storage and requests in one
  place.
- Overview › Team: how the storage is synced on your colleagues' devices (with the library “berg:work-Daten”).
- New project and mail folders are created in Microsoft 365 first. A second mail from the same sender on the same day
  goes into the existing folder instead of a new “(2)”. The overview shows duplicate and orphaned folders.

## 0.1.78 – 2026-12-18

### Deutsch

- Neue Ansicht „Ablagen“ im Kontomenü: sehen, wo Bergwork liest und was OneDrive synchronisiert, und es mit einem Klick
  umstellen.
- Bergwork legt keine Ordner mehr an Stellen an, die OneDrive nicht synchronisiert.
- Bergwork hält sich an die Wartezeiten von Microsoft und entlastet so die Verbindung.

### English

- New view “Storage” in the account menu: see where Bergwork reads and what OneDrive syncs, and change it with one
  click.
- Bergwork no longer creates folders in places that OneDrive does not sync.
- Bergwork keeps to Microsoft's waiting times and so takes load off the connection.

## 0.1.77 – 2026-12-17

### Deutsch

- Neue Übersicht „Microsoft 365“ im Kontomenü: wie Bergwork verbunden ist und welche Anfragen es stellt.
- Bergwork belegt über den Tag nicht mehr immer mehr Arbeitsspeicher.
- Ausführlicheres Diagnoseprotokoll, ohne Namen.

### English

- New overview “Microsoft 365” in the account menu: how Bergwork is connected and which requests it makes.
- Bergwork no longer takes up more and more memory over the day.
- More detailed diagnostic log, without names.

## 0.1.76 – 2026-12-17

### Deutsch

- Bergwork fragt Microsoft 365 deutlich seltener ab und pausiert nach einer Drosselung. Das entlastet auch die
  OneDrive-Synchronisierung auf dem Gerät.

### English

- Bergwork asks Microsoft 365 much less often and pauses after being throttled. This also takes load off the OneDrive
  sync on the device.

## 0.1.75 – 2026-12-08

### Deutsch

- Ist ein Unterordner in Microsoft 365 kurz gesperrt oder nicht erreichbar, verschwinden seine Dateien, Anhänge und
  Favoriten nicht mehr aus der App. Wird der Ordner wirklich gelöscht, ist er weiter gleich weg.

### English

- If a subfolder in Microsoft 365 is briefly locked or unreachable, its files, attachments and favorites no longer
  disappear from the app. A folder that is really deleted is still gone right away.

## 0.1.74 – 2026-12-08

### Deutsch

- Ein schmales Fenster am Computer behält die gewohnte Ansicht: Die Projektleiste wird zur Symbolleiste (Projektmenü per
  Rechtsklick), die Handy-Ansicht kommt erst bei sehr schmalem Fenster. Die Vorschau ist nach dem Schmalziehen wieder da.
- Öffnen und „Im Ordner zeigen“ werden mit ihrer Dauer im Protokoll vermerkt, damit sich ein Hänger nachvollziehen lässt.

### English

- A narrow window on a computer keeps the familiar view: the project sidebar becomes an icon bar (project menu by right
  click), the phone view only comes with a very narrow window. The preview is back after making the window narrow.
- Opening files and “Show in folder” are noted in the log with their duration, so a hang can be traced.

## 0.1.73 – 2026-12-06

### Deutsch

- Projektordner, die nur online in Microsoft 365 liegen (Ablage auf dem Gerät nicht synchronisiert), zeigen ihre Dateien
  jetzt gleich nach dem ersten Abgleich – vorher erst ein bis drei Minuten später mit dem nächsten Abgleich. Das betrifft
  vor allem die erste Anmeldung und neue Projekte.
- Wenn Microsoft 365 beim Abgleich bremst, verschwinden Dateien in Online-Projektordnern nicht mehr kurzzeitig aus der
  Liste; der Ordner wird beim nächsten Abgleich vollständig gelesen.
- Aktivitäten zeigen auf langsamer Leitung kein falsches Rot mehr; das Nachlesen der Dateien setzt nach einem Neustart
  fort.
- Mails lassen sich wieder zuverlässig in den Explorer ziehen, auch wenn gerade ein Abgleich beginnen würde.

### English

- Project folders that are only online in Microsoft 365 (storage not synced on this device) now show their files right
  after the first sync – before, only one to three minutes later with the next sync. This mainly affects the first
  sign-in and new projects.
- When Microsoft 365 slows down the sync, files in online project folders no longer briefly disappear from the list;
  the folder is read completely with the next sync.
- Activities no longer show a false red on a slow connection; reading the files continues after a restart.
- Dragging mails into Explorer works reliably again, even when a sync is about to start.

## 0.1.72 – 2026-12-04

### Deutsch

- Doppelklick auf eine Datei ohne Windows-Zuordnung (z. B. Punktwolken .laz): Sie öffnet jetzt in der eigenen
  Vollansicht von berg:work statt im Windows-Fenster „Wählen Sie eine App aus“.
- Große Anhänge: begrenzte Wiederholungen, kleinere Stücke auf langsamer Leitung, kein Doppel nach verlorener Antwort;
  kein endloses Hängen mehr. Geht es gar nicht, erscheint „… ließ sich nicht hochladen.“, und die Mail liegt wieder in
  den Entwürfen.
- Mail: Ein Zitat, das man direkt nach dem Öffnen aufklappt, bleibt offen und klappt nicht wieder zu.
- „Per Mail senden“ mit einer Projektdatei, die nur in OneDrive bzw. SharePoint liegt, schickt die Datei jetzt mit.
  Scheitert das Senden, verschwindet „Wird gesendet“, und ein Hinweis sagt, was los ist.

### English

- Double-clicking a file without a Windows association (e.g. .laz point clouds) now opens it in berg:work's own full
  view instead of the Windows window “Select an app”.
- Large attachments: limited retries, smaller pieces on a slow connection, no duplicate after a lost answer; no more
  endless hanging. If it does not work at all, “… could not be uploaded.” appears and the email goes back to drafts.
- Mail: a quote that you expand right after opening stays open and no longer folds shut.
- “Send by email” with a project file that is only in OneDrive or SharePoint now sends the file. If sending fails,
  “Sending” disappears and a notice says what went wrong.

## 0.1.71 – 2026-12-04

### Deutsch

- Punktwolken: Die Draufsicht ist jetzt über die ganze Wolke geschlossen, auch am Rand – keine schwarzen oder
  durchsichtigen Flecken mehr. Leerstellen werden aus gröberen Stufen gefüllt; außerhalb der Wolke bleibt die Fläche
  leer, auch bei unregelmäßigen Umrissen wie einer L-Form.

### English

- Point clouds: the top view is now closed across the whole cloud, also at the edge – no more black or transparent
  spots. Gaps are filled from coarser levels; outside the cloud the area stays empty, also with irregular outlines such
  as an L shape.

## 0.1.70 – 2026-12-04

### Deutsch

- Punktwolken (LAS, LAZ): Die Vorschau zeigt jetzt eine geschlossene, schattierte Draufsicht über die ganze Fläche statt
  Streifen einzelner Punkte – Gebäude, Wege und Gelände sind auf einen Blick zu erkennen. Dafür liest sie Punkte aus
  der ganzen Datei; auch sehr große Dateien (169 Millionen Punkte) sind in wenigen Sekunden da. Das gilt für Dateien
  auf dem Gerät; nur online gespeicherte zeigen „Herunterladen“.
- „Im Ordner zeigen“, „Öffnen“ und ähnliche Befehle, die Windows ausführt, halten die App nicht mehr an, wenn Windows
  nicht antwortet: Nach 10 Sekunden erscheint „Windows reagiert nicht.“, und die App arbeitet weiter.
- Notizen: Eine Seite, die zum ersten Mal gelesen wird, zeigt Platzhalterzeilen statt kurz einer leeren Seite. Klappt
  das Lesen nicht, steht „wartet auf OneNote“, solange OneNote pausiert, danach „Nicht geladen“ mit „Erneut
  versuchen“ – nie eine leere Seite. Eine Seite, die schon Inhalt hat, zeigt ihn weiter.

### English

- Point clouds (LAS, LAZ): the preview now shows a closed, shaded top view across the whole area instead of stripes of
  single points – buildings, paths and terrain can be recognised at a glance. It reads points from the whole file;
  even very large files (169 million points) are ready within a few seconds. This applies to files on the device;
  files stored only online show “Download”.
- “Show in folder”, “Open” and similar commands that Windows carries out no longer stop the app when Windows does not
  respond: after 10 seconds “Windows is not responding.” appears, and the app keeps working.
- Notes: a page that is read for the first time shows placeholder lines instead of briefly an empty page. If reading
  fails, “waiting for OneNote” is shown while OneNote is paused, then “Not loaded” with “Try again” – never an empty
  page. A page that already has content keeps showing it.

## 0.1.69 – 2026-12-04

### Deutsch

- Notizen: OneNote wird nur noch gelesen, wenn man im Projekt auf „Notizen“ klickt, nicht mehr im Hintergrund. Ein
  Ring im Kopf der Notizen und beim Öffnen einer Seite zeigt, dass gerade nachgesehen wird; solange noch unklar ist, ob
  es ein Notizbuch gibt, steht „Wird geprüft …“. Bremst Microsoft OneNote aus, pausieren alle
  OneNote-Anfragen gemeinsam, statt es immer wieder zu versuchen.
- Eine neu angelegte Seite zeigt „wird angelegt“, bis es sie in OneNote gibt, statt eines Links, der ins Leere führt.
  Behoben: Notizen direkt nach der Anmeldung, „Invalid time value“.
- „Neu aus Microsoft 365 laden“ liest auch die Notizen beim nächsten Öffnen neu. Ein Projekt-Notizbuch wird im OneNote
  des Teams und im eigenen gefunden, auch wenn das Team-OneNote nicht erreichbar ist.
- Bilder in Aufgaben gehen bei einer Ablage in Microsoft 365 direkt dorthin: Das Vorschaubild ist sofort da, ohne
  gelbe Warnung, und der Anhang in Planner bzw. To Do folgt sofort. Kleine Bilder (bis 4 MB) gehen in einem Stück hoch.
  Scheitert das Hochladen dreimal, liegt das Bild trotzdem in der Ablage, mit „Erneut versuchen“.
- Das X am Vorschaubild entfernt nur den Anhang an der Aufgabe; die Bilddatei bleibt im Eingangsordner, wie in
  Planner. Eine gelöschte und mit „Rückgängig“ zurückgeholte Bilddatei wird wieder hochgeladen.

### English

- Notes: OneNote is read only when you click “Notes” in a project, no longer in the background. A ring in the notes
  header and when opening a page shows that it is being checked; while it is not yet clear whether there is a
  notebook, “Checking …” is shown. When Microsoft throttles OneNote, all OneNote requests pause together instead
  of retrying again and again.
- A newly created page shows “being created” until it exists in OneNote, instead of a link that leads nowhere. Fixed:
  notes right after signing in, “Invalid time value”.
- “Reload from Microsoft 365” also reads the notes again the next time they are opened. A project notebook is found in
  the team's OneNote and in your own, also when the team OneNote cannot be reached.
- Images in tasks go straight to Microsoft 365 when the storage is there: the thumbnail shows at once, without a yellow
  warning, and the attachment in Planner or To Do follows at once. Small images (up to 4 MB) go up in one piece. If
  the upload fails three times, the image still lands in the storage, with “Try again”.
- The X on a thumbnail removes only the attachment from the task; the image file stays in the inbox folder, as in
  Planner. An image file that was deleted and brought back with “Undo” is uploaded again.

## 0.1.68 – 2026-12-04

### Deutsch

- Aus dem Windows-Explorer gezogene Dateien und Ordner kommen vollständig an, auch mit langen Pfaden (über 260
  Zeichen) und in Unterordnern mit langem Pfad. Große Dateien (1 GB) zeigen den Fortschritt in Bytes; die
  Änderungszeit bleibt. Ab dem Loslassen steht der Vorgang sofort in den Aktivitäten.
- Ein Ordner lässt sich nicht in seinen eigenen Unterordner ziehen; die Meldung sagt das klar. Auf den eigenen
  Elternordner gezogen entsteht eine Kopie „Name (2)“.
- Steht ein Fehler in den Aktivitäten, zeigt das Aktivitäten-Symbol nur Rot, auch wenn gerade etwas läuft.

### English

- Files and folders dragged from Windows Explorer arrive completely, also with long paths (over 260 characters) and
  in subfolders with a long path. Large files (1 GB) show progress in bytes; the modification time is kept. From the
  moment of dropping, the operation shows in the activities.
- A folder cannot be dragged into its own subfolder; the message says so clearly. Dragged onto its own parent folder,
  it becomes a copy “Name (2)”.
- When an error stands in the activities, the activity icon shows only red, also while something is running.

## 0.1.67 – 2026-12-04

### Deutsch

- Ein aus dem Explorer gezogener Ordner kommt wieder zuverlässig an. Vorher konnte die App nach einem einzelnen
  Alt-Druck (auch einem, den die App beim Nach-vorn-Holen ihres Fensters selbst auslöste) stehen bleiben, bis man klickte, und ein in
  dieser Zeit abgelegter Ordner ging ohne Meldung verloren.
- Ein Ordner mit zu langen Pfaden (über 260 Zeichen) hält das Ablegen nicht mehr auf: Was einen zu langen Pfad hat,
  eine Datei oder ein ganzer Unterordner, wird beim Namen gemeldet, alles andere kommt an.
- „Nur für mich“: Eine Sperre, die in ein anderes Projekt mitgenommen wurde, hängt an ihrem Ursprung. Nimmt man sie
  dort zurück, gilt das sofort auch im anderen Projekt.
- Am Aktivitäten-Symbol steht genau ein Zeichen: Fehler (rot) vor laufender Übertragung (Ring) vor neu Fertigem
  (blauer Punkt).
- Dieselbe Mail lässt sich mehrmals hintereinander in den Explorer ziehen. Verlaufszeilen lassen sich markieren, neu
  im Menü: „Betreff und Absender kopieren“.

### English

- A folder dragged from Explorer arrives reliably again. Before, a single Alt press (also one the app itself triggered
  when bringing its window to the front) could leave the app standing still until a click, and a folder dropped in
  that time was lost without a message.
- A folder with paths that are too long (over 260 characters) no longer stops the drop: whatever has a path that is
  too long, a file or a whole subfolder, is reported by name, everything else arrives.
- “Only for me”: a lock carried into another project is bound to its origin. Taking it back there counts in the other
  project at once.
- The activity icon shows exactly one sign: error (red) before a running transfer (ring) before newly finished (blue
  dot).
- The same email can be dragged into Explorer several times in a row. Conversation rows can be selected; new in the
  menu: “Copy subject and sender”.

## 0.1.66 – 2026-12-03

### Deutsch

- Nichts öffnet sich mehr ungefragt: Zuweisen oder Farbe übers Menü, ein gespeicherter Termin und Übertragungen öffnen
  kein Fenster. Das Aktivitäten-Fenster bleibt zu, der Fortschritt steht am Symbol. Aufgaben öffnen mit einem Klick
  auf die ganze Karte oder Zeile; Umbenennen mit F2 oder Rechtsklick › „Umbenennen“.
- Downloads: Ein fertiger Download zeigt unten einen Hinweis mit Dateiname, „Öffnen“ und „Im Ordner zeigen“; mehrere
  kurz nacheinander ergeben einen gemeinsamen Hinweis („… Dateien gespeichert“). Ein Punkt am Aktivitäten-Symbol zeigt
  Fertiges, bis die Liste einmal offen war.
- Aufgaben und Termine öffnen in der Desktop-App als eigenes Fenster, das sich verschieben und in der Größe ändern lässt.
- Kopieren, Verschieben und Hineinziehen in Projektordner zeigen den Fortschritt in den Aktivitäten, auch aus dem
  Explorer und vom Feldrechner. Hineingezogene Dateien behalten ihr Änderungsdatum. Bei Projekten aus einer Vorlage
  ergeben Angaben mit „/“, „:“ oder einem Punkt am Ende wieder genau einen richtig benannten Ordner.
- Links in Mails, Chats, Notizen und Aufgaben öffnen zuverlässig, OneNote-Links unverändert (auch mit Leerzeichen im
  Seitentitel). Aus fremden Inhalten öffnen nur Web-, Mail-, Telefon- und OneNote-Links.
- Termine sitzen im Kalender genau auf den Stundenlinien, auch bei hoher Skalierung.
- Bilder in Aufgaben: Einfügen (Strg V) oder Hineinziehen legt das Bild als Anhang ab und zeigt es als Vorschau unter
  der Notiz; ein Klick öffnet die Ansicht mit „In der Ablage zeigen“. Doppelt kommt nichts dazu („Schon angehängt“).
- E-Mail-Adressen wie in Outlook: Empfänger anklicken, Strg C/X/V, Entf; ziehen zwischen An, Cc und Bcc oder auf
  Kontakte; Rechtsklick auf einen Namen bietet „Adresse kopieren“ und „Zu Kontakten hinzufügen“.

### English

- Nothing opens unasked any more: assigning or colouring via the menu, a saved event and transfers open no window. The
  activity panel stays closed, progress shows at its icon. Tasks open with a click on the whole card or row; rename
  with F2 or right-click › “Rename”.
- Downloads: a finished download shows a notice at the bottom with the file name, “Open” and “Show in folder”; several
  in quick succession give one combined notice (“… files saved”). A dot on the activity icon marks finished items until
  the list has been opened once.
- Tasks and events open in the desktop app in their own window that can be moved and resized.
- Copying, moving and dragging into project folders show progress in the activities, also from Explorer and from the
  field computer. Dragged-in files keep their modification date. For projects from a template, values with “/”, “:”
  or a trailing dot give exactly one correctly named folder again.
- Links in emails, chats, notes and tasks open reliably, OneNote links unchanged (also with spaces in the page title).
  Content from others opens only web, email, phone and OneNote links.
- Events sit exactly on the hour lines in the calendar, also at high display scaling.
- Images in tasks: pasting (Ctrl V) or dragging stores the image as an attachment and shows a thumbnail under the note;
  a click opens the viewer with “Show in files”. Nothing is added twice (“Already attached”).
- Email addresses like in Outlook: click recipients, Ctrl C/X/V, Del; drag between To, Cc and Bcc or onto contacts;
  right-clicking a name offers “Copy address” and “Add to contacts”.

## 0.1.65 – 2026-12-02

### Deutsch

- Einem Projekt zugeordnete Mails aus dem Firmenpostfach werden für das Projektteam geteilt, auch ohne Zugriff auf
  das gesamte Firmenpostfach. Antworten kommen aus dem eigenen Postfach; Originalinhalt und Anhänge bleiben erhalten.
- Mails direkt aus Liste oder Verlauf in den Windows Explorer ziehen: als Original-EML, auch bei Mehrfachauswahl.
  Internes Ziehen bleibt unabhängig vom Laden des Originals möglich; Abbrechen startet keinen verspäteten Export.
- Die Diagnose unterscheidet Projektmitgliedschaft, Mailquelle, Teilen und ausgeschaltete EML-Ablage ohne Mailinhalte.

### English

- Emails assigned from the company mailbox are shared with the project team without granting access to the whole
  mailbox. Replies use the recipient's own mailbox; original content and attachments are preserved.
- Drag emails directly from the list or conversation into Windows Explorer as original EML files, including selections.
  Internal dragging does not depend on downloading the original; cancellation never starts a delayed export.
- Diagnostics distinguish project membership, mail source, sharing and disabled EML filing without email contents.

## 0.1.64 – 2026-11-30

### Deutsch

- Notizen zeigen OneNote-Seiten wie OneNote: Bilder in voller Größe (ein Klick öffnet die Vollansicht), Tabellen,
  verschachtelte Listen, To-dos und Kennzeichnungen, Links und Anlagen. Freihand steht da bzw. „In OneNote öffnen“.
  Duplizieren behält die Bilder.
- „Neu aus Microsoft 365 laden“: Nichts verschwindet mehr, der alte Stand bleibt sichtbar, bis der neue komplett ist.
  Statt „Keine Aufgaben“ stehen eine Ladeleiste und Platzhalter da, alte Hinweise räumen sich auf, und es gibt keine
  Schein-Verschiebungen mehr.
- Fehlt eine Mail, ein Termin oder ein Kontakt scheinbar, sucht berg:work erst neu. Nur wenn er wirklich weg ist, sagt
  der Hinweis das, ohne sinnloses „Neu laden“.
- Platzhalter „[cid:…]“ tauchen nirgends mehr auf, auch nicht in der Mailliste.
- „Erledigt“ bzw. „abgelegt“ gilt nur noch mit Nachweis.

### English

- Notes show OneNote pages like OneNote: pictures at full size (a click opens the full view), tables, nested lists,
  to-dos and tags, links and attachments. Ink is shown, or “Open in OneNote”. Duplicating keeps the pictures.
- “Reload from Microsoft 365”: nothing disappears any more; the old state stays visible until the new one is complete.
  Instead of “No tasks” there is a loading bar with placeholders, old notices clean themselves up, and there are no
  more phantom moves.
- If an email, event or contact seems to be missing, berg:work first searches again. Only if it is really gone does the
  notice say so, without a pointless “Reload”.
- “[cid:…]” placeholders no longer appear anywhere, not even in the mail list.
- “Done” or “filed” only counts with proof.

## 0.1.63 – 2026-11-30

### Deutsch

- Fehler bei Microsoft beim Verschieben von Mails: berg:work fragt feste Mail-Kennungen ab, auch im Abruf alle 3
  Sekunden. Eine verschobene Mail wird wiedergefunden; ist sie wirklich weg, sagt der Hinweis das. Liegt sie mehrfach
  vor, bietet berg:work „Dieses Exemplar ins Projekt“ bzw. „In Outlook öffnen“ an. „Ordner der Ablage fehlt“ wartet
  kurz und verschwindet von selbst.
- Nach dem Update liest berg:work das Mailfenster einmal vollständig neu; doppelte Mail-Einträge werden dabei
  zusammengeführt.
- Kopieren: Markierter Text lässt sich überall per Rechtsklick „Kopieren“ oder mit Strg+C kopieren, auch im
  Mail-Verlauf.
- Die Signatur steht sichtbar im Antwortfeld; es geht genau das raus, was dort steht.
- Auswertung: Die laufende Uhr zählt live mit, Zeiten stehen in Minuten, vergangene Projekttermine zählen als
  Arbeitszeit.
- Glocke: eine Meldung je Nachricht. Mails im Projektordner oder in info@ melden sich auch. Das ! hat überall denselben
  Platz und wird beim Überfahren zum Haken.
- Die Karte an einer Zahl öffnet sich auch nach dem Scrollen für die richtige Zeile.

### English

- Microsoft errors when moving emails: berg:work queries fixed email IDs, also in the 3-second check. A moved email is
  found again; if it is really gone, the notice says so. If it exists more than once, berg:work offers “Move this copy
  to the project” or “Open in Outlook”. “Storage folder missing” waits briefly and goes away by itself.
- After the update berg:work reads the mail window once completely; duplicate email entries are merged.
- Copying: selected text can be copied everywhere with right-click “Copy” or Ctrl+C, also in the mail thread.
- The signature is visible in the reply box; exactly what is there is sent.
- Report: the running clock counts live, times are shown in minutes, past project events count as working time.
- Bell: one notification per message. Emails in the project folder or in info@ notify too. The “!” has the same place
  everywhere and turns into a check mark on hover.
- The card on a count also opens for the right row after scrolling.

## 0.1.62 – 2026-11-30

### Deutsch

- Beim Anlegen eines Projekts und in der Vorlage gibt es „+ Eigenschaft“. Den Schritt „Eigenschaften und Rollen“ gibt
  es auch ohne Vorlage. Umbenennen in der Vorlage zieht die Platzhalter in Aufgaben, Ordnern und Entwürfen mit.
- Kommt zu einem Termin mit Link in die App später ein Externer dazu, geht der Link nicht an ihn. Die Rückfrage nennt
  die Aktualisierung an alle Teilnehmer.

### English

- When creating a project and in the template there is “+ Property”. The step “Properties and roles” is also there
  without a template. Renaming in the template carries the placeholders in tasks, folders and drafts along.
- If an external guest is added later to an event with a link into the app, the link is not sent to them. The
  confirmation names the update to all attendees.

## 0.1.61 – 2026-11-30

### Deutsch

- Glocke: Einträge bleiben bis zum Haken stehen, in normaler Schriftgröße.
- Chat-Nachrichten melden sich auch bei minimiertem Fenster.
- Downloads aus dem Chat erscheinen sofort oben im Download-Menü.
- Links im Chat und in Mails sind klickbar, auch OneNote-Links.
- Gäste im Chat bekommen statt Links in die App nur den Titel.
- Bilder in weitergeleiteten Mails erscheinen als Bild statt „[cid:…]“.
- Die Ladeanzeige erscheint auch bei Mails, die nur aus Bildern bestehen.
- Antwort aus dem Firmenpostfach: Die Antwort eines Kollegen ist für das Projektteam sichtbar, und die beantwortete
  Mail steht vor der automatischen Antwort.
- Ein umbenanntes Projekt hinterlässt keinen alten Ordner mehr.
- Fehler bei Microsoft behoben: Planner-Sortierung, wiederholte Abfragen fremder Kalender und Postfächer, Abgleich nach
  dem Aufwachen.
- Entwürfe: Ein neuer Sendeversuch legt keinen zweiten Entwurf an, Links in die App gehen nicht an Externe, und
  liegengebliebene Entwürfe werden nur gemeldet, nicht gelöscht.

### English

- Bell: entries stay until checked off, in normal font size.
- Chat messages notify you even when the window is minimised.
- Downloads from chat appear right away at the top of the downloads menu.
- Links in chat and emails are clickable, OneNote links too.
- Guests in a chat get only the title instead of links into the app.
- Pictures in forwarded emails show as pictures instead of “[cid:…]”.
- The loading indicator also appears for emails that consist only of pictures.
- Reply from the company mailbox: a colleague's reply is visible to the project team, and the email that was replied
  to comes before the automatic reply.
- A renamed project no longer leaves an old folder behind.
- Microsoft errors fixed: Planner sort order, repeated queries of other people's calendars and mailboxes, sync after
  waking up.
- Drafts: a new send attempt does not create a second draft, links into the app are not sent to external recipients,
  and leftover drafts are only reported, not deleted.

## 0.1.60 – 2026-11-30

### Deutsch

- Antworten mit Bildern im Verlauf wurden nicht gesendet; das ist behoben.
- Anhänge einer Mail, die in ein anderes Projekt gezogen wird, werden dort abgelegt.
- Die Zuordnung von Kollegen außerhalb des Projektteams gilt fürs Team.

### English

- Replies with pictures in the thread were not sent; this is fixed.
- Attachments of an email that is dragged into another project are filed there.
- An assignment by colleagues outside the project team applies to the team.

## 0.1.59 – 2026-11-28

### Deutsch

- Karte an Zahlen und !: zeigt nach kurzem Verweilen, was offen ist; Einträge führen direkt hin.

### English

- Card on counts and “!”: after a short pause it shows what is open; entries lead straight there.

## 0.1.58 – 2026-11-28

### Deutsch

- Protokoll: Zeit bis zur ersten Ansicht und Zahl der gezeichneten Zeilen.
- Protokoll: Zeit fürs Einlesen großer Bereiche (ab 500 Einträgen) beim ersten Zugriff.

### English

- Log: time until the first view and the number of rows drawn.
- Log: time for reading large areas (from 500 entries) on first access.

## 0.1.57 – 2026-11-28

### Deutsch

- **Schnellerer Start:** Abgleich, Erinnerungen und Update-Prüfung starten erst nach dem ersten Bild. Die Anmeldung ist
  schon im ersten Bild bedienbar. Auf dem Test-PC kommt das erste Bild nach 724 statt 828 ms, die Oberfläche ist nach
  1,30 statt 1,45 s bedienbar.
- **Die Mail-Ansicht öffnet schneller:** Ihre Dateien laden parallel statt nacheinander. Unter Last braucht das erste
  Öffnen etwa 3 s statt 4,5 bis 6 s.
- **Dateiliste:** Ein Klick wählt die Zeile auch dann, wenn die Liste großer Ordner während des Klicks nachrückt, wie im
  Explorer.
- **Intern:** Der Microsoft-Teil ist in Bereiche aufgeteilt, das größte nachgeladene Stück ist 45 statt 81 kB.

### English

- **Faster start:** sync, reminders and the update check only start after the first screen. Sign-in can already be
  used on the first screen. On the test PC the first screen comes after 724 instead of 828 ms, and the interface is
  usable after 1.30 instead of 1.45 s.
- **The mail view opens faster:** its files load in parallel instead of one after another. Under load the first
  opening takes about 3 s instead of 4.5 to 6 s.
- **File list:** a click selects the row even if the list of a large folder moves up during the click, like in
  Explorer.
- **Internal:** the Microsoft part is split into areas; the largest piece loaded later is 45 instead of 81 kB.

## 0.1.56 – 2026-11-28

### Deutsch

- **Bildgröße in Signatur, Mail und Antwortfeld:** Bild anklicken und an den Ecken ziehen, das Seitenverhältnis bleibt
  fest. Im Rechtsklick gibt es „Klein (25 %)“, „Mittel (50 %)“, „Optimale Größe“ und „Originalgröße“, per Tastatur
  „+“/„−“. Die Größe kommt beim Empfänger so an.
- **Behoben:** Ein gespeicherter Entwurf verlor in der klassischen Ansicht Bilder und Formatierung. Über die API
  gesendete Entwürfe gingen als reiner Text raus.
- **Vorschau für Dateien auf angesteckten Geräten:** TSC5, TSC7 und Handy unter „Dieser PC“. Ein Klick zeigt die normale
  Vorschau, über 20 MB erst auf Knopfdruck. Netzwerkadressen ohne Laufwerksbuchstaben erscheinen jetzt auch unter
  „Dieser PC“.
- **Fokus in Listen:** In Mail, Kontakten und der Projektliste folgt der Fokus der Auswahl auch auf langsamen PCs.
  Pos1/Ende in der Projektliste scrollt jetzt zur Zeile.
- **Protokoll:** neue Zeilen für die Zahl an den Projekten und an der Glocke, damit sich beim nächsten Mal zeigt, warum
  sie fehlt. Die Ursache ist noch nicht gefunden.

### English

- **Image size in signature, email and reply box:** click the image and drag its corners; the aspect ratio stays
  fixed. The context menu offers “Small (25%)”, “Medium (50%)”, “Best fit” and “Full size”, the keyboard “+”/“−”. The
  recipient gets the image in that size.
- **Fixed:** a saved draft lost its pictures and formatting in the classic view. Drafts sent via the API went out as
  plain text.
- **Preview for files on connected devices:** TSC5, TSC7 and phone under “This PC”. A click shows the normal preview,
  above 20 MB only at the push of a button. Network addresses without a drive letter now also appear under “This PC”.
- **Focus in lists:** in mail, contacts and the project list the focus follows the selection even on slow PCs.
  Home/End in the project list now scrolls to the row.
- **Log:** new lines for the count on the projects and on the bell, so that next time it shows why it is missing. The
  cause has not been found yet.

## 0.1.55 – 2026-11-28

### Deutsch

- **Keine doppelten Einträge bei Microsoft mehr.** Ist unklar, ob ein Gruppenchat, eine Planner- oder To-Do-Aufgabe,
  eine Teams-Nachricht, eine Antwort auf eine Einladung oder ein Termin angelegt wurde, sucht berg:work zuerst, statt
  noch einmal anzulegen. Das gilt auch, wenn die Uhr des PCs falsch geht. Kommt ein Gruppenchat dauerhaft nicht
  zustande, steht „Gruppenchat nicht angelegt“ mit „Erneut versuchen“ da.
- **Nach Ruhezustand oder Standby hängt nichts mehr.** Abgleich und Update-Prüfung setzen nach dem Aufwachen neu an.
  Bisher konnten sie stundenlang hängen, und neue Versionen kamen erst nach einem Neustart.
- **Mail „Wird geprüft …“:** Nach dem Aufwachen steht sofort „Gesendet“ bzw. „Nicht sicher, ob gesendet“. Von selbst
  wird nie ein zweites Mal gesendet.
- **Das ! führt bis zum Eintrag:** an den Reitern im Projekt, an den Fenster-Tabs und am Eintrag selbst. Öffnen gilt
  als gesehen.
- **Projektliste:** Schnelles Umschalt+↓ und Enter öffnet auch auf einem ausgelasteten PC das richtige Projekt.
- **Handy:** Langes Drücken gleich nach dem Start öffnet das Aktionsblatt, statt den Reiter zu wechseln. Langsames
  Wischen startet keine Auswahl.
- **„Nicht gesendet … Erneut senden“** an Chat-Nachrichten erscheint wieder in voller Größe und lässt sich anklicken.
- **Intern:** Die Tests laufen jetzt auch gegen den gebauten Stand. Zwei Testfehler sind behoben (23-Uhr-Termin,
  Test-Mock).

### English

- **No more duplicate entries at Microsoft.** If it is unclear whether a group chat, a Planner or To Do task, a Teams
  message, a reply to an invitation or an event was created, berg:work searches first instead of creating it again.
  This also holds when the PC's clock is wrong. If a group chat cannot be created for good, “Group chat not created”
  appears with “Try again”.
- **Nothing hangs after hibernation or standby any more.** Sync and the update check start afresh after waking up.
  Previously they could hang for hours, and new versions only arrived after a restart.
- **Mail “Checking …”:** after waking up it shows “Sent” or “Not sure if sent” right away. A second send never happens
  by itself.
- **The “!” leads to the entry:** on the tabs within the project, on window tabs and on the entry itself. Opening counts
  as seen.
- **Project list:** a quick Shift+↓ and Enter opens the right project even on a busy PC.
- **Phone:** a long press right after the start opens the action sheet instead of switching tabs. A slow swipe no
  longer starts a selection.
- **“Not sent … Send again”** on chat messages shows at full size again and can be clicked.
- **Internal:** tests now also run against the built app. Two test faults are fixed (11 pm event, test mock).

## 0.1.53 – 2026-11-27

### Deutsch

- Suche (Strg K) übersichtlicher: Umschalter „Dieses Projekt / Überall“. Die Arten-Zeile erscheint nur, wenn es Treffer
  in mehreren Arten gibt, zeigt nur Arten mit Treffern samt Anzahl und scrollt.
- Jeder Treffer zeigt das Projekt und den Pfad im Projektordner oder die Fundstelle mit dem Suchwort, dazu Seite/Zeile
  oder Datum.
- Vorschau des markierten Treffers im Suchfenster (ab 1000 px Fensterbreite). Enter öffnet an der Fundstelle, bei PDF
  auf der Seite.
- Koordinaten: Abstand der gesuchten Koordinate zu jeder Datei („liegt drin“, „81 m daneben“). In der Vorschau eine
  Zeichnung mit Maßstab. Die Hintergrundkarte von basemap.de erscheint erst nach „Karte zeigen“ oder „Immer zeigen“.
- Leere Suche: „Zuletzt geöffnet“ und eigene Projekte.
- Intern: Der Test für den Teams-Bedarf wartet richtig, keine Änderung am Verhalten.

### English

- Search (Ctrl K) clearer: a switch “This project / Everywhere”. The kinds row only appears when there are results of
  several kinds, shows only kinds with results and their count, and scrolls.
- Each result shows the project and the path in the project folder, or the match with the search term, plus page/line
  or date.
- Preview of the selected result in the search window (from a window width of 1000 px). Enter opens at the match, for
  PDFs on the page.
- Coordinates: distance of the searched coordinate to each file (“inside”, “81 m away”). The preview shows a drawing
  with a scale. The basemap.de background map only appears after “Show map” or “Always show”.
- Empty search: “Recently opened” and your own projects.
- Internal: the Teams demand test now waits correctly; no change in behaviour.

## 0.1.52 – 2026-11-27

### Deutsch

- Mail-Versand: Wird berg:work beim Senden hart beendet (Task-Manager, Strom weg), geht die Mail nach dem Neustart
  nicht mehr still ein zweites Mal raus. Vor dem Senden steht ein Merker sicher auf der Platte; danach sieht berg:work
  erst in „Gesendete Elemente“ nach, sonst steht „Nicht sicher, ob gesendet“ da.
- Mail-Versand: Antwortet Microsoft auf das Senden mit einem Serverfehler oder bricht die Verbindung ab, wiederholt
  berg:work das Senden nicht mehr selbst, sondern sieht erst nach. Das war seit 0.1.17 so.
- „Trotzdem senden“: Die Rückfrage sagt jetzt, dass die Mail beim Empfänger doppelt ankommen kann. Nach dem Klick wird
  immer gesendet.
- Richtigstellung zu 0.1.51: Der schnellere Start spart bis zum ersten Bild nur 14 kB (529 statt 543 kB über das Netz
  gemessen), weil die Mail-Ansicht vieles vorab lädt. Die 266 kB in 7 Dateien sind nur der feste Startpfad. Die
  eigentliche Verkleinerung folgt.

### English

- Sending mail: if berg:work is killed while sending (Task Manager, power cut), the email is no longer sent a second
  time silently after the restart. Before sending, a marker is safely written to disk; afterwards berg:work first
  checks “Sent Items”, otherwise “Not sure if sent” appears.
- Sending mail: if Microsoft answers the send with a server error or the connection drops, berg:work no longer repeats
  the send by itself but checks first. This had been the case since 0.1.17.
- “Send anyway”: the confirmation now says that the email may arrive twice at the recipient. After the click it is
  always sent.
- Correction to 0.1.51: the faster start only saves 14 kB until the first screen (529 instead of 543 kB measured over
  the network), because the mail view preloads a lot. The 266 kB in 7 files are only the fixed start path. The real
  reduction follows.

## 0.1.51 – 2026-11-27

### Deutsch

- Schnellerer Start: Was beim Start geladen wird, schrumpft von 320 auf 266 kB und von 16 auf 7 Dateien. Der Rest lädt
  nach dem ersten Bild.
- Richtigstellung zu 0.1.50: „Eine zweite Mail geht nie von selbst raus“ galt nicht, wenn berg:work genau beim Senden
  hart beendet wird (Task-Manager, Strom weg). Ebenso nicht, wenn Microsoft auf das Senden mit einer
  Überlastungsmeldung antwortete; dann wiederholte berg:work das Senden seit 0.1.17 von selbst. Beides schließt das
  nächste Update.

### English

- Faster start: what is loaded at start shrinks from 320 to 266 kB and from 16 to 7 files. The rest loads after the
  first screen.
- Correction to 0.1.50: “A second email is never sent by itself” did not hold if berg:work is killed exactly while
  sending (Task Manager, power cut). Nor if Microsoft answered the send with an overload error; then berg:work has
  repeated the send by itself since 0.1.17. The next update closes both.

## 0.1.50 – 2026-11-27

### Deutsch

- Mail: Die neue Darstellung „Verlauf“ ist Standard. Ein Gespräch läuft wie ein Chat; Zitate, Weiterleitungen und
  Zwischenmails sind sauber zerlegt. „Klassisch“ bleibt wählbar (⋯ Weitere Aktionen) und bekommt dieselben
  Verbesserungen: Zitate zerlegt, neueste oben, Antwortfeld angedockt und ziehbar, Formatleiste.
- Mail im Dunkelmodus: Mails erscheinen nicht mehr als weißes Blatt, sondern in den Farben der App. Mit der Sonne am
  Eintrag lässt sich das Original hell zeigen.
- Mail-Versand: Ist unklar, ob eine Mail rausging (Verbindung weg, Neustart mitten im Senden), sieht berg:work bis zu
  2 Minuten in „Gesendete Elemente“ nach. Eine zweite Mail geht nie von selbst raus. Findet berg:work nichts, steht
  „Nicht sicher, ob gesendet“ am Entwurf und in der Glocke, mit „In Gesendete Elemente nachsehen“ und „Trotzdem
  senden“.
- Der Schalter „Mails mit Formatierung und Bildern senden“ gilt in beiden Darstellungen.

### English

- Mail: the new “Thread” view is the default. A conversation reads like a chat; quotes, forwards and intermediate
  emails are cleanly separated. “Classic” stays available (⋯ More actions) and gets the same improvements: quotes
  separated, newest on top, reply box docked and resizable, formatting bar.
- Mail in dark mode: emails no longer show as a white sheet but in the app's colours. The sun on the entry shows the
  original in light.
- Sending mail: if it is unclear whether an email went out (connection lost, restart in the middle of sending),
  berg:work checks “Sent Items” for up to 2 minutes. A second email is never sent by itself. If berg:work finds
  nothing, “Not sure if sent” appears on the draft and in the bell, with “Look in Sent Items” and “Send anyway”.
- The switch “Send mails with formatting and pictures” applies in both views.

## 0.1.49 – 2026-11-27

### Deutsch

- Mail: Wer direkt nach dem Start von berg:work eine Mail einem Projekt zuordnet, bevor die Automationen laufen, bekommt
  die Anhänge jetzt trotzdem abgelegt, genau einmal.
- Das Protokoll zeigt jetzt, wie lange es nach dem Start dauert, bis die Automationen zuhören.

### English

- Mail: if you assign an email to a project right after berg:work starts, before the automations run, its attachments
  are now still filed, exactly once.
- The log now shows how long after the start the automations begin listening.

## 0.1.48 – 2026-11-27

### Deutsch

- Kein Tipp verdeckt mehr einen Knopf, ein Feld oder einen Termin. Ist nirgends Platz, wartet der Tipp. Steht er
  weiter weg, ist das erklärte Element umrandet. Vorher lag z. B. ein Tipp über „Kalenderliste einblenden“.
- Windows: Das Protokoll zeigt jetzt, wie berg:work gestartet wurde (Autostart, Klick auf eine Meldung, Link, von Hand)
  und ob eine Meldung gezeigt wurde. Namen und Pfade enthält es dabei nicht.

### English

- No tip covers a button, field or event any more. If there is no room anywhere, the tip waits. If it stands further
  away, the explained element is outlined. Previously, for example, a tip lay over “Show calendar list”.
- Windows: the log now shows how berg:work was started (autostart, click on a notification, link, by hand) and whether a
  notification was shown. It contains no names or paths.

## 0.1.47 – 2026-11-27

### Deutsch

- Das ! am Projekt erscheint auch bei einer neuen Mail oder Chatnachricht im Projekt. Projekte rutschen dadurch nicht
  mehr nach oben; das ! sagt nur „hier hat sich etwas getan“. Bei zugeklappter Gruppe steht es am Gruppenkopf. Beim
  Überfahren wird es zum Haken: gesehen, nicht erledigt.
- Windows: Benachrichtigungen unten rechts für neue Mails, Chatnachrichten, Benachrichtigungen von Kollegen und
  Aufgaben-Erinnerungen. Ein Klick öffnet das Element, jede Art lässt sich abschalten. Bisher kamen am Desktop gar
  keine Meldungen an.
- Windows: „Mit Windows starten“ (Meine Einstellungen › Synchronisieren) ist ab Werk an. berg:work startet dann
  minimiert in der Taskleiste.
- Windows: berg:work kann Standard-App für Mail-Links (mailto), Kalender (.ics, webcal) und Kontakte (.vcf) werden.
  Gewählt wird in den Windows-Einstellungen, „Als Standard festlegen“ führt dorthin. Im Explorer-Rechtsklick steht „In
  berg:work öffnen“. In berg:work zeigt „Weitere Optionen anzeigen“ das Windows-Menü samt Einträgen anderer Programme
  (z. B. 7-Zip, „Senden an“).
- Handy: Beim Abhaken mehrerer Dateien rutschen die Zeilen nicht mehr weg, man trifft nicht mehr die falsche Datei.

### English

- The “!” on a project also appears for a new email or chat message in the project. Projects no longer jump to the top
  because of it; the “!” only says “something happened here”. With a collapsed group it sits on the group header. On
  hover it turns into a check mark: seen, not done.
- Windows: notifications at the bottom right for new emails, chat messages, notifications from colleagues and task
  reminders. A click opens the item, and each kind can be turned off. Previously no notifications arrived on the
  desktop at all.
- Windows: “Start with Windows” (My settings › Sync) is on by default. berg:work then starts minimised in the taskbar.
- Windows: berg:work can become the default app for email links (mailto), calendars (.ics, webcal) and contacts
  (.vcf). The choice is made in the Windows settings; “Set as default” leads there. Explorer's context menu has “Open in
  berg:work”. In berg:work, “Show more options” shows the Windows menu including entries of other programs (e.g.
  7-Zip, “Send to”).
- Phone: when checking off several files, the rows no longer shift away, so you no longer hit the wrong file.

## 0.1.46 – 2026-11-27

### Deutsch

- Links in Aufgaben-Notizen, Kommentaren, Kontakt-Notizen und auf Board-Karten sind klickbar. Links zu berg:work
  erscheinen als kurzer Verweis mit Symbol und Namen, z. B. „Lageplan“, statt der langen Adresse; die volle Adresse
  steht im Tooltip.
- Dateien: Was im Ordnerbaum links zugeklappt ist, bleibt zu, auch nach Neustart, Abgleich, Projektwechsel und
  Vorschau. Aufgeklappt wird nur noch, wenn du selbst irgendwohin springst.

### English

- Links in task notes, comments, contact notes and on board cards are clickable. Links to berg:work show as a short
  reference with icon and name, e.g. “Site plan”, instead of the long address; the full address is in the tooltip.
- Files: what is collapsed in the folder tree on the left stays collapsed, also after a restart, sync, project switch
  and preview. It only expands when you jump somewhere yourself.

## 0.1.45 – 2026-11-27

### Deutsch

- Dateien: Die Ordnerliste hat Vorrang vor der Vorschau und fehlt in keiner Fenstergröße mehr. Vorschau-Popups haben
  nur noch einen Scrollbalken. Ein Mail-Entwurf verliert beim Größerziehen des Fensters nichts mehr.
- Dieser PC: Geschützte Systemordner (z. B. „System Volume Information“) sind ausgeblendet wie im Explorer. Gesperrte
  Ordner zeigen „Kein Zugriff“ statt eines Fehlers.
- Verschieben: Danach bleibt nichts mehr hellgrau. Meldungen unten stehen in einer Zeile, lange Namen werden in der
  Mitte gekürzt.
- Mail: Anhänge von Antworten, die von selbst im zugeordneten Projekt landen, werden abgelegt, im Team genau einmal.
  Alte Mails werden nicht nachgeholt.
- Ziehen: Wer über einem Ordner wartet, bis er aufspringt, und dann ohne Bewegung loslässt, legt im aufgesprungenen
  Ordner ab und nicht in einem Unterordner.
- Menüs: Lange Einträge laufen nicht mehr über den Rand. Bei „Zuweisen“ steht der Name, der Planner-Hinweis im
  Tooltip. „Benachrichtigen“ steht auch im Rechtsklick von Aufgabe, Mail und Termin.

### English

- Files: the folder list takes precedence over the preview and is never missing at any window size. Preview popups
  have only one scrollbar. An email draft no longer loses anything when the window is enlarged.
- This PC: protected system folders (e.g. “System Volume Information”) are hidden like in Explorer. Locked folders show
  “Access denied” instead of an error.
- Moving: nothing stays light grey afterwards. Messages at the bottom fit on one line, long names are shortened in the
  middle.
- Mail: attachments of replies that land in the assigned project by themselves are filed, exactly once per team. Old
  emails are not caught up.
- Dragging: if you wait over a folder until it springs open and then let go without moving, the item lands in the
  opened folder, not in a subfolder.
- Menus: long entries no longer run over the edge. “Assign” shows the name, the Planner hint is in the tooltip.
  “Notify” is also in the context menu of tasks, emails and events.

## 0.1.44 – 2026-11-27

### Deutsch

- Dieser PC: Handys und andere Geräte ohne Laufwerksbuchstaben öffnen sich jetzt. berg:work liest ihre Ordner Schritt
  für Schritt wie der Explorer und nicht mehr über einen Pfad, den Windows bei Handys ablehnt. Die Meldung nennt den
  echten Grund; der Hinweis, das Gerät zu entsperren, steht nur noch da, wo er zutrifft. Am echten Gerät ist das noch
  nicht geprüft.
- Explorer-Schnellzugriff: Die von berg:work angehefteten Projektordner stehen in der Reihenfolge der Projektleiste.
  Selbst angeheftete Ordner bleiben unberührt.

### English

- This PC: phones and other devices without a drive letter open now. berg:work reads their folders step by step like
  Explorer, no longer through a path that Windows rejects for phones. The message names the real reason; the hint to
  unlock the device only appears where it applies. This has not been checked on a real device yet.
- Explorer Quick access: project folders pinned by berg:work are in the order of the project list. Folders you pinned
  yourself stay untouched.

## 0.1.43 – 2026-11-27

### Deutsch

- **Mails gehen jetzt mit Formatierung und Bildern raus.** Antworten und Weiterleitungen behalten den Verlauf mit seinen
  Bildern. Wer wie bisher reinen Text senden will: Mail › „⋯ Weitere Aktionen“ › „Mails mit Formatierung und Bildern
  senden“ ausschalten. Das gilt je Gerät, ein Update ist dafür nicht nötig.
- Signatur mit Links, Bildern und Schrift: Strg+V aus Outlook oder Word übernimmt alles, Bilder lassen sich einfügen.
  Sie gilt gleich in neuer Mail, Antwort und Weiterleitung. Ältere Fassungen von berg:work zeigen weiter die
  Textsignatur.
- Bilder im Mail-Editor. Lässt sich der Verlauf nicht sicher erkennen, geht die Mail als Text mit Zitat raus.
- Nach einer verlorenen Antwort von Microsoft 365 entsteht kein zweiter Antwortentwurf mehr.
- Koordinatensuche: Die Dateisuche und Strg K finden Dateien über UTM-, Gauß-Krüger- oder WGS84-Koordinaten. Das
  vermutete System steht sichtbar dabei und lässt sich wählen.
- Benachrichtigen: ein Knopf an Aufgabe, Mail und Termin; oben eine Glocke mit Zahl; ein ! am Projekt. „Zur Kenntnis
  genommen“ ist getrennt von „erledigt“. Neue Mails und Chatnachrichten stehen mit in der Liste. In den Projektordner
  kommen nur Kennungen, kein Text.
- Kontext-Tipps verdecken keine Knöpfe der oberen Leiste mehr.

### English

- **Emails now go out with formatting and pictures.** Replies and forwards keep the thread with its pictures. To send
  plain text as before: Mail › “⋯ More actions” › turn off “Send mails with formatting and pictures”. This applies per
  device; no update is needed for it.
- Signature with links, pictures and fonts: Ctrl+V from Outlook or Word takes everything over, and pictures can be
  inserted. It applies right away to new emails, replies and forwards. Older versions of berg:work keep showing the
  text signature.
- Pictures in the email editor. If the thread can't be recognised reliably, the email goes out as text with a quote.
- After a lost response from Microsoft 365 there is no second reply draft any more.
- Coordinate search: file search and Ctrl K find files by UTM, Gauss-Krüger or WGS84 coordinates. The guessed system
  is shown and can be changed.
- Notify: a button on tasks, emails and events; a bell with a count at the top; a “!” on the project. “Mark as seen”
  is separate from “done”. New emails and chat messages are in the list too. Only IDs go into the project folder, no
  text.
- Context tips no longer cover buttons in the top bar.

## 0.1.42 – 2026-11-27

### Deutsch

- Stunden im Projekt: Bleiben beim Ausschalten Stundendateien in Projektordnern liegen, zeigt der Schalter, wie viele
  es sind, mit „Erneut versuchen“.
- Entfernen der Stundendateien: Bei einer endgültigen Ablehnung (Datei geändert, keine Version, Anfrage ungültig,
  kein Zugriff) versucht berg:work es höchstens dreimal. Bei einer vorübergehenden (Datei gesperrt, Microsoft bremst,
  Serverfehler) höchstens sechsmal, mit wachsender Pause von 5 bis 80 Minuten. Ohne OneDrive-Recht versucht berg:work
  nichts.
- Richtigstellung zu 0.1.41: „Hört nach drei Versuchen auf“ galt dort nur für geänderte Dateien und fehlende Versionen;
  andere Ablehnungen wurden ohne Ende wiederholt. Das ist jetzt behoben.
- Die Dateivorschau kommt wieder, nachdem das Fenster kurz schmaler als 760 px war.
- „Dieser PC“ zeigt tragbare Geräte wie den Trimble TSC5 (per USB, ohne Laufwerksbuchstaben): Du kannst sie
  durchsuchen und Dateien heraus- und hineinkopieren; berg:work überschreibt dabei nie etwas.

### English

- Hours in projects: if hours files remain in project folders after turning it off, the switch shows how many, with
  “Try again”.
- Removing the hours files: after a permanent rejection (file changed, no version, invalid request, no access)
  berg:work tries at most three times; after a temporary one (file locked, Microsoft throttling, server error) at most
  six times, with a growing pause of 5 to 80 minutes. Without OneDrive permission berg:work tries nothing.
- Correction to 0.1.41: “stops after three attempts” only applied to changed files and missing versions; other
  rejections were retried endlessly. This is fixed now.
- The file preview comes back after the window was briefly narrower than 760 px.
- “This PC” shows portable devices such as the Trimble TSC5 (via USB, without a drive letter): you can browse them and
  copy files out and in; berg:work never overwrites anything doing so.

## 0.1.41 – 2026-11-26

### Deutsch

- Kalender von Kollegen, die nur Frei/Gebucht freigeben: Nach einer Ablehnung liest berg:work den Kalender 15 Minuten
  nicht neu. Die Frei/Gebucht-Zeiten kommen weiter bei jedem Abgleich, und „Neu prüfen“ liest sofort.
- Stunden im Projekt ausschalten: Ohne OneDrive-Recht versucht berg:work nicht mehr zu löschen. Lehnt SharePoint das
  Löschen ab, hört das Gerät nach drei Versuchen auf.

### English

- Calendars of colleagues who only share free/busy: after a rejection berg:work does not re-read the calendar for 15
  minutes. Free/busy times still come with every sync, and “Check again” reads right away.
- Turning off hours in projects: without OneDrive permission berg:work no longer tries to delete. If SharePoint rejects
  the deletion, the device stops after three attempts.

## 0.1.40 – 2026-11-26

### Deutsch

- Teams: Ein Chat wird beim Öffnen, beim Fensterwechsel und nach dem Senden sofort gelesen. Schreibt jemand aus
  berg:work, holen die Kollegen im Team die Nachricht gleich ab. Der volle Teams-Abgleich läuft nur noch alle 5 Minuten.
- Einen Ordner mit gleichem Namen hineinziehen führt die Ordner zusammen, statt umzubenennen oder zu ersetzen. Gelöscht
  wird nur der leere Quellordner, und nur, wenn er unverändert ist.
- Tab-Leiste: Sie klappt beim Überfahren nicht mehr auf. Der volle Name steht im Tooltip, das × sitzt an der Ecke, und
  Mittelklick oder Rechtsklick schließt den Tab.
- Ein Tab, der zum Fenster wird, erscheint dort, wo man ihn loslässt. Über der Tab-Leiste losgelassen, wird er wieder
  ein Tab.
- Die Dateivorschau erscheint nur, wenn die Liste daneben breit genug bleibt.
- Geht die Antwort von Microsoft 365 unterwegs verloren, entstehen keine doppelten Planner- und To-Do-Aufgaben und keine
  doppelten Antwort- oder Weiterleitungsentwürfe mehr.
- Der Abgleich meldet „Fertig“ erst, wenn alles übernommen ist.
- Der Aktivitäten-Knopf flackert nicht mehr, und „Liste leeren“ blendet ihn sofort aus.
- Stunden im Projekt: Stellt die Verwaltung wieder auf „Nicht teilen“, entfernt jedes Gerät seine eigene Stundendatei.

### English

- Teams: a chat is read right away on opening, when switching windows and after sending. When someone writes from
  berg:work, colleagues in the team fetch the message immediately. The full Teams sync now runs only every 5 minutes.
- Dragging in a folder with the same name merges the folders instead of renaming or replacing. Only the empty source
  folder is deleted, and only if it is unchanged.
- Tab bar: it no longer expands on hover. The full name is in the tooltip, the × sits in the corner, and middle click or
  right click closes the tab.
- A tab that becomes a window appears where you let go. Let go over the tab bar and it becomes a tab again.
- The file preview only appears when the list next to it stays wide enough.
- If the response from Microsoft 365 gets lost on the way, there are no more duplicate Planner and To Do tasks and no
  duplicate reply or forward drafts.
- Sync reports “Done” only once everything has been applied.
- The activities button no longer flickers, and “Clear list” hides it right away.
- Hours in projects: when the administration switches back to “Don't share”, every device removes its own hours file.

## 0.1.39 – 2026-11-26

### Deutsch

- Stunden im Projekt: In den Einstellungen gibt es einen neuen Schalter „Stunden im Projekt“ mit „Nicht teilen“,
  „Verwaltung und Projektleitung“ und „Alle im Projekt“. Voreingestellt ist „Nicht teilen“; berg:work schreibt erst
  etwas, wenn du ihn einschaltest.
- Abgleich: Änderungen in Kalender und Planner sind nach höchstens 3 Sekunden da. Jedes Gerät schickt dabei nur eine
  Anfrage gleichzeitig an Outlook.
- Zeitbuchung, die sich mit einem anderen Termin überschneidet: Es gibt nur noch eine Warnung, und die Auswertung
  markiert die Stelle. Gelöschte Blöcke kommen nicht mehr zurück.
- Projekt aus Vorlage: Synchronisiert das Gerät die Ablage, legt berg:work die Ordner zuerst lokal an, sonst direkt in
  SharePoint. Das Protokoll enthält dabei keine Namen und Pfade.
- Protokoll: Pläne werden reihum gelesen, ohne Fehlalarm „Plan nicht lesbar“.
- berg:work startet schneller.

### English

- Hours in projects: settings have a new switch “Hours in projects” with “Don't share”, “Administration and project
  lead” and “Everyone in the project”. The default is “Don't share”; berg:work only writes anything once you turn it on.
- Sync: changes in the calendar and Planner arrive within 3 seconds. Each device sends only one request at a time to
  Outlook.
- A time booking that overlaps another event now only shows a warning, and the report marks it. Deleted blocks no
  longer come back.
- Project from a template: if the device syncs the storage, berg:work creates the folders locally first, otherwise
  directly in SharePoint. The log contains no names or paths for this.
- Log: plans are read in turn, without the false alarm “Plan not readable”.
- berg:work starts faster.

## 0.1.38 – 2026-11-26

### Deutsch

- Chat: Codeblöcke mit ``` werden als Code gezeigt, lange Einfügungen lassen sich einklappen, und „Code kopieren“
  kopiert den Block. Teams zeigt sie ebenfalls als Code.
- Bilder aus dem Chat bekommen die passende Dateiendung.
- Fertige Downloads lassen sich aus der Übertragungsliste in den Explorer, nach Outlook oder in ein Projekt ziehen.
- Dateivorschau: Text lässt sich markieren und kopieren. Bei unbekannter Endung errät berg:work das Format. CSV-Dateien
  zeigen die erste Zeile nicht mehr ungefragt als Kopfzeile; „Erste Zeile als Kopfzeile“ schaltet um.
- Strg K: Je Gruppe stehen bis zu 8 Treffer, „Alle … zeigen“ öffnet den Rest, und die Treffer lassen sich nach Art
  filtern.
- Kalender: Kollegen, die nur Frei/Gebucht freigegeben haben, zeigen ihre gebuchten Zeiten als Blöcke. Die
  Kollegenleiste kommt ohne Textzeilen aus, und Konten ohne Postfach werden nicht mehr angeboten.
- Strg- oder Umschalt-Klick, Häkchen und Auswahlrahmen öffnen die Dateivorschau nicht mehr.
- Umbenennen: Der getippte Name bleibt erhalten, auch wenn sich die Zeile währenddessen neu aufbaut.

### English

- Chat: code blocks with ``` show as code, long pastes can be collapsed, and “Copy code” copies the block. Teams shows
  them as code too.
- Images from chat get the matching file extension.
- Finished downloads can be dragged from the transfer list into Explorer, Outlook or a project.
- File preview: text can be selected and copied. For an unknown extension berg:work guesses the format. CSV files no
  longer show the first row as a header unasked; “First row as header” switches it.
- Ctrl K: up to 8 results per group, “Show all …” opens the rest, and results can be filtered by kind.
- Calendar: colleagues who only share free/busy show their booked times as blocks. The colleague list does without
  text lines, and accounts without a mailbox are no longer offered.
- Ctrl or Shift click, checkboxes and the selection frame no longer open the file preview.
- Renaming: the typed name is kept even when the row rebuilds meanwhile.

## 0.1.37 – 2026-11-26

### Deutsch

- F2 auf mehreren Dateien: Der getippte Name bleibt erhalten, auch wenn sich die Liste währenddessen neu aufbaut.
  Bisher wurden gelegentlich alle markierten Dateien nach dem alten Namen mit „(1)“, „(2)“ … umbenannt.
- „Per Mail senden“ bei Dateien öffnet den Entwurf mit der Datei als Anhang.
- Empfängervorschläge erscheinen je Adresse nur einmal, die Person vor dem Kontakt.
- Der Reiter „Dateien“ unter „Ich“ zeigt die Zahl der einzusortierenden Dateien; am Downloads-Ordner gibt es „Als
  offen zählen“.
- Windows: Ist eine Datei gerade in einem anderen Programm geöffnet, versucht berg:work Umbenennen, Verschieben und
  Papierkorb kurz selbst noch einmal. Die Meldung nennt das Programm, das die Datei sperrt, und bietet „Erneut
  versuchen“.
- Windows: Offene Projekte können im Explorer-Schnellzugriff erscheinen (Meine Einstellungen › Dieser PC).

### English

- F2 on several files: the typed name is kept even when the list rebuilds meanwhile. Previously all selected files
  were sometimes renamed to the old name with “(1)”, “(2)” ….
- “Send by email” on files opens the draft with the file attached.
- Recipient suggestions appear only once per address, the person before the contact.
- The “Files” tab under “Me” shows the number of files to sort; the Downloads folder offers “Count as open”.
- Windows: when a file is open in another program, berg:work briefly retries renaming, moving and deleting by itself.
  The message names the program that locks the file and offers “Try again”.
- Windows: open projects can appear in Explorer's Quick access (My settings › This PC).

## 0.1.36 – 2026-11-26

### Deutsch

- Wird der letzte Tab geschlossen, nimmt die Hauptansicht wieder die volle Breite ein. Bisher blieb sie halb breit.

### English

- When the last tab is closed, the main view takes the full width again. Previously it stayed half as wide.

## 0.1.35 – 2026-11-26

### Deutsch

- Planner: Dir zugewiesene oder geänderte Aufgaben sind in Sekunden da. berg:work prüft alle 15 Sekunden, liest nur
  geänderte Aufgaben und löscht dabei nie etwas. Geprüft wird nur, solange das Fenster sichtbar ist, und sofort, wenn
  du es wieder hervorholst.
- Gibt es in Microsoft 365 eine neuere Fassung einer Datei, fragt berg:work beim Öffnen: „Online öffnen“ oder „Lokal
  öffnen“.
- „Mailanhänge ablegen“: Anhänge fehlen nicht mehr, wenn das Nachholen schneller war als der Abgleich (bisher kam nur
  die .eml an).
- Gesendete Mails, auch aus Outlook, landen mit Anhängen und .eml im Ausgang des Projekts.
- Automationen ohne Projekt: Der Projektbezug kommt aus der Zuordnung. Fehlt er, steht „braucht ein Projekt“ statt
  eines roten Laufs, und ein bleibender Fehler hält die Automation nach drei Versuchen an.
- Einrichtung und Beitritt: Die Verbindungsseite bleibt stehen, bis entschieden ist, wie es weitergeht (die App blitzt
  nicht mehr kurz auf), und zeigt den Fortschritt.
- Projekte in Tabs: „In neuem Tab öffnen“, Strg Umschalt N öffnet einen Tab, ein eigenes Fenster lässt sich als Tab
  zurückholen.
- Links zwischen Kollegen funktionieren zuverlässiger, die Mail-Zahl kennt „Trotzdem zählen“, Laden zeigt eine
  gemeinsame Ladeanzeige, und Aktivitäten zeigen Details.

### English

- Planner: tasks assigned to you or changed arrive within seconds. berg:work checks every 15 seconds, reads only
  changed tasks and never deletes anything doing so. It only checks while the window is visible, and right away when
  you bring it back.
- When Microsoft 365 has a newer version of a file, berg:work asks on opening: “Open online” or “Open local”.
- “File email attachments”: attachments are no longer missing when the catch-up was faster than the sync (previously
  only the .eml arrived).
- Sent emails, also from Outlook, go with attachments and .eml to the project's outbox.
- Automations without a project: the project comes from the assignment. If it is missing, it says “needs a project”
  instead of a red run, and a lasting error pauses the automation after three attempts.
- Setup and joining: the connection page stays until it is decided how to continue (the app no longer flashes
  briefly) and shows progress.
- Projects in tabs: “Open in new tab”, Ctrl Shift N opens a tab, a separate window can be brought back as a tab.
- Links between colleagues are more reliable, the mail count knows “Count anyway”, loading shows a shared loading
  indicator, and activities show details.

## 0.1.34 – 2026-11-25

### Deutsch

- Planner: berg:work prüft alle 30 Sekunden, ob sich an den dir zugewiesenen Aufgaben etwas geändert hat, und gleicht
  dann sofort ab. Eine neue Zuweisung durch einen Kollegen ist so in Sekunden da.
- Geteilte Mail-Listen der Projekte werden nur noch geladen, wenn sie sich geändert haben (bisher 14 bis 20 Downloads
  je vollem Abgleich). Eigene Änderungen, die noch warten, gehen dabei nie verloren.

### English

- Planner: berg:work checks every 30 seconds whether the tasks assigned to you changed and then syncs right away. A new
  assignment by a colleague arrives within seconds.
- Shared project mail lists are only downloaded when they changed (previously 14 to 20 downloads per full sync). Your
  own changes that are still waiting are never lost.

## 0.1.33 – 2026-11-25

### Deutsch

- Projekt- und Bereichsfenster öffnen Dateien wieder („Öffnen“, „Im Explorer zeigen“, „Öffnen mit“), statt sie nur in
  der Vorschau zu zeigen.
- Die Anlage einer Aufgabe, die ein Kollege angehängt hat, öffnet sich wieder. Bisher kam „Datei nicht mehr
  vorhanden“, weil berg:work die Datei über die Kennung vom Gerät des Kollegen suchte statt über ihre Adresse.
- Das Protokoll nennt bei „Mailanhänge ablegen“ je Lauf, wie viele Anhänge abgelegt wurden.

### English

- Project and area windows open files again (“Open”, “Show in Explorer”, “Open with”) instead of only previewing them.
- A task attachment added by a colleague opens again. Previously it said “File no longer exists” because berg:work
  looked the file up by the ID from the colleague's device instead of its address.
- The log shows for each run of “File email attachments” how many attachments were filed.

## 0.1.32 – 2026-11-25

### Deutsch

- Als Anlage weitergeleitete Mails erscheinen als .eml und lassen sich öffnen.
- PDFs und andere Dateien, die der Absender als „inline“ markiert hat (z. B. vom iPhone), erscheinen als normale
  Anhänge. Bisher waren sie in berg:work ausgeblendet, in Outlook aber da.
- Bilder im Text bleiben im Text.

### English

- Emails forwarded as attachments show as .eml and can be opened.
- PDFs and other files the sender marked as “inline” (for example from an iPhone) show as normal attachments.
  Previously they were hidden in berg:work but visible in Outlook.
- Images in the text stay in the text.

## 0.1.31 – 2026-11-25

### Deutsch

- Planner liest gezielt: Was dir zugewiesen ist, holt eine einzige Abfrage in jedem Abgleich. Hat ein Kollege die
  projekt.json eines Projekts geändert, wird dessen Plan im selben Abgleich gelesen. Den übrigen Bestand liest
  berg:work reihum, jeden Plan spätestens alle 10 Abgleiche. Planner sollte dadurch nicht mehr bremsen.
- Ändert ein Kollege in berg:work etwas, ist es nach etwa 15 bis 30 Sekunden bei dir.
- OneNote: Die Notizbücher werden wieder abgeglichen (die Abfrage scheiterte bisher jedes Mal), und eine geöffnete
  Notiz zeigt ihren aktuellen Inhalt aus OneNote.

### English

- Planner reads selectively: what is assigned to you comes in a single query on every sync. When a colleague changed a
  project's projekt.json, its plan is read in the same sync. berg:work reads the rest in turn, each plan at least every
  10 syncs. Planner should no longer throttle.
- When a colleague changes something in berg:work, it reaches you after about 15 to 30 seconds.
- OneNote: notebooks sync again (the query failed every time so far), and an open note shows its current content from
  OneNote.

## 0.1.30 – 2026-11-25

### Deutsch

- Planner: berg:work liest die Details erledigter Aufgaben und von Plänen ohne Projekt nicht mehr jede Minute neu
  (bisher rund 100 Anfragen pro Minute). Planner bremst dadurch nicht mehr, und die Zuweisung durch einen Kollegen
  kommt ohne Verzögerung an.
- Im Protokoll-ZIP ist Microsofts Begründung bei Fehlern jetzt lesbar; bisher machte das Schwärzen sie zu einem Kürzel.

### English

- Planner: berg:work no longer re-reads the details of completed tasks and of plans without a project every minute
  (previously about 100 requests per minute). Planner no longer throttles because of it, and an assignment by a
  colleague arrives without delay.
- Microsoft's reason for errors is now readable in the log ZIP; redaction used to turn it into a short code.

## 0.1.29 – 2026-11-25

### Deutsch

- Eine Anlage an einer Aufgabe, die auf eine Datei verweist (z. B. ein Planner-Verweis eines Kollegen), öffnet berg:work
  jetzt selbst, wenn die Datei in einer Ablage liegt. Nur wenn sie nirgends in berg:work liegt, geht der Browser auf.
- Das Protokoll enthält bei Fehlern von Microsoft 365 jetzt Microsofts Begründung, ohne Adressen, Pfade, Kennungen und
  Namen.

### English

- An attachment on a task that points to a file (for example a colleague's Planner reference) now opens in berg:work
  when the file is in one of its storages. Only if it is nowhere in berg:work does the browser open.
- For Microsoft 365 errors the log now contains Microsoft's reason, without addresses, paths, IDs and names.

## 0.1.28 – 2026-11-25

### Deutsch

- Abgleich: Lehnt Microsoft 365 einen Bereich ab (z. B. weil er fehlt oder nicht erlaubt ist), lässt berg:work ihn
  einige Minuten aus, statt es bei jedem Abgleich erneut zu versuchen. Kalender und Grundbereiche werden weiter jedes
  Mal abgeglichen. Lehnt Microsoft 365 den App-Ordner ab, nutzt berg:work für den Rest der Sitzung den Ersatzordner.
- Das Löschen einer Planner-Aufgabe, die gerade jemand anders geändert hat, gelingt jetzt.
- Scheitert Umbenennen, weil die Datei in einem anderen Programm geöffnet ist, sagt berg:work das: „Nicht umbenannt –
  in einem anderen Programm geöffnet“.

### English

- Sync: when Microsoft 365 rejects an area (for example because it is missing or not allowed), berg:work skips it for
  a few minutes instead of retrying on every sync. Calendars and core areas are still synced every time. When
  Microsoft 365 rejects the app folder, berg:work uses the fallback folder for the rest of the session.
- Deleting a Planner task that someone else just changed now works.
- When renaming fails because the file is open in another program, berg:work says so: “Not renamed – open in another
  program”.

## 0.1.27 – 2026-11-24

### Deutsch

- Auch bei Aufgaben, Termin-Antworten, Chat und Mails aus Automationen schickt berg:work nichts mehr ungefragt an
  andere: Bevor Planner neuen Zuständigen eine Mail schickt oder eine Antwort an den Organisator geht, fragt berg:work
  („Planner-Mail an 1 neuen Zuständigen senden?“, „Antwort an den Organisator senden?“). Wer im Aufgaben-Fenster eine
  Person ausdrücklich wählt, hat damit schon zugestimmt. „Aufnahme anfragen“ nennt die Empfänger.
- Im Mail-Reiter steht bei jeder Mail, wo sie in Outlook liegt („In Outlook: info@… › Projekte › 26192-…“), mit „In
  Outlook öffnen“. Liegt eine Mail im Projektordner des gemeinsamen Postfachs, holt „Zurück in den Posteingang“ sie
  dorthin zurück; sie bleibt im Projekt.
- Lässt sich der Projektordner in Outlook nicht anlegen, verschiebt berg:work die Mail nicht. Sie bleibt im
  Posteingang, an der Mail stehen Grund, „Erneut versuchen“ und „Im Posteingang lassen“.
- Mails aus dem gemeinsamen Postfach legt „Mailanhänge ablegen“ samt .eml im Projektordner ab.
- Eine im Projekt geschriebene Mail steht nach dem Senden weiter im Projekt unter „Gesendet“, auch aus dem
  gemeinsamen Postfach.
- Jede Automation steht im Protokoll. Bricht sie ab, zeigt berg:work das mit „Erneut ausführen“.
- Eine gesendete Mail, die man einem Projekt zuordnet, legt ihre Anhänge und die .eml im Ausgang ab und steht im
  Projekt unter „Gesendet“. Das gilt auch für Mails, die man in Outlook „als info@“ aus dem eigenen Postfach sendet.
- Eine Mail auf Aufgaben ziehen nimmt genau die gezogene Nachricht, bei einer Konversation die neueste. Eine eigene
  Antwort, etwa auf „Wartet extern“ gezogen, steht in Notiz und Verweis der Aufgabe („gesendet am …“).
- Doppelte Pläne und Buckets beim gleichzeitigen Anlegen (0.1.26) sind behoben bei Ablage in Microsoft 365
  (SharePoint/OneDrive); bei Netzlaufwerk oder nur lokalem Ordner noch nicht.

### English

- berg:work no longer sends anything to others without asking for tasks, event responses, chat and emails from
  automations either: before Planner emails new assignees or a response goes to the organizer, berg:work asks (“Send
  Planner email to 1 new assignee?”, “Send response to the organizer?”). Explicitly choosing a person in the task window
  counts as consent. “Ask to be added” names the recipients.
- The Mail tab shows where each email is in Outlook (“In Outlook: info@… › Projects › 26192-…”) with “Open in
  Outlook”. For an email in the project folder of the shared mailbox, “Back to inbox” moves it back; it stays in the
  project.
- If the project folder cannot be created in Outlook, berg:work does not move the email. It stays in the inbox with
  the reason, “Try again” and “Keep in inbox”.
- “File email attachments” also files emails from the shared mailbox, including the .eml, in the project folder.
- An email written in a project stays in the project under “Sent” after sending, also from the shared mailbox.
- Every automation run is in the log. If one stops, berg:work shows it with “Run again”.
- A sent email assigned to a project files its attachments and the .eml in the outgoing folder and shows in the
  project under “Sent”. This also applies to emails sent in Outlook “as info@” from one’s own mailbox.
- Dragging an email onto tasks takes exactly the dragged message, for a conversation the newest one. An own reply,
  for example dragged onto “Waiting on others”, is in the task’s note and reference (“sent on …”).
- Duplicate plans and buckets on simultaneous creation (0.1.26) are fixed for storage in Microsoft 365
  (SharePoint/OneDrive); not yet for a network drive or a local-only folder.

## 0.1.26 – 2026-11-24

### Deutsch

- Projektleiste: „Alle“ ist gegliedert wie „Meine“ (aktiv, geplant, wartet, nichts offen, Erledigt). Die
  Personenauswahl daneben zeigt dieselbe Gliederung für eine Kollegin oder einen Kollegen.
- „Meine“ sortiert sofort um, wenn die einzige eigene Aufgabe erledigt ist. Jede Zeile sagt auf Wunsch, warum sie dort
  steht („Warum hier: …“). Der Erledigt-Haken beendet die Uhr auch in Projekten ohne Erledigt-Status.
- „Aufgabe erstellen“ an einer Mail fragt Projekt, Zuständige und Bucket in einem Fenster ab, ebenso „Als Aufgabe“ im
  Chat und „Neu“ ohne Projekt. Mehrere Zuständige oder niemand, Enter legt an.
- Sortierung, Ansicht, Filter und die zuletzt angesehene Stelle gelten je Fenster: Ein zweites Fenster verstellt das
  erste nicht mehr.
- Downloads sind nach Tagen gruppiert.
- Termine über Mitternacht und über mehrere Tage erscheinen wie in Outlook in Woche, Monat, Agenda und auf dem Handy.
  Ein gezogener Termin öffnet sich beim Loslassen nicht mehr.
- Alle Popups haben denselben Kopf, Schließen und Vergrößern stehen rechts.
- Tastatur: Strg F, F3 und Strg G öffnen nicht mehr die Suchleiste des Browsers, Strg J nicht dessen Downloads. Nach
  Entf auf mehreren Mails öffnet die nächste Unterhaltung.
- Handy: Hinweise mit zwei Auswegen passen ins Bild, das Filterblatt ist gegliedert wie der Filter.
- Doppelte Pläne und Buckets beim gleichzeitigen Anlegen der ersten Aufgabe auf zwei Geräten sind behoben bei Ablage in
  Microsoft 365 (SharePoint/OneDrive); bei Netzlaufwerk oder nur lokalem Ordner noch nicht.

### English

- Project list: “All” is grouped like “Mine” (active, planned, waiting, nothing open, done). The person picker next to
  it shows the same grouping for a colleague.
- “Mine” re-sorts right away when your only own task is done. Each row can tell why it is there (“Why here: …”). The
  done check also stops the clock in projects without a done status.
- “Create task” on an email asks for project, assignees and bucket in one window, as do “As task” in chat and “New”
  without a project. Several assignees or nobody; Enter creates.
- Sorting, view, filters and the last position apply per window: a second window no longer changes the first.
- Downloads are grouped by day.
- Events past midnight and over several days show like in Outlook in week, month, agenda and on the phone. A dragged
  event no longer opens when you let go.
- All popups have the same header, with close and maximise on the right.
- Keyboard: Ctrl F, F3 and Ctrl G no longer open the browser's find bar, Ctrl J not its downloads. After Delete on
  several emails the next conversation opens.
- Phone: hints with two ways out fit on screen, the filter sheet is grouped like the filter.
- Duplicate plans and buckets when two devices create the first task at the same time are fixed for storage in
  Microsoft 365 (SharePoint/OneDrive); not yet for a network drive or a local-only folder.

## 0.1.25 – 2026-11-24

### Deutsch

- Ein Mailanhang, der in einem Projektordner abgelegt wird, ist sofort da. Liegt er noch nicht im Ordner, lädt
  berg:work den Inhalt aus der Mail und öffnet ihn gleich („wird aus der Mail geladen und gleich geöffnet …“), statt
  ins Leere zu öffnen. Das gilt auch für Anhänge aus Mails, die ein Kollege im Projekt geteilt hat.
- Statt eines Windows-Dialogs oder „unerwarteter Fehler“ sagt berg:work, was los ist und was hilft: Eine Datei, die
  OneDrive noch nicht auf den PC geholt hat, zeigt berg:work selbst an; nicht lesbare eingefügte Ordner nennt es mit
  Ausweg („Ordner bitte hineinziehen statt einfügen“).
- Projektordner, die berg:work 0.1.21 an einer falschen Stelle angelegt hat, bietet es zum Verschieben an („Im
  Explorer zeigen“, „Verschieben“). Verschoben wird nur auf Klick, gleichnamige Einträge bleiben, wo sie sind.

### English

- An email attachment filed into a project folder is there right away. If it is not in the folder yet, berg:work loads
  the content from the email and opens it (“Loading … from the email, it opens in a moment”) instead of opening
  nothing. This also applies to attachments of emails a colleague shared in the project.
- Instead of a Windows dialog or “unexpected error”, berg:work says what is going on and what helps: a file OneDrive
  has not brought to the PC yet is shown in berg:work; unreadable pasted folders are named with a way out (“drag
  folders in instead of pasting”).
- Project folders that berg:work 0.1.21 created in the wrong place are offered for moving (“Show in Explorer”,
  “Move”). They move only on click; entries with the same name stay where they are.

## 0.1.24 – 2026-11-24

### Deutsch

- Termine schicken nichts mehr ungefragt an andere: Ein Termin aus einer Mail, Aufgabe oder einem Kontakt ist erst ein
  Entwurf ohne Teilnehmer („Entwurf · noch nicht in Outlook“). Absender und Empfänger der Mail stehen nur als
  Vorschlag daneben. Nach Outlook geht er erst mit „Speichern“ bzw. „Einladung senden“.
- Bevor eine Einladung, Absage oder Aktualisierung an Teilnehmer geht, fragt berg:work wie Outlook („Absage an 2
  Teilnehmer senden?“ – „Senden“ oder „Nicht senden“). Ohne Senden bleibt der Termin in Outlook, wie er ist. Das gilt
  auch für Änderungen, die vor dem Update noch warteten.

### English

- Events no longer send anything to others without asking: an event from an email, task or contact starts as a draft
  without attendees (“Draft · not in Outlook yet”). The email's sender and recipients are only offered as
  suggestions. It goes to Outlook only with “Save” or “Send invitation”.
- Before an invitation, cancellation or update goes to attendees, berg:work asks like Outlook (“Send cancellation to
  2 attendees?” – “Send” or “Don’t send”). Without sending, the event stays in Outlook as it is. This also applies to
  changes that were still waiting before the update.

## 0.1.23 – 2026-11-24

### Deutsch

- „Meine Einstellungen › Postfächer und Kalender“ stürzte bei manchen Einrichtungen ab; das ist behoben.
- Der Firmenname kommt aus Microsoft 365 statt „Mein Unternehmen“.
- Gibt Microsoft 365 einen Kalender oder ein Postfach nicht frei, steht der Grund direkt daneben (z. B. „nur
  Frei/Gebucht freigegeben“) mit „Neu prüfen“; ist die Freigabe inzwischen erteilt, verschwindet der Hinweis. Ein eben
  eingeblendeter Kollegenkalender wird sofort geprüft.
- Nach der Anmeldung im Browser erscheint „Fertig“ mit „Zurück zu berg:work“; der Knopf holt die App nach vorn.
- Der Windows-Installer erscheint in berg:work-Optik.
- Persönliche Projektkontakte sieht das Projektteam nur lesend, eine Kopie gibt es auf Wunsch.
- Alte, gelöste Mail- und Terminzuordnungen werden erst aufgeräumt, wenn alle im Projektteam mit 0.1.23 abgeglichen
  haben.
- Eine zweite Einrichtung findet berg:work auch in gefolgten SharePoint-Websites und über die Microsoft-Suche und
  zeigt, woher sie stammt.
- Vorschläge lassen sich je Punkt übernehmen oder ganz erledigen.
- Unter hoher Last oder knappem Arbeitsspeicher konnte berg:work für den Rest der Sitzung aufhören zu speichern; das ist
  behoben.

### English

- “My settings › Mailboxes and calendars” crashed for some setups; this is fixed.
- The company name comes from Microsoft 365 instead of “My company”.
- When Microsoft 365 does not share a calendar or mailbox, the reason shows right next to it (e.g. “only free/busy
  shared”) with “Check again”; once access is granted, the notice disappears. A colleague's calendar is checked as soon
  as it is shown.
- After signing in in the browser, “Done” appears with “Back to berg:work”; the button brings the app to the front.
- The Windows installer comes in the berg:work look.
- The project team sees personal project contacts read-only; a copy is made on request.
- Old, removed mail and event assignments are cleaned up only once everyone in the project team has synced with
  0.1.23.
- berg:work also finds a second setup in followed SharePoint sites and via Microsoft Search and shows where it comes
  from.
- Suggestions can be taken over item by item or completed as a whole.
- Under heavy load or low memory, berg:work could stop saving for the rest of the session; this is fixed.

## 0.1.22 – 2026-11-24

### Deutsch

- Dateien: Von Hand geänderte Dateien in einem Projektordner überschreibt berg:work nie mehr; Änderungen werden je Feld
  übernommen, eine beschädigte projekt.json bleibt unangetastet. In den Projekteigenschaften stehen die Verknüpfungen
  des Projekts, Dateien lassen sich per Rechtsklick öffnen.
- Legt jemand den Teams-Kanal oder das Notizbuch eines Projekts an, sehen die Kollegen es sofort; es wird nicht noch
  einmal angelegt, und „Neuen Chat anlegen“ erscheint nicht mehr fälschlich. Der Verweis auf Kanal und Plan in
  projekt.json heilt sich, auch wenn ein Kollege mit einer älteren Version die Datei zurückschreibt.
- Gerade angelegte Aufgaben, Listen, Kanäle und Notizbücher verschwinden nicht mehr kurz, nur weil Microsoft 365 sie
  noch nicht anzeigt.
- Abgleich im Büro: Bremst Microsoft 365 den Abruf, wartet berg:work nicht mehr, sondern holt den Rest beim nächsten
  Abgleich; Planner und Projektordner werden schneller gelesen, und ein einzelner Abgleich läuft nie unbegrenzt lange.
- Ein Projekt, eine Aufgabe oder ein Termin zeigt selbst an, ob eine Änderung noch übertragen wird oder wartet.
- Ist jemand nicht im Firmenteam, zeigt berg:work das bei ihm und beim Teambesitzer an, mit einem Knopf zum Aufnehmen.
  Nach dem Update gilt das bisher genutzte Firmenteam weiter.
- Lehnt Microsoft 365 eine Änderung ab (fehlende Freigabe), wartet sie sichtbar mit „Zugriff prüfen“, „Erneut
  versuchen“ und „Änderung verwerfen“, statt still verloren zu gehen. Solche Hinweise bleiben auch nach einem Neustart.
- Einrichtung: Fehlen Rechte, bittet berg:work den Administrator per Teams darum; zusätzliche Berechtigungen sind
  freiwillig, und eine alte Einrichtung lässt sich mit „Alte aufräumen“ archivieren.
- „Projekt löschen …“ entfernt nach Rückfrage Ordner, Daten, Plan und Outlook-Ordner; Kollegen sehen, wer was gelöscht
  hat.
- Weitere Projektordner (z. B. auf einem Netzlaufwerk) und die Unternehmensablage gelten fürs ganze Team.
- Dateien: Ist nur ein Unterordner der Bibliothek synchronisiert oder als Verknüpfung in „Eigene Dateien“ eingebunden,
  findet berg:work die Projektordner jetzt auch darin; die Zuordnung gilt je Gerät. Fehlt die Ablage auf dem PC,
  kommen die Dateien direkt aus Microsoft 365.
- Dateien wie im Explorer: Strg C legt Dateien auch für den Explorer ab, mehrere Dateien lassen sich auf einmal
  umbenennen („Name (1)“, „(2)“ …, nie überschreibend), Spaltenbreiten lassen sich ziehen und werden gemerkt, Strg A
  wählt auch in sehr großen Ordnern alles. Kopien und Downloads lassen sich abbrechen, ohne halbe Dateien.
- Aufgaben-Board und Tabellen lassen sich mit den Pfeiltasten bedienen.

### English

- Files: berg:work never overwrites files changed by hand in a project folder; changes are taken over field by field,
  and a damaged projekt.json is left untouched. Project properties list the project's links, and files can be opened
  from the context menu.
- When someone creates a project's Teams channel or notebook, colleagues see it right away; it is not created twice,
  and “New chat” is no longer offered by mistake. The channel and plan link in projekt.json heals itself, even when a
  colleague with an older version writes the file back.
- Newly created tasks, lists, channels and notebooks no longer disappear for a while just because Microsoft 365 does
  not list them yet.
- Sync in the office: when Microsoft 365 throttles, berg:work no longer waits but fetches the rest on the next sync;
  Planner and project folders are read faster, and a single sync never runs indefinitely.
- A project, task or event shows by itself whether a change is still being sent or waiting.
- When someone is not in the company team, berg:work shows it to them and to the team owner, with a button to add
  them. After the update the company team used so far stays in place.
- When Microsoft 365 rejects a change (missing permission), it waits visibly with “Check access”, “Try again” and
  “Discard change” instead of getting lost silently. These notices stay after a restart.
- Setup: when permissions are missing, berg:work asks the administrator via Teams; additional permissions are optional,
  and an old setup can be archived with “Clean up old one”.
- “Delete project …” removes folder, data, plan and Outlook folder after asking; colleagues see who deleted what.
- Additional project folders (e.g. on a network drive) and the company storage apply to the whole team.
- Files: when only a subfolder of the library is synced, or linked as a shortcut in “My files”, berg:work now finds
  the project folders inside it too; the mapping is per device. If the storage isn't on the PC, files come straight
  from Microsoft 365.
- Files like in Explorer: Ctrl C also puts files on the clipboard for Explorer, several files can be renamed at once
  (“Name (1)”, “(2)” …, never overwriting), column widths can be dragged and are remembered, Ctrl A selects everything
  even in very large folders. Copies and downloads can be cancelled without leaving half files.
- The task board and tables can be used with the arrow keys.

## 0.1.21 – 2026-11-24

### Deutsch

- Legt berg:work zu einem Projekt einen Planner-Plan an, steht er jetzt auch in den Projektdaten. Kollegen mit älterer
  Version sehen ihn, und es entsteht kein zweiter Plan für dasselbe Projekt.
- Enthält alles aus 0.1.20.

### English

- When berg:work creates a Planner plan for a project, it is now stored in the project data too. Colleagues on an older
  version see it, and no second plan is created for the same project.
- Includes everything from 0.1.20.

## 0.1.20 – 2026-11-23

### Deutsch

- Klemmt etwas, sagt berg:work, was nicht ging, warum und wer es beheben kann, und bietet gleich einen Ausweg:
  erneut versuchen, in Outlook, Planner oder Teams öffnen, an den Verwalter senden. Was Microsoft 365 abgelehnt hat,
  bleibt nicht mehr still auf dem Gerät. Gesammelt steht alles im Aktivitäten-Symbol und verschwindet, sobald es geht.
- „Neu aus Microsoft 365 laden“ im Kontomenü liest Mails, Termine, Aufgaben, Chats und Notizen neu ein. Noch nicht
  übertragene Änderungen und die Einstellungen des Geräts bleiben.
- Mehrfachauswahl wie im Explorer in allen Listen (Dateien, Mail, Aufgaben, Projekte, Kontakte, Anhänge, Suchtreffer,
  Papierkorb): Strg-/Umschalt-Klick, Strg A, Umschalt+Pfeil, Esc. Rechtsklick und Ziehen wirken auf die ganze Auswahl.
  F5 liest den Ordner neu, Sortierung bleibt gemerkt.
- Dateien: „Dieser PC“ unter „Meine Dateien“ zeigt alle Laufwerke wie der Explorer, auch USB-Sticks; ein Stick lässt
  sich anheften und auswerfen. Zwischen Laufwerken kopiert Ziehen, Umschalt verschiebt; der Fortschritt steht in der
  Übertragungsliste. Unter Windows lassen sich Dateien aus berg:work in den Explorer, auf den Desktop oder in Outlook
  ziehen (es wird kopiert).
- Die Unternehmensablage erkennt berg:work selbst aus dem synchronisierten SharePoint-Ordner („erkannt aus … ·
  ändern“); einen Ordner im Explorer wählen muss man nur noch, wenn nichts gefunden wird. Programm-, Cache- und
  Systemordner liest die Suche erst beim Öffnen.
- Der eigene Bereich und der des Unternehmens lassen sich wie Projekte in einem eigenen Fenster öffnen. Dateien von
  einem Fenster ins andere ziehen kopiert sie immer, Umschalt verschiebt; im selben Fenster gilt die Regel des Explorers.
- Dateien: Die Ordnerrolle gibt es nicht mehr, den Eingang findet berg:work über das Muster `*Eingang*` aus den
  Unternehmenseinstellungen. Ein leerer Ordner geht wie im Explorer ohne Rückfrage in den Papierkorb. Eine Mail oder
  Datei auf eine noch leere Bucket-Spalte ziehen legt die Aufgabe dort an.
- Was berg:work im Hintergrund macht, steht im Aktivitäten-Symbol oben: Abgleich, Projekte einlesen, Änderungen
  übertragen, Update, Inhaltssuche – mit Fortschritt, Fehlern und „Erneut versuchen“. Die Projektliste zeigt
  „Projekte werden eingelesen …“ statt „Keine Projekte“.
- Ordnet jemand eine Mail oder einen Termin einem Projekt zu, gilt das fürs ganze Projektteam, auch für die eigenen
  Kopien der Kollegen. Widersprüchliche Zuordnungen bleiben sichtbar, Anhänge werden nicht doppelt abgelegt.
- Verschiedene Stände im Team: Eine zweite berg:work-Einrichtung im Team wird angezeigt („Vergleichen“, „Eigene
  behalten“). Beim Beitreten wählt man je abweichender Einstellung „Firma“, „Deine“ oder „Vorschlagen“; die bisherige
  Einrichtung wird vorher gesichert und lässt sich wiederherstellen. Was ein Kollege mit einer neueren Version
  gespeichert hat, bleibt beim Speichern erhalten.
- Projekte anheften: oben in der Projektleiste, in eigener Reihenfolge, auf allen Geräten.
- Nach einem Wechsel der Hauptablage zeigt die Projektliste, welche Projekte außerhalb liegen. „Nicht mehr als Projekt
  führen“ (auch per Rechtsklick) nimmt sie nur aus deiner Liste; Ordner, Dateien, Aufgaben und Mails bleiben.
- Mail: Filter „Ohne Antwort“ für eigene Mails an Externe; Entwürfe speichern sich beim Schreiben selbst. Chat: Filter
  „Ungelesen“ und „Meine Projekte“.
- Dateiendung ändern fragt nach. Strg K öffnet eingefügte Pfade und Links.
- Aufgaben nach Fälligkeit: Board und Tabelle lassen sich nach Überfällig, Heute, Diese Woche, Später und Ohne Datum
  gruppieren, auch im Projekt. Eine Aufgabe in eine andere Gruppe ziehen setzt das Datum (mit Rückgängig).
- Aufgabenfilter (Person, Fälligkeit, Farbe) bleiben je Bereich auf diesem Gerät gemerkt. Ein aktiver Filter steht
  über der Liste, mit „Filter zurücksetzen“.
- Termine: Im Projekt schlägt der neue Termin die Objektadresse als Ort vor („aus Projekt“); zu jedem Ort öffnet
  „Karte“ die Kartensuche.
- Termine: Der Entwurf zeigt Überschneidungen mit anderen Terminen im Kalender und Zeiten außerhalb der Arbeitszeit,
  beim Verschieben kommt derselbe Hinweis mit Rückgängig – auch im Kalender eines Kollegen. Ändert man im Entwurf die
  Zeit, bleiben Titel, Ort und Teilnehmer stehen.
- Die Stempeluhr-Leiste verschwindet nicht mehr nach Downloads, Anheften und Ähnlichem; ältere offene Mails gelten
  nicht mehr plötzlich als erledigt.
- Löschen auf einem Netzlaufwerk oder USB-Stick fragt jetzt immer und löscht endgültig nur nach Bestätigung (vorher
  landete auf Netzlaufwerken nichts im Papierkorb).
- Reiter- und Projektwechsel sind wieder so schnell wie in 0.1.17.
- Chat und Kanäle: Anhänge kommen in Teams an. Dateien landen wie in Teams im OneDrive („Microsoft Teams
  Chat Files“, für die Chatmitglieder freigegeben) bzw. im Dateiordner des Kanals, Bilder stehen in der Nachricht,
  Dateien aus der Projektablage werden verlinkt. Bis Teams bestätigt, steht „Wird gesendet …“ an der Nachricht; kommt
  ein Anhang nicht an, „Nicht gesendet“ mit Grund und „Erneut senden“.
- Aufgaben je Mitarbeiter: Das Menü neben „Meine/Alle“ zeigt je Kollege die offenen und überfälligen Aufgaben und
  öffnet sie; „Zugewiesen an“ und „Nach Person“ zählen genauso. Fehlen unter „Alle“ Aufgaben aus Planner (nicht im
  Firmenteam, kein Zugriff), steht das in der Leiste mit dem Weg dorthin.
- Aufgabe aus Mail für einen Kollegen: „Aufgabe für“ bzw. „Zuweisen an“ im Menü der Mail. Geht es nicht (Planner
  des Projekts nicht lesbar, Aufgaben ausgeschaltet), sagt berg:work warum und was zu tun ist.
- Das Protokoll-ZIP erklärt jetzt auch Fehler im Team: welche Einrichtung, welche Module und persönlichen Schalter
  woher gelten, welche gemeinsame Datei mit welchem Stand gelesen oder geschrieben wurde, abgelehnte Aktionen mit
  Grund. Namen, Betreffe und Dateinamen stehen weiter nicht darin.
- Automationen überstehen einen Absturz mitten im Lauf: Nach dem Neustart wird der Lauf wiederholt, ohne doppelt
  abzulegen – was schon auf der Platte oder in SharePoint liegt, wird übernommen statt als „Name (2)“ angelegt. Lässt
  sich nicht prüfen, was schon geschehen ist (z. B. Aufgabe angelegt), fragt berg:work nach, statt blind zu wiederholen.

### English

- When something is stuck, berg:work says what failed, why and who can fix it, and offers a way out right there: try
  again, open in Outlook, Planner or Teams, send to the admin. Changes Microsoft 365 rejected no longer stay silently on
  the device. Everything is collected in the activity icon and disappears once it works.
- “Reload from Microsoft 365” in the account menu reads emails, events, tasks, chats and notes again. Changes not yet
  sent and the device’s settings stay.
- Multiple selection like Explorer in every list (files, mail, tasks, projects, contacts, attachments, search hits,
  recycle bin): Ctrl/Shift click, Ctrl A, Shift+arrows, Esc. Right-click and dragging act on the whole selection. F5
  reloads the folder, the sort order is remembered.
- Files: “This PC” under “My files” shows every drive like Explorer, USB sticks included; a stick can be pinned and
  ejected. Between drives dragging copies, Shift moves; progress shows in the transfer list. On Windows files can be
  dragged out of berg:work into Explorer, onto the desktop or into Outlook (they are copied).
- berg:work detects the company storage from the synced SharePoint folder (“detected from … · change”); choosing a
  folder in Explorer is only needed when nothing is found. Program, cache and system folders are read by search only
  when opened.
- Your own area and the company's open in a window of their own like projects. Dragging files from one window to
  another always copies them, Shift moves; within one window the Explorer rule applies.
- Files: folder roles are gone, berg:work finds the incoming folder by the pattern `*Eingang*` from the company
  settings. An empty folder goes to the recycle bin without asking, like in Explorer. Dropping a mail or file on a
  still empty bucket column creates the task there.
- What berg:work does in the background shows in the activity button at the top: sync, reading projects, sending
  changes, update, content search – with progress, errors and “Try again”. The project list says “Reading projects …”
  instead of “No projects”.
- Assigning a mail or an event to a project applies to the whole project team, colleagues' own copies included.
  Conflicting assignments stay visible, attachments are not filed twice.
- Different versions in a team: a second berg:work setup in the team is shown (“Compare”, “Keep mine”). When joining,
  you choose “Company”, “Yours” or “Suggest” for each differing setting; your previous setup is backed up first and
  can be restored. What a colleague saved with a newer version is kept when saving.
- Pin projects: on top of the project list, in your own order, on every device.
- After changing the main storage, the project list shows which projects lie outside it. “Stop treating as a project”
  (also on right-click) only takes them off your list; folders, files, tasks and mails stay.
- Mail: filter “No reply” for your own mails to external people; drafts save themselves while typing. Chat: filters
  “Unread” and “My projects”.
- Changing a file extension asks first. Ctrl K opens pasted paths and links.
- Tasks by due date: board and table can be grouped into Overdue, Today, This week, Later and No date, also inside a
  project. Dragging a task into another group sets its date (with undo).
- Task filters (person, due date, colour) are remembered per area on this device. An active filter shows above the
  list, with “Reset filters”.
- Events: inside a project a new event suggests the project's site address as location (“from project”); “Map” opens
  a map search for any location.
- Events: the draft shows overlaps with other events in the calendar and times outside working hours; moving an event
  shows the same hint with undo, also in a colleague's calendar. Changing the time in a draft keeps its title,
  location and attendees.
- The time clock bar no longer disappears after downloads, pinning and the like; older open mails no longer suddenly
  count as done.
- Deleting on a network drive or USB stick now always asks and deletes permanently only after confirmation (before,
  nothing from network drives went to the recycle bin).
- Switching tabs and projects is as fast as in 0.1.17 again.
- Chat and channels: attachments now reach Teams. Files go to OneDrive (“Microsoft Teams Chat Files”, shared with
  the chat members) or the channel's files folder like in Teams, pictures sit in the message, files from the project
  storage are linked. Until Teams confirms, the message shows “Sending …”; if an attachment doesn't arrive, “Not sent”
  with the reason and “Send again”.
- Tasks by employee: the menu next to “Mine/All” shows each colleague's open and overdue tasks and opens them;
  “Assigned to” and “By person” count the same way. If Planner tasks are missing under “All” (not in the company
  team, no access), the toolbar says so and shows the way there.
- Task from an email for a colleague: “Task for” or “Assigned to” in the email menu. If it can't be created (the
  project's Planner isn't readable, tasks are turned off), berg:work says why and what to do.
- The log ZIP now also explains problems in a team: which setup, which modules and personal switches apply and why,
  which shared file was read or written in which version, rejected actions with their reason. It still contains no
  names, subjects or file names.
- Automations survive a crash in the middle of a run: after the restart the run is repeated without filing twice –
  what is already on disk or in SharePoint is taken over instead of creating “Name (2)”. If it can’t be checked what
  already happened (e.g. a task was created), berg:work asks instead of repeating it blindly.

## 0.1.19 – 2026-11-23

### Deutsch

- Löschen: „Als Projekt“ auf einem Ordner legt ihn nicht mehr samt Inhalt in den Papierkorb. Den Downloads-Ordner
  erneut auf denselben Ordner zu setzen, verschiebt und löscht nichts mehr. Ablagen und OneDrive-Ordner selbst kommen
  nie in den Papierkorb.
- Lösch-Bremse: Ordner mit Inhalt und mehr als 20 Einträge auf einmal gehen erst nach einer Rückfrage in den
  Papierkorb. Automationen und KI-Werkzeuge löschen keine Ordner und nie mehr als 20 Einträge; was zurückgehalten
  wurde, bleibt sichtbar und steht im Protokoll.
- Mailanhänge ablegen scheitert nicht mehr am Pfad: Ein unbekannter Name wie {01_Eingang} wird als Ordner angelegt,
  `*` trifft einen vorhandenen Ordner (`*Eingang*` findet „01_Eingang“ oder „03_Eingang“). Neue Vorgabe:
  `*Eingang*/{Datum} - {Absender}`. Fehlgeschlagene Läufe lassen sich mit „Erneut ausführen“ wiederholen.
- Projekteigenschaften haben jetzt den Reiter „Automationen“ (statt „Mailanhänge“): Dort steht, welche Automationen
  in diesem Projekt wirken. Die alte persönliche Anhang-Regel legt nicht mehr zusätzlich ab.
- Dateien und Anhänge, die auf ein Projekt gezogen werden, landen im Eingangsordner (`*Eingang*`, einstellbar unter
  Unternehmenseinstellungen); fehlt er, wird „Eingang“ angelegt.
- Mail: Die neueste Mail steht nicht mehr als „(ohne Betreff)“ ohne Absender und Vorschau in der Liste.
- Aufgaben zeigen die Buckets auch, solange es noch keine Aufgaben gibt (wie Planner).
- Automationen mit großen Dateien (z. B. Access-Export bei großen Projekten) brechen nicht mehr ab und schalten sich
  nicht mehr nach fünf „fehlgeschlagenen“ Läufen selbst ab.
- Kollegen finden die Firmen-Einrichtung: Eine ältere Einrichtung im eigenen App-Ordner zieht beim Start in die
  Hauptablage. Wer den ersten Start übersprungen hat, bekommt den Hinweis „Beitreten“, sobald jemand eingerichtet hat.
  Unternehmenseinstellungen › Hauptablage › „Link für Kollegen kopieren“ hilft, wenn es trotzdem nicht klappt.

### English

- Deleting: “As project” on a folder no longer moves it and its contents to the recycle bin. Setting the Downloads
  folder to the same folder again no longer moves or deletes anything. Storage folders and OneDrive folders themselves
  never go to the recycle bin.
- Delete guard: folders with contents and more than 20 entries at once go to the recycle bin only after a question.
  Automations and AI tools do not delete folders and never more than 20 entries; whatever is held back stays visible
  and is logged.
- Filing mail attachments no longer fails on the path: an unknown name such as {01_Eingang} is created as a folder,
  `*` matches an existing folder (`*Eingang*` finds “01_Eingang” or “03_Eingang”). New default:
  `*Eingang*/{date} - {sender}`. Failed runs can be repeated with “Run again”.
- Project properties now have an “Automations” tab (instead of “Mail attachments”) showing which automations act on
  the project. The old personal attachment rule no longer files a second copy.
- Files and attachments dropped on a project go to its incoming folder (`*Eingang*`, set in company settings); if it
  is missing, “Eingang” is created.
- Mail: the newest mail no longer shows as “(no subject)” without sender and preview.
- Tasks show their buckets even before there are tasks (like Planner).
- Automations with large files (such as the Access export of large projects) no longer abort and no longer switch
  themselves off after five “failed” runs.
- Colleagues find the company setup: an older setup in the own app folder moves into the main storage at start.
  Whoever skipped the first run gets “Join” as soon as someone has set up. Company settings › Main storage › “Copy
  link for colleagues” helps if it still does not work.

## 0.1.18 – 2026-11-23

### Deutsch

- Projekte finden: Eine Projektwahl für alles, was einem Projekt zugeordnet wird (Mail, Verschieben, Aufgabe, Termin,
  Tätigkeit): tippen zum Filtern, zuletzt benutzte Projekte oben, dazu höchstens ein Vorschlag mit Begründung.
- Projekt- und Dateisuche sowie Strg K finden „Mühlenhof“ auch mit „muehlenhof“ oder „muhlenhof“, „Straße“ mit
  „strasse“ und „26-014“ mit „26014“. Die Projektsuche in der Seitenleiste geht mit ↑/↓ und Enter und findet unter
  „Meine“ auch die übrigen Projekte. Strg K zeigt ohne Eingabe die zuletzt besuchten Projekte und geöffneten Dateien.
- Mail: Nach dem Archivieren öffnet sich die nächste Mail wie nach dem Löschen. Eingefügte Empfängerlisten aus
  Outlook oder Excel werden richtig getrennt, doppelte fallen weg. Steht im Text „anbei“ und ist nichts angehängt,
  fragt Projects vor dem Senden einmal nach. Das leere An-Feld schlägt Projektrollen, Team und zuletzt
  Angeschriebene vor; beim Tippen stehen häufige Empfänger oben.
- Dateien: „Pfad kopieren“ liefert den Pfad auf diesem PC (OneDrive-Ordner oder Netzlaufwerk), bei mehreren Dateien
  einen je Zeile. Kacheln zeigen Vorschaubilder, auch für DWG und Office-Dateien.
- Aufgaben in Klartext auch am PC: „Grenzpunkte morgen @Martin #25-014“ erkennt Datum, Person und Projekt und zeigt
  sie vor dem Anlegen.
- Jede Automation hat eine Beschreibung: was sie tut, wann sie läuft und was die Einstellungen bedeuten.
- Lange Listen: Nach zwei Bildschirmhöhen erscheint unten ein Knopf „Nach oben“; Pos1 und Ende springen an den Anfang
  und ans Ende. Am Handy holt ein Tippen auf die Kopfleiste die Liste nach oben. Im Chat springt „Zu den neuesten“
  zurück zur neuesten Nachricht.
- Feiertage im Zeitsaldo: Gesetzliche Feiertage zählen von selbst als frei, ohne Eintrag im Kalender. Das Bundesland
  erkennt Projects aus der Firmenadresse in Microsoft 365, ändern lässt es sich unter Unternehmenseinstellungen ›
  Arbeitsweise. Dort lassen sich auch der 24. und 31.12. als halbe Arbeitstage einstellen.
- Tastatur: Pfeiltasten in Umschaltern, Reitern, Listen und im Zielordner-Baum; Tab bleibt im offenen Fenster.
  F5, Strg R und Strg P laden bzw. drucken nicht mehr die Oberfläche, Strg R in der Mail antwortet wie in Outlook.
- Updates: Neue Installationen bekommen Updates erst nach der Erprobung (Kanal „Stabil“), bestehende bleiben auf
  „Test“. Umschalten und zur vorigen Version zurückkehren geht im Kontomenü unter „Über berg:work Projects“. Dort
  stehen auch die Lizenzen der verwendeten Bibliotheken.
- Im Protokoll-ZIP sind Datei- und Ordnernamen, Pfade und Mailadressen weitgehend unkenntlich gemacht.
- Neu eingerichtete Büros teilen Projektmails nicht von selbst mit dem Projektteam; einschalten unter
  Unternehmenseinstellungen › Arbeitsweise.
- Android: Chat-Kopf in einer Leiste, eine Erinnerung öffnet beim Antippen ihr Ziel, Mails der letzten 30 Tage und
  ältere auf Abruf. Beendet Android die App, bleiben ungesendete Änderungen erhalten.

### English

- Finding projects: one project picker for everything that gets assigned to a project (email, move, task, event,
  activity): type to filter, recently used projects on top, plus at most one suggestion with its reason.
- Project and file search and Ctrl K find “Mühlenhof” with “muehlenhof” or “muhlenhof”, “Straße” with “strasse”
  and “26-014” with “26014”. The project search in the sidebar works with ↑/↓ and Enter and, under “Mine”, also
  finds the other projects. Ctrl K without input shows recently visited projects and opened files.
- Email: after archiving, the next email opens as after deleting. Recipient lists pasted from Outlook or Excel are
  split correctly, duplicates are dropped. If the text says “attached” and nothing is attached, Projects asks once
  before sending. The empty To field suggests project roles, the team and recent recipients; frequent recipients come
  first while typing.
- Files: “Copy path” gives the path on this PC (OneDrive folder or network drive), one per line for several files.
  Tiles show thumbnails, including DWG and Office files.
- Plain-text tasks on the PC too: “Boundary points tomorrow @Martin #25-014” recognizes date, person and project and
  shows them before the task is created.
- Every automation has a description: what it does, when it runs and what its settings mean.
- Long lists: after two screen heights a “Back to top” button appears at the bottom; Home and End jump to the start
  and the end. On the phone, tapping the title bar scrolls the list to the top. In chat, “Jump to latest” goes back
  to the newest message.
- Public holidays in the time balance: statutory holidays count as days off on their own, without a calendar entry.
  Projects detects the German state from the company address in Microsoft 365; change it under Company settings ›
  Ways of working, where 24 and 31 December can also be set as half days.
- Keyboard: arrow keys in toggles, tabs, lists and the destination folder tree; Tab stays in the open window. F5,
  Ctrl R and Ctrl P no longer reload or print the interface, Ctrl R in an email replies as in Outlook.
- Updates: new installations get updates only after testing (channel “Stable”), existing ones stay on “Test”.
  Switch, or go back to the previous version, in the account menu under “About berg:work Projects”, which also lists
  the licenses of the libraries used.
- In the log ZIP, file and folder names, paths and email addresses are largely made unreadable.
- Newly set up offices don’t share project emails with the project team on their own; turn it on under Company
  settings › Ways of working.
- Android: chat header in one bar, tapping a reminder opens its target, emails of the last 30 days with older ones on
  request. If Android closes the app, unsent changes are kept.

## 0.1.17 – 2026-11-22

### Deutsch

- Sicherheit bei Automationen: Firmen-, Vorlagen- und Projekt-Automationen laufen nur noch mit dem Konto der Person,
  die sie freigegeben hat, und nur auf deren Geräten. Ändert jemand anderes den Code oder die Rechte, gilt die
  Freigabe nicht mehr. Freigaben aus 0.1.16 müssen deshalb einmal neu erteilt werden („wartet auf Freigabe“);
  mitgelieferte Automationen mit unverändertem Code laufen weiter.
- „Mailanhänge ablegen“ legt auf Wunsch auch die Mail selbst als .eml in denselben Ordner (Schalter „Mail selbst als
  .eml mitablegen“ in der Automation). Outlook öffnet die Datei per Doppelklick.
- Vorschau für viel mehr Dateiarten: Word, Excel, PowerPoint, PDF, Bilder auch als TIFF, RAW und Photoshop, DWG und DXF,
  Mails (.eml, .msg), Schriften, Punktwolken und viele Formate für Messdaten. Was Projects selbst nicht zeigen kann,
  zeigt das Vorschaubild von Windows oder Microsoft 365.
- Suche in Dateiinhalten: Das Suchfeld der Dateien findet auch Text in Dokumenten, PDFs und Zeichnungen, gescannte
  PDFs über Texterkennung. Ein Klick auf eine Fundstelle öffnet die Vorschau an dieser Stelle. Strg K zeigt
  Treffer aus Dateiinhalten mit.
- Projekt in eigenem Fenster: Rechtsklick auf ein Projekt, Mittelklick oder Strg Umschalt N. So stehen zwei Projekte
  nebeneinander; Mails und Dateien lassen sich zwischen den Fenstern ziehen.
- Termine zählen an ihrem Tag: Ein Termin zählt erst am Tag, an dem er stattfindet, als offen; bei Serien zählt nur
  das heutige Vorkommen, und Abhaken gilt nur für dieses. Projekte, die nur spätere Termine haben, stehen unter
  „Geplant“ mit dem Datum statt einer Zahl. Ab wann Termine zählen, stellst du unter Meine Einstellungen ein.
- Mails sehen in der Vorschau aus wie in Outlook: mit Formatierung, Tabellen, Signaturen und Bildern.
- Verbindung zu Microsoft 365 stabiler: Nach Störungen wiederholt Projects Änderungen, ohne etwas doppelt anzulegen.
  Läuft die Anmeldung ab, steht oben „Neu anmelden“; fehlt eine Berechtigung, sagt ein Hinweis, welcher Bereich
  betroffen ist.
- Mail einem Projekt zuordnen geht wieder so schnell wie vor 0.1.16.
- Netzlaufwerke: Öffnen, Zeigen und Abgleich von Dateien auf einem Netzlaufwerk führen zum richtigen Ort.
- Sprache, Design und Ansichten folgen deinem Microsoft-Konto auf alle Geräte, auf Wunsch je Einstellung nur auf
  diesem Gerät.
- Am Handy bedient sich Projects wie eine Handy-App: Leisten im Daumenbereich, Wischen, langes Drücken und Blätter
  von unten.
- Bedienung: Menüs schließen beim zweiten Klick auf ihren Knopf, Rückgängig im Hinweis nimmt genau diesen Schritt
  zurück, Knöpfe lösen nicht doppelt aus. Erklärungen stehen im Tooltip. Der Reiter „Notes“ heißt jetzt „Notizen“.

### English

- Automation security: company, template and project automations now run only with the account of the person who
  approved them, and only on their devices. If someone else changes the code or the permissions, the approval no
  longer applies. Approvals from 0.1.16 therefore need to be given once more (“waiting for approval”); built-in
  automations with unchanged code keep running.
- “File email attachments” can also put the email itself as .eml in the same folder (switch “Also file the email
  itself as .eml” in the automation). Outlook opens the file with a double click.
- Preview for many more file types: Word, Excel, PowerPoint, PDF, images including TIFF, RAW and Photoshop, DWG and DXF,
  emails (.eml, .msg), fonts, point clouds and many formats for measurement data. What Projects can’t show itself is shown by the
  Windows or Microsoft 365 thumbnail.
- Search in file contents: the files search box also finds text in documents, PDFs and drawings, scanned PDFs via
  text recognition. Clicking a match opens the preview at that spot. Ctrl K includes matches from file contents.
- Project in its own window: right-click a project, middle-click or Ctrl Shift N. Two projects side by side; emails
  and files can be dragged between windows.
- Events count on their day: an event counts as open only on the day it takes place; for a series only today’s
  occurrence counts, and checking it off applies to that one. Projects with only later events are listed under
  “Upcoming” with the date instead of a number. Choose when events count in My settings.
- Emails look in the preview as they do in Outlook: with formatting, tables, signatures and images.
- More reliable connection to Microsoft 365: after hiccups Projects retries changes without creating anything twice.
  When the sign-in expires, “Sign in again” appears at the top; when a permission is missing, a notice says which area is
  affected.
- Assigning an email to a project is as fast again as before 0.1.16.
- Network drives: opening, showing and syncing files on a network drive lead to the right place.
- Language, theme and views follow your Microsoft account to all devices, per setting optionally only on this
  device.
- On the phone Projects works like a phone app: bars within thumb reach, swiping, long press and sheets from the
  bottom.
- Handling: menus close on a second click on their button, Undo in a notice undoes exactly that step, buttons don’t
  trigger twice. Explanations are in tooltips.

## 0.1.16 – 2026-11-21

### Deutsch

- Wichtig – Textdateien prüfen: Bis 0.1.15 konnten Textdateien mit Umlauten (z. B. .csv, .txt, .xml, .vcf)
  beschädigt werden, wenn sie nicht als UTF-8 gespeichert waren – etwa aus Excel oder älteren Fachprogrammen. Das
  passierte beim Hochladen, Hineinziehen, Entpacken eines ZIP und beim Bearbeiten in Projects. Aus Umlauten wurde
  dabei „�“, im Editor gespeicherte Dateien verloren außerdem ihre Windows-Zeilenenden. Ab 0.1.16 bleibt jede Datei
  Byte für Byte, wie sie ist, und der Editor speichert in der ursprünglichen Kodierung.
  So findest du betroffene Dateien: „�“ ins Suchfeld der Dateien einfügen. Für ganze Ordner gibt es ein Prüfskript,
  das nur liest – frag uns danach. Die richtige Fassung liegt meist noch an der Quelle (Explorer-Ordner, Mail, ZIP)
  oder im Versionsverlauf von OneDrive/SharePoint. In Projects geteilte Mails mit Umlauten schreibt erneutes Teilen
  richtig.
- Automationen auf vier Ebenen: persönlich, Unternehmen, Vorlage und Projekt. Eine Automation in einer Vorlage wirkt
  sofort in jedem Projekt dieser Vorlage, auch in bestehenden, und lässt sich je Projekt abschalten oder anpassen.
  Den Auslöser kannst du nachträglich umstellen. Die bisherige Anhang-Regel ist jetzt die mitgelieferte Automation
  „Mailanhänge ablegen“ – deine Einstellungen samt Ausnahmen wurden übernommen.
- ⚡ in der Titelleiste zeigt, was gerade läuft, wartet und zuletzt lief. Automationen „von Hand“ startest du per
  Rechtsklick auf Mail, Datei, Ordner oder Projekt. Dateien, die im Explorer, per Scanner oder über OneDrive
  dazukommen, lösen „Wenn eine Datei dazukommt“ aus – auf mehreren Rechnern trotzdem nur einmal.
- Laufen Automationen, die auf Ereignisse oder Zeitpläne warten, schließt das Fenster in den Infobereich statt zu
  beenden; auf Wunsch startet Projects mit dem Rechner. Beides ist je Gerät im Automationen-Fenster abschaltbar.
- Die Schnittstelle für Automationen und KI kann jetzt alles, was die Oberfläche ändert (rund 150 Operationen), und
  Automationen dürfen nur die Internet-Adressen aufrufen, die sie angeben.
- Downloads zählen als offene Punkte: Fertige Dateien im Downloads-Ordner stehen mit einer Ziffer an deinem Namen und
  am Ordner „Downloads“ unter „Meine Dateien“, bis du sie in ein Projekt verschiebst, löschst oder als erledigt
  markierst. Halbe Downloads und versteckte Dateien zählen nie. Einstellbar unter Meine Einstellungen › Downloads:
  seit Einrichtung (Standard), alle oder aus; der Ordner kommt aus dem System und lässt sich selbst wählen.
- Jeder Ordner wird nur noch einmal eingelesen und beobachtet, auch wenn er zugleich Projektordner und Teil der
  Unternehmensablage ist. Suchtreffer kommen nicht mehr doppelt, Favoriten und Auswahl gelten in beiden Ansichten,
  und große Projektordner öffnen deutlich schneller. Projects braucht dabei spürbar weniger Speicher.
- Einrichtung übernehmen: Projects fragt vorher nach und nennt die erkannte Rolle. Die Übernahme gewinnt eindeutig;
  der bisherige Verwalter bekommt einen Hinweis. Was nicht gespeichert werden konnte (fehlende Rechte, gleichzeitig
  geändert), steht als Hinweis mit „Anzeigen“ und „Kopieren“ da, statt still verloren zu gehen.
- Verwaltung der Einrichtung: Der Verwalter kann Mitverwalter benennen und die Verwaltung weitergeben. Ist sein Konto
  gelöscht, darf ein Chef übernehmen – gibt es keinen erkennbaren Chef, jeder. Wer seine Chef-Rolle verliert, bleibt
  Verwalter; anderen Chefs bietet Projects dann „Übernehmen“ an.
- Firmen-Automationen bleiben freigegeben, auch wenn der Verwalter wechselt („Freigegeben von … am …“). „Einzusortieren“
  an Firmenordnern setzt nur, wer Vorlagen ändern darf.
- Verlegst du die Hauptablage, folgen die Kollegen automatisch an den neuen Ort.
- Menüs passen in jedes Fenster, auch auf kleinen Bildschirmen: Zu lange Menüs klappen nach oben oder lassen sich
  scrollen, Untermenüs ebenso. Bisher waren untere Einträge (z. B. die Automationen) dort nicht erreichbar.
- Dateien lückenlos: Projects liest einen Ordner neu ein, wenn die Überwachung durch das System gestört war, prüft
  Netzlaufwerke und Ablagen ohne Änderungsmeldung regelmäßig nach und zeigt Ordner, die erst später angelegt werden,
  sobald es sie gibt. Bisher konnten dort Dateien fehlen, bis Projects neu gestartet wurde.
- Am Handy: Mails öffnen sich mit Zurück-Geste zur Liste, Termine lassen sich per langem Druck verschieben und
  verlängern, die Aufgaben-Tabelle zeigt die Titel wieder, und ein langer Druck auf eine Datei löst im Menü nichts
  versehentlich aus.

### English

- Important – check text files: Up to 0.1.15, text files with umlauts (e.g. .csv, .txt, .xml, .vcf) could be
  damaged if they were not saved as UTF-8 – for example from Excel or older specialist software. This happened when
  uploading, dragging in, unzipping a ZIP and editing in Projects. Umlauts turned into “�”, and files saved in the
  editor also lost their Windows line endings. From 0.1.16, every file stays byte for byte as it is, and the editor
  saves in the original encoding.
  To find affected files: paste “�” into the search field in Files. For whole folders there is a read-only check
  script – just ask us. The correct version is usually still at the source (Explorer folder, email, ZIP) or in the
  OneDrive/SharePoint version history. Sharing an affected email with umlauts again writes it correctly.
- Automations on four levels: personal, company, template and project. An automation in a template applies right
  away in every project using that template, including existing ones, and can be switched off or adjusted per project.
  You can change the trigger later. The former attachment rule is now the built-in automation “File email
  attachments” – your settings including exceptions were carried over.
- ⚡ in the title bar shows what is running, waiting and ran last. Start automations “manually” by right-clicking an
  email, file, folder or project. Files added in Explorer, by a scanner or via OneDrive trigger “When a file is added” – only
  once, even with several computers.
- While automations wait for events or schedules, closing the window keeps Projects in the notification area instead
  of quitting; if you like, Projects starts with your computer. Both can be switched off per device in the
  automations window.
- The interface for automations and AI can now do everything the app changes (about 150 operations), and automations
  may only call the internet addresses they declare.
- Downloads count as open items: finished files in the downloads folder show a number next to your name and on the
  “Downloads” folder under “My files” until you move them into a project, delete them or mark them as done. Partial
  downloads and hidden files never count. Set it under My settings › Downloads: since setup (default), all or off;
  the folder comes from the system and can be chosen yourself.
- Every folder is now read and watched only once, even when it is both a project folder and part of the company
  storage. Search results no longer appear twice, favorites and selection apply in both views, and large project
  folders open much faster. Projects also uses noticeably less memory.
- Take over setup: Projects asks first and shows the detected role. The takeover clearly wins; the previous manager
  gets a notice. Anything that couldn’t be saved (missing permissions, changed at the same time) is shown as a notice
  with “Show” and “Copy” instead of being lost silently.
- Managing the setup: the manager can name co-managers and hand over management. If their account is deleted, a boss
  can take over – and if no boss can be detected, anyone can. Someone who loses the boss role stays manager; Projects
  then offers “Take over” to other bosses.
- Company automations stay approved when the manager changes (“Approved by … on …”). Only people who may change
  templates can mark company folders as “To sort”.
- If you move the main storage, colleagues follow to the new location automatically.
- Menus fit into every window, even on small screens: menus that are too long open upwards or scroll, and so do
  submenus. Until now, lower entries (e.g. the automations) could not be reached there.
- No more missing files: Projects rereads a folder when the system’s file watching was disrupted, regularly rechecks
  network drives and storage without change notifications, and shows folders created later as soon as they exist.
  Until now, files could be missing there until Projects was restarted.
- On phones: emails go back to the list with the back gesture, events can be moved and resized with a long press, the
  task table shows titles again, and a long press on a file no longer triggers anything in the menu by accident.

## 0.1.15 – 2026-11-21

### Deutsch

- Einrichtung neu und in Ruhe: Die Hauptablage wählst du auf drei Wegen (aus euren Teams, aus den auf diesem PC
  synchronisierten Ordnern oder per Link) und bestätigst sie mit Pfad und Unterordnern. Die Einrichtung liegt in der
  Hauptablage selbst, Kollegen finden sie dort von allein. Wer zuerst einrichtet, verwaltet – bis jemand mit
  Chef-Rolle (Team-Besitzer) sie mit „Einrichtung übernehmen“ übernimmt. „Einrichtung erneut öffnen“ steht im
  Kontomenü, und alles aus der Einrichtung lässt sich später in den Einstellungen ändern.
- Firmenpostfach (info@): Projects prüft die Adresse sofort, und du wählst, was sie bei euch ist – gemeinsames
  Postfach, Weiterleitung/Verteiler, Microsoft-365-Gruppe (kommt später) oder keins. Bei Weiterleitung/Verteiler sammelt der „Firmen-Eingang“ die Mails an info@ aus deinem eigenen Posteingang – und
  zählt sie nur dort, nicht noch einmal an deinem Namen.
- Projekte: Jeder Ordner der Hauptablage ist ein Projekt, die Bezeichnung ist genau der Ordnername – in beide
  Richtungen (Umbenennen in Projects benennt den Ordner um, Umbenennen im Explorer kommt in Projects an). Nummern
  sind optional. Liegen die Projekte tiefer, stellst du die Ebenen ein; die Ebenen darüber werden Gruppen in der
  Projektleiste. Zusätzlich kann jeder eigene Projekt-Überordner hinzufügen.
- Wo Projects bisher geraten hat (Team, Kanal, Outlook-Ordner, Nummer), steht jetzt, woher es kommt, und du kannst
  es selbst wählen oder ändern. Gleich benannte Outlook-Ordner werden nur vorgeschlagen, nicht still zugeordnet.
- Ort finden: Ein Pfad oder Link in der Adresszeile, per Strg+V eingefügt, aus Mails und Chats oder auf die
  Projektleiste gezogen öffnet den Ordner – und links wandert das passende Projekt mit.
- Teams: Kanäle aller deiner Teams werden wieder erkannt, das Firmenteam steht mit Herkunft da und lässt sich
  ändern. Chats zuerst, dann Teams und Kanäle wie in Teams; Bilder, Dateien, Karten und Besprechungs-Chats werden
  angezeigt. Kanal und Projekt lassen sich selbst zuordnen oder trennen.
- Mail-Vorschau wie in Outlook: echte Darstellung mit eingebetteten Bildern (externe Bilder erst auf Wunsch),
  Einladungen mit Zusagen/Vorbehalt/Absagen, Teams-Beitreten, Termine (.ics) und Kontakte (.vcf) aus Anhängen.
- Offen-Zahl: Abhaken senkt die Zahl sofort. Eine Weiterleitung mit neuem Auftrag an dich zählt als eigener Punkt
  (änderbar je Nachricht). Mails aus dem Firmenpostfach, die dir ein Kollege weiterleitet, bleiben bei dir offen,
  auch wenn er sie in info@ abhakt. Alte Mails gelten als erledigt – die Frist stellst du selbst ein (Standard 12
  Monate); ebenso Mails von vor deinem Start mit berg:work.
- Outlook-Ordner lassen sich einem Projekt zuordnen (Rechtsklick), lösen oder ausblenden; die Ordner stehen in der
  Reihenfolge wie in Outlook. Signatur je Postfach.
- Termine: Teilnehmer aus Kollegen, Outlook-Kontakten oder per Mailadresse – mit echter Einladung und Antwortstatus.
  Kontakte ohne Mailadresse (z. B. „Auto“) stehen sichtbar am Termin. Teams-Besprechung schon beim Anlegen,
  „Beitreten“ öffnet den echten Link. Bei Serien wählst du „nur dieser“ oder „ganze Serie“.
- Kalender: 6–20 Uhr (bzw. eure Arbeitszeit) auf einen Blick, der Rest per Scrollen. Kalender von Kollegen mit
  Freigabe-Status und „um Freigabe bitten“, Frei/Gebucht ohne Freigabe. Jede Person hat ihre eigene Farbe.
  Ausstempeln vergessen? Projects fragt am nächsten Tag nach.
- f{}-Platzhalter: Im Entwurf stehen gleich die richtigen Werte, dezent markiert; ein Klick zeigt die Herkunft und
  führt zum Feld. Fehlende Werte sind deutlich markiert und lassen sich direkt nachtragen.
- Dateien: „Öffnen mit ›“ wie im Explorer, Programm-Symbole je Dateityp, Drucken, Windows-Eigenschaften, OneDrive
  „Immer auf diesem Gerät behalten“/„Speicherplatz freigeben“. Downloads und Uploads sind oben unter
  „Übertragungen“ und an der Datei zu sehen; die Liste klappt nur bei echten Downloads und Uploads auf, nicht beim
  Öffnen einer Anhang-Vorschau.
- Hauptablage auf einem Netzlaufwerk oder in einem Ordner auf diesem PC: Die Dateien der Projekte erscheinen jetzt, und
  neue Projekte bekommen ihren Ordner dort. Bisher blieben die Projektordner in Projects leer.
- Ziehen: Ein Ordner öffnet sich erst nach einer Sekunde ruhigem Verweilen. Ziehst du eine Datei direkt auf einen
  Ordner und lässt los, bleibst du, wo du warst – mit „Zu … wechseln“ in der Bestätigung. Bisher sprang die Ansicht
  kurz nach dem Loslassen manchmal doch in den Zielordner.
- Projects merkt sich je Projekt und Reiter, wo du warst (Ordner, Mail-Ordner, Kalenderwoche), dazu Scrollstellen und
  aufgeklappte Bereiche. Abgeschnittene Texte zeigen beim Darüberfahren den ganzen Text.
- Protokoll als ZIP speichern (Kontomenü und Fehlerseite) – zum Weitergeben, wenn etwas klemmt.
- Neu: Automationen (⚡ in der Titelleiste). Statt immer neuer Einzeleinstellungen beschreibt eine Automation mit
  Name, Code und Auslöser, was passieren soll – etwa bei einem neuen Projekt eine Konfigurationsdatei mit dem
  Projektnamen anlegen. Auslöser: Projekt angelegt, Aufgabe angelegt/erledigt, Datei dazugekommen, Mail eingegangen,
  Zeitplan oder von Hand. Sie laufen abgeschottet nur mit den Rechten, die ihr freigebt, mit Protokoll, Probelauf und
  „Lauf rückgängig“. Eine Anleitung zum Kopieren hilft, Automationen von einer KI schreiben zu lassen.
- Anmeldung robuster: Ohne Verbindung oder bei abgelaufener Anmeldung gehen keine Änderungen mehr verloren – sie
  warten („N Änderungen warten“) und gehen raus, sobald es wieder geht. Nimmt die IT Berechtigungen zurück, laufen
  die übrigen Bereiche weiter, und Projects sagt, was fehlt. Abmelden fragt nach: Stand als Sicherung behalten oder
  alles von diesem PC löschen; beim nächsten Anmelden mit demselben Konto wird die Sicherung angeboten. Ein anderes
  Konto bekommt nie den Stand des vorigen. Verlässt jemand das Team, wird seine Team-Rolle zurückgenommen.
- Schneller: Vorschaubilder, PDF-Seitenbilder, Mail-Inhalte und Programm-Symbole werden auf dem Gerät
  zwischengespeichert; beim Start lädt Projects weniger.

### English

- New, calmer setup: choose the main storage in three ways (from your teams, from folders synced on this PC, or by
  link) and confirm it with path and subfolders. The setup lives in the main storage itself, so colleagues find it on
  their own. Whoever sets up first manages it – until someone with the boss role (team owner) takes it over with
  “Take over setup”. “Open setup again” is in the account menu, and everything from the setup can be changed later in
  the settings.
- Company mailbox (info@): Projects checks the address right away, and you choose what it is for you – shared
  mailbox, forwarding/distribution list, Microsoft 365 group (coming later) or none. With forwarding/distribution list, the “company inbox” collects emails to info@ from your own inbox – and counts them
  only there, not again on your name.
- Projects: every folder in the main storage is a project, and its title is exactly the folder name – both ways
  (renaming in Projects renames the folder, renaming in Explorer shows up in Projects). Numbers are optional. If
  projects sit deeper, set the levels; the levels above become groups in the project sidebar. Everyone can also add
  their own project parent folders.
- Where Projects used to guess (team, channel, Outlook folder, number), it now shows where it came from, and you can
  choose or change it yourself. Outlook folders with the same name are only suggested, never assigned silently.
- Find a place: a path or link in the address bar, pasted with Ctrl+V, from emails and chats or dragged onto the
  project sidebar opens the folder – and the matching project follows on the left.
- Teams: channels of all your teams are recognised again; the company team shows where it came from and can be
  changed. Chats first, then teams and channels like in Teams; images, files, cards and meeting chats are shown.
  Channels and projects can be linked or unlinked yourself.
- Email preview like Outlook: real rendering with embedded images (external images on request), invitations with
  accept/tentative/decline, join Teams, events (.ics) and contacts (.vcf) from attachments.
- Open count: checking off lowers the number right away. A forward with a new request to you counts as its own item
  (changeable per message). Emails from the company mailbox that a colleague forwards to you stay open for you, even
  if he checks them off in info@. Old emails count as done – you choose the period (default 12 months); the same goes
  for emails from before you started with berg:work.
- Outlook folders can be assigned to a project (right-click), unassigned or hidden; folders are in the same order as
  in Outlook. Signature per mailbox.
- Events: attendees from colleagues, Outlook contacts or any email address – with a real invitation and response
  status. Contacts without an email address (e.g. “Car”) show on the event. Teams meeting right when creating, “Join”
  opens the real link. For series, choose “this one” or “whole series”.
- Calendar: 6 am–8 pm (or your working hours) at a glance, the rest by scrolling. Colleagues’ calendars with sharing
  status and “ask to share”, free/busy without sharing. Everyone has their own color. Forgot to clock out? Projects
  asks the next day.
- f{} placeholders: drafts show the right values right away, subtly marked; a click shows the source and leads to the
  field. Missing values are clearly marked and can be filled in on the spot.
- Files: “Open with ›” like in Explorer, program icons per file type, print, Windows properties, OneDrive “Always keep
  on this device”/“Free up space”. Downloads and uploads show at the top under “Transfers” and on the file;
  the list only opens by itself for real downloads and uploads, not when previewing an attachment.
- Main storage on a network drive or in a folder on this PC: project files now show up, and new projects get their
  folder there. Before, the project folders stayed empty in Projects.
- Dragging: a folder opens only after resting on it for one second. If you drag a file straight onto a folder and
  let go, you stay where you were – with “Go to …” in the confirmation. Before, the view sometimes jumped into the
  target folder shortly after letting go.
- Projects remembers per project and tab where you were (folder, mail folder, calendar week), plus scroll positions
  and expanded sections. Truncated texts show the full text on hover.
- Save the log as a ZIP (account menu and error page) – to pass on when something is stuck.
- New: automations (⚡ in the title bar). Instead of ever more individual settings, an automation describes with a
  name, code and trigger what should happen – for example, creating a configuration file with the project name for
  each new project. Triggers: project created, task created/completed, file added, email received, schedule or by
  hand. They run isolated with only the permissions you grant, with a log, a test run and “undo run”. A copyable
  guide helps to have an AI write automations.
- More robust sign-in: without a connection or with an expired sign-in, changes are no longer lost – they wait
  (“N changes waiting”) and go out once it works again. If IT revokes permissions, the other areas keep working and
  Projects says what is missing. Signing out asks: keep the state as a backup or delete everything from this PC; the
  next sign-in with the same account offers the backup. A different account never gets the previous one’s state. If
  someone leaves the team, their team role is withdrawn.
- Faster: thumbnails, PDF page images, email contents and program icons are cached on the device; Projects loads less
  at startup.

## 0.1.14 – 2026-11-20

### Deutsch

- Automatisch abgelegte Mailanhänge kommen jetzt mit Inhalt im Projektordner an. Bisher entstanden nur die Namen als
  leere Dateien (0 KB). Projects holt den Anhang erst aus Outlook und schreibt die Datei danach; klappt das nicht,
  wird nichts angelegt und der nächste Abgleich versucht es erneut.
- Schon angelegte leere Anhang-Dateien werden beim nächsten Abgleich mit dem echten Inhalt überschrieben, wenn Name und
  Mail passen. Gelöscht wird dabei nichts.

### English

- Automatically filed email attachments now arrive in the project folder with their content. Before, only the names
  appeared as empty files (0 KB). Projects now fetches the attachment from Outlook first and writes the file
  afterwards; if that fails, nothing is created and the next sync tries again.
- Empty attachment files created earlier are overwritten with the real content at the next sync when name and email
  match. Nothing is deleted.

## 0.1.13 – 2026-11-20

### Deutsch

- Mails zählen je Konversation: Weiterleitungen und Antworten in derselben Konversation sind ein offener Punkt, nicht
  mehrere. Mails, die du selbst (oder ein Postfach deines Unternehmens) geschickt hast, zählen nie als offen.
- Der Reiter Kalender zeigt die Zahl deiner Termine, die noch nicht vorbei sind, der Reiter Aufgaben die Zahl offener
  Aufgaben – aus derselben Zählung wie die Zahl am Projekt.
- Die Zahl im roten Kreis an den Reitern sitzt jetzt mittig.
- Aufgaben in einem wartenden Status mit Fälligkeit heute oder früher gelten wieder als zu tun: Sie zählen offen, das
  Projekt rückt unter „Meine“ aus „Wartet“ zu den aktiven, und die Aufgabe steht wieder bei den offenen mit dem
  Hinweis „Warten abgelaufen“. Ohne Fälligkeit bleibt sie wartend.

### English

- Emails count per conversation: forwards and replies in the same conversation are one open item, not several. Emails
  sent by you (or by one of your company's mailboxes) never count as open.
- The Calendar tab shows how many of your events are not over yet, the Tasks tab the number of open tasks – from the
  same count as the number on the project.
- The number in the red circle on the tabs is now centred.
- Tasks in a waiting status whose due date is today or earlier count as to-do again: they count as open, the project
  moves from “Waiting” to active under “Mine”, and the task is listed with the open ones, marked “Wait over”. Without
  a due date it stays waiting.

## 0.1.12 – 2026-11-20

### Deutsch

- Die Zahl der offenen Sachen je Projekt zählt jetzt auch deine Termine im Projekt (du lädst ein oder nimmst teil,
  nicht abgesagt), bis sie vorbei sind – in der Projektleiste, unter „Meine“ und in der Projektübersicht. Fährst du mit
  der Maus über die Zahl, steht dort, was sie zählt: Aufgaben, Mails und Termine.
- Ein Projekt, in dem du nur noch einen kommenden Termin hast, steht unter „Meine“ bei den aktiven.
- Machst du aus einer Mail einen Termin (Mail auf den Kalender ziehen), gilt die Mail danach als erledigt – wie schon
  bei „Aufgabe aus Mail“. Offen ist dann der Termin. Abschalten lässt sich das in den Einstellungen zum Verhalten.

### English

- The open count per project now also includes your events in the project (you organise or attend, not declined) until
  they are over – in the project sidebar, under “Mine” and in the project overview. Hover over the number to see what
  it counts: tasks, emails and events.
- A project in which you only have an upcoming event is listed as active under “Mine”.
- Turning an email into an event (dragging it onto the calendar) now marks the email as done, as “Task from email”
  already did. The event is what stays open. You can turn this off in the behaviour settings.

## 0.1.11 – 2026-11-20

### Deutsch

- Jeder Ordner in der Hauptablage ist jetzt automatisch ein Projekt – ohne Ankreuzen. Die Bezeichnung ist der
  Ordnername, so wie er im Explorer steht. Neue Ordner kommen beim nächsten Abgleich dazu, umbenannte Ordner ändern die
  Bezeichnung mit. Solange in einem Projekt nichts passiert, legt Projects in Microsoft 365 nichts dafür an (kein Plan,
  keine Datei); unter „Meine“ erscheint es erst, wenn es dort etwas für dich gibt.
- „Ordner im Explorer wählen …“ prüft einen Ordner aus einem OneDrive-/SharePoint-Sync-Ordner jetzt bei Microsoft 365,
  bevor er Hauptablage wird. Passt die Zuordnung nicht (z. B. nur ein Unterordner der Bibliothek synchronisiert), sagt
  Projects das und bittet um den Link (Rechtsklick › OneDrive › Link kopieren), statt still den falschen Ort zu nehmen.
  Gilt jetzt auch in der Ersteinrichtung.
- Findet Projects die Bibliothek einer Hauptablage nicht, zeigt es den Fehler, statt eine andere zu nehmen.
- Synchronisierte Bibliotheken stehen mit ihrem Ordner auf diesem PC in der Liste (empfohlen). Bei einem rein lokalen
  Ordner oder Netzlaufwerk steht dabei, dass nur sieht, wer denselben Pfad hat.
- IT-Anleitung: woran man nach der Freigabe erkennt, ob sie geklappt hat (Adresszeile „admin_consent=True“).

### English

- Every folder in the main storage is now a project automatically – no ticking needed. Its title is the folder name as
  shown in Explorer. New folders appear with the next sync, renamed folders rename the project. As long as nothing
  happens in a project, Projects creates nothing for it in Microsoft 365 (no plan, no file); under “Mine” it only shows
  up once there is something for you.
- “Choose folder in Explorer …” now checks a folder from a OneDrive/SharePoint sync folder with Microsoft 365 before
  making it the main storage. If the mapping doesn’t fit (e.g. only a subfolder of the library is synced), Projects says
  so and asks for the link (right-click › OneDrive › Copy link) instead of silently using the wrong place. Also in the
  first-run setup.
- If Projects can’t find the library of a main storage, it shows the error instead of picking another one.
- Synced libraries are listed with their folder on this PC (recommended). A purely local folder or network drive notes
  that only people with the same path see it.
- IT guide: how to tell after approving whether it worked (address bar “admin_consent=True”).

## 0.1.10 – 2026-11-20

### Deutsch

- Hauptablage wählen, wie man es erwartet: „Ordner im Explorer wählen …“ funktioniert jetzt überall. Liegt der Ordner
  in einem von OneDrive synchronisierten SharePoint- oder OneDrive-Ordner, nimmt Projects die Cloud-Ablage mit
  Unterordner – dann sehen alle im Team dieselbe Hauptablage. Ein anderer Ordner (lokal, Netzlaufwerk) wird direkt am
  Rechner gelesen. Danach erscheinen die vorhandenen Ordner als „Ordner ohne Projekt“.
- Alternativ einen OneDrive- oder SharePoint-Link einfügen (auch „Link kopieren“ und Browser-Adressen).
- Keine erfundenen SharePoint-Einträge mehr: zur Wahl stehen nur echte Team-Ablagen, vom OneDrive-Client
  synchronisierte Bibliotheken und dein OneDrive. Eine in 0.1.9 als Netzlaufwerk gespeicherte Hauptablage in einem
  Sync-Ordner wird von selbst auf die Cloud-Ablage umgestellt.
- Projekte wandern nicht mehr von selbst ins Archiv, wenn die Hauptablage gewechselt wird oder ein Projekt woanders
  liegt. Die Einrichtung landet in der Ablage des gewählten Teams, damit alle im Team sie bekommen.
- Projektname und -nummer werden erst beim Verlassen des Feldes gespeichert, ein leerer Name nie.
- Mail: Weiterleiten behält die Anhänge, info@ lässt sich als Firmenpostfach eintragen, Suche über alle Mails in
  Microsoft 365, ältere Mails in Projektordnern werden nachgeladen, große Anhänge (bis 150 MB) gehen mit, Unterordner
  sind sichtbar.

### English

- Choosing the main storage works as expected: “Choose folder in Explorer …” works everywhere. If the folder lies in a
  SharePoint or OneDrive folder synced by OneDrive, Projects uses the cloud library with the subfolder – then everyone
  in the team sees the same main storage. Any other folder (local, network drive) is read on the computer. Existing
  folders then show up as “folders without a project”.
- Or paste a OneDrive or SharePoint link (also “Copy link” and browser addresses).
- No more made-up SharePoint entries: only real team libraries, libraries synced by the OneDrive client and your
  OneDrive are offered. A main storage saved as a network drive in 0.1.9 that lies in a synced folder is switched to the
  cloud library automatically.
- Projects no longer move to the archive by themselves when the main storage changes or a project lives elsewhere. The
  setup is stored in the chosen team’s library so everyone in the team gets it.
- Project name and number are saved when you leave the field, an empty name never.
- Mail: forwarding keeps attachments, info@ can be entered as company mailbox, search across all mails in Microsoft 365,
  older mails in project folders load on demand, large attachments (up to 150 MB) are sent, subfolders are visible.

## 0.1.9 – 2026-11-20

### Deutsch

- Termin verschieben wie in Outlook: Tag oder Beginn ändern nimmt das Ende mit, die Dauer bleibt. Nur das Ende
  ändern ändert die Dauer. Liegt das Ende vor dem Beginn, behält Projects die alte Dauer statt einen Fehler zu
  zeigen. Gilt auch für Tätigkeiten, Arbeitszeit und nachgetragene Zeiten.
- Hat die IT nach deiner Anmeldung freigegeben (Zustimmungslink), holt Projects die zusätzlichen Rechte jetzt still
  nach – über „Neu prüfen“ und beim Start, ohne Ab- und Anmelden.
- Unter „Mitarbeiter“ erscheinen deine Kollegen jetzt auch ohne die Freigabe „Rollen aus dem Team“: aus Teams-Chats,
  Terminen und Mails mit der Firmenadresse.
- Unternehmenseinrichtung: Solange Projects die Teamrollen nicht lesen kann, darf jeder Angemeldete einrichten (vorher
  konnte es niemand). Zur Wahl stehen jetzt deine echten Teams und ihre Ablagen.
- Projekte: Ist noch keine Hauptablage gewählt, sagt Projects das und führt direkt zur Auswahl. Kann die Hauptablage
  nicht gelesen werden, steht das jetzt dort mit dem Grund.
- Im echten Betrieb erfindet Projects keine Kundenantworten, Teams-Antworten oder Ordnerinhalte mehr (das gab es nur
  für die Vorführung). Solche Einträge aus 0.1.8 werden beim Start entfernt, nichts davon geht an Microsoft 365.
- Outlook-Serien an mehreren Wochentagen (z. B. Mo + Mi) und „jeden 1. Montag“ erscheinen jetzt vollständig und
  bleiben in Outlook unverändert. Muster, die Projects nicht abbilden kann, zeigt es nur an und schreibt sie nie zurück.
- Raumbuchungen aus Outlook bleiben beim Bearbeiten erhalten. Bei Terminen, zu denen du eingeladen bist, ändert nur der
  Organisator die Zeit; als Organisator siehst du keine Zusagen-Auswahl mehr. Mehrtägige ganztägige Termine behalten
  beim Verschieben ihre Länge.
- Mail: Anhänge echter Mails werden beim Öffnen geladen (keine leeren Dateien mehr). Gesendet wird nach 10 Sekunden –
  „Rückgängig“ hält die Mail wirklich auf. Scheitert das Senden, steht sie als „Nicht gesendet“ wieder bei den
  Entwürfen. Logos aus Signaturen zählen nicht mehr als Anhang.
- Aufgaben: Zuweisungen in Planner an Kollegen, die Projects noch nicht kennt, bleiben erhalten (vorher wurden sie
  beim Bearbeiten entfernt). In Planner erledigte Aufgaben gelten auch ohne Erledigt-Spalte als erledigt; der Haken
  funktioniert auch im Teams-Standardplan. „Rückgängig“ nach dem Löschen stellt die Aufgabe auch in Planner/To Do
  wieder her. OneNote-Seiten bleiben nicht mehr leer, wenn ihr Inhalt erst später geladen wird.
- Benachrichtigungen: Der erste Abgleich meldet nicht mehr alles auf einmal, eigene To-Do-Aufgaben melden sich nicht
  als „neu zugewiesen“.
- „Abmelden“ meldet jetzt wirklich ab (vorher meldete der nächste Abgleich wieder an). Ist noch etwas nicht übertragen,
  fragt Projects vorher. In den Beispieldaten ruht der Abgleich – nichts davon geht an Microsoft 365, und echte Daten
  mischen sich nicht hinein. „Mitarbeiter hinzufügen“ gibt es nur noch in den Beispieldaten.

### English

- Moving an appointment works like Outlook: changing the day or start moves the end along and keeps the duration.
  Changing only the end changes the duration. If the end lands before the start, Projects keeps the old duration
  instead of showing an error. Same for activities, working time and added time.
- If IT approved after you signed in (consent link), Projects now picks up the extra permissions silently – via
  “Check again” and at start, without signing out and in.
- “Employees” now lists your colleagues even without the “roles from the team” approval: from Teams chats, meetings
  and mails with the company domain.
- Company setup: as long as Projects can’t read team roles, anyone signed in may set it up (before, no one could).
  Your real teams and their libraries are offered.
- Projects: without a chosen main storage, Projects says so and leads straight to choosing it. If the main storage
  can’t be read, that is shown there with the reason.
- In real use, Projects no longer makes up customer replies, Teams replies or folder contents (that was only for the
  demo). Such entries from 0.1.8 are removed at start; nothing of it goes to Microsoft 365.
- Outlook series on several weekdays (e.g. Mon + Wed) and “every first Monday” now show completely and stay unchanged
  in Outlook. Patterns Projects can’t represent are only shown and never written back.
- Room bookings from Outlook are kept when editing. For meetings you were invited to, only the organizer changes the
  time; as organizer you no longer see the response choice. Multi-day all-day events keep their length when moved.
- Mail: attachments of real mails load when opened (no more empty files). Sending happens after 10 seconds – “Undo”
  really stops it. If sending fails, the mail is back in drafts marked “Not sent”. Signature logos no longer count as
  attachments.
- Tasks: Planner assignments to colleagues Projects doesn’t know yet are kept (before, editing removed them). Tasks
  completed in Planner count as done even without a done column; the checkbox also works in the Teams default plan.
  “Undo” after deleting restores the task in Planner/To Do too. OneNote pages no longer stay empty when their content
  loads later.
- Notifications: the first sync no longer reports everything at once; your own To Do tasks no longer show up as
  “newly assigned”.
- “Sign out” now really signs out (before, the next sync signed you back in). If something hasn’t been sent yet,
  Projects asks first. With sample data the sync rests – nothing goes to Microsoft 365 and real data doesn’t mix in.
  “Add employee” is only offered with sample data.

## 0.1.8 – 2026-11-20

### Deutsch

- Nach der Anmeldung blieb das Fenster bei manchen Firmenkonten schwarz. Ursache: Konnte Projects das eigene
  Postfach beim ersten Abgleich nicht lesen, stürzte die Oberfläche ab. Das ist behoben – fehlt ein Bereich, geht es
  ohne ihn weiter, und er wird als eingeschränkt angezeigt.
- Statt eines schwarzen Fensters kommt bei einem Fehler jetzt eine Fehlerseite mit „Neu laden“, „Abmelden“,
  „Protokoll-Ordner öffnen“, „Fehlerbericht kopieren“ – und einem Update, falls es eins gibt.
- Der erste Abgleich zeigt, woran er gerade arbeitet (z. B. „Mails … 1 240“), und holt zuerst nur die letzten
  30 Tage Mail; der Rest folgt gleich danach im Hintergrund.
- Meldet sich ein anderes Konto an (z. B. zwischendurch die IT für die Freigabe) oder kommst du aus dem lokalen
  Modus, sichert Projects den alten Stand und beginnt sauber neu.
- Projects schreibt jetzt ein Protokoll `app.log` (ohne Mails, Dateien, Namen oder Passwörter) nach
  `%APPDATA%\app.bergwork.projects\` – das hilft uns, wenn doch etwas hängt.
- Nach der Microsoft-Anmeldung im Browser kommt berg:work Projects von selbst wieder nach vorn. Die Seite im Browser
  sieht jetzt nach berg:work aus und sagt, dass du den Tab schließen kannst.

### English

- After signing in, the window stayed black for some work accounts. Cause: if Projects couldn’t read your own
  mailbox during the first sync, the interface crashed. Fixed – a missing area no longer stops the rest and shows as
  limited.
- Instead of a black window, an error now shows a page with “Reload”, “Sign out”, “Open log folder”, “Copy error
  report” – and an update if one is available.
- The first sync shows what it is working on (e.g. “Mail … 1,240”) and fetches the last 30 days of mail first; the
  rest follows right after in the background.
- If a different account signs in (e.g. IT for the approval) or you come from local mode, Projects keeps a copy of
  the old state and starts cleanly.
- Projects now writes a log `app.log` (no mail, files, names or passwords) to `%APPDATA%\app.bergwork.projects\` –
  it helps us if something still gets stuck.
- After signing in with Microsoft in the browser, berg:work Projects comes back to the front on its own. The page in
  the browser now looks like berg:work and tells you that you can close the tab.

## 0.1.7 – 2026-11-19

### Deutsch

- Der Windows-Installer sieht jetzt nach berg:work aus: dunkle Kopfzeile und Seitenleiste mit Wortmarke, Texte mit
  „berg:work Projects“. Installationsordner, Verknüpfungen und Updates bleiben wie bisher.
- Der Uninstaller trägt das App-Icon statt des Standard-Symbols.
- Auf der Seite „Bereits installiert“ standen im deutschen Installer die Wörter „older“/„unknown“; sie sind jetzt
  übersetzt.

### English

- The Windows installer now looks like berg:work: dark header and sidebar with the wordmark, texts with
  “berg:work Projects”. Install folder, shortcuts and updates stay as before.
- The uninstaller shows the app icon instead of the default symbol.
- The German installer showed the words “older”/“unknown” on the “already installed” page; they are translated now.

## 0.1.6 – 2026-11-18

### Deutsch

- Anmeldung mit Firmenkonto unter Windows klappt wieder: Nach „Angemeldet“ im Browser blieb die App stumm auf der
  Startseite stehen, weil die Windows-Anmeldeinformationen den langen Anmeldeschlüssel nicht fassen konnten. Er wird
  jetzt in Teilen sicher abgelegt.
- Scheitert eine Anmeldung, steht der Grund jetzt direkt unter dem Knopf – zum Abschreiben oder Weiterschicken.
- Die App führt ein kleines Anmelde-Protokoll (auth.log im Datenordner, ohne Passwörter oder Schlüssel), damit wir
  Probleme schneller finden.

### English

- Signing in with a work account on Windows works again: after “Signed in” in the browser the app stayed silently on
  the start page because Windows Credential Manager could not hold the long sign-in key. It is now stored safely in
  parts.
- If signing in fails, the reason now appears right below the button – easy to copy or pass on.
- The app keeps a small sign-in log (auth.log in its data folder, without passwords or keys) so problems can be found
  faster.

## 0.1.5 – 2026-11-18

### Deutsch

- Muss deine IT berg:work Projects erst freigeben, sagt die App das jetzt selbst – sofort nach der Anmeldung, mit dem
  passenden Link für deine IT zum Kopieren, per Mail oder PDF.
- Sobald die IT zugestimmt hat, geht es von selbst weiter: Projects prüft im Hintergrund und meldet „Freigabe ist da –
  verbunden“. Kein zweites Anmelden nötig, auch nicht nach einem Neustart.
- Kommst du von Microsofts Seite „Genehmigung erforderlich“ zurück, bleibt die App nicht mehr stumm.
- Darfst du selbst zustimmen, geht das direkt aus der App im Browser.

### English

- If your IT has to approve berg:work Projects first, the app now tells you itself – right after signing in, with the
  right link for your IT to copy or send by mail or PDF.
- Once IT has approved, Projects continues by itself: it checks in the background and shows “Approved – connected”.
  No second sign-in needed, not even after a restart.
- Coming back from Microsoft’s “Approval required” page no longer leaves the app silent.
- If you may consent yourself, you can do so in the browser straight from the app.

## 0.1.4 – 2026-11-18

### Deutsch

- Anmelden mit Microsoft 365 geht jetzt direkt – Client-ID und eigene App-Registrierung der IT sind nicht mehr nötig.
- Verlangt deine Firma, dass die IT Apps freigibt, zeigt Projects das klar an und schickt der IT per Mail oder PDF nur
  einen Link zum Zustimmen. Danach einfach noch einmal anmelden.
- Englisch ist die Sprache, wenn das System weder Deutsch noch Englisch ist; Beispieldaten gibt es auf Deutsch und
  Englisch, Zahlen und Dateigrößen erscheinen im Format der gewählten Sprache.
- Mailentwürfe aus Vorlagen: „Werte aus dem Projekt neu einsetzen“ ändert nur die Platzhalter, mehrere Empfänger
  sind möglich.
- Hauptablage in den Unternehmenseinstellungen auch im OneDrive oder auf einem Netzlaufwerk.
- In der App heißt es jetzt „berg:work“ statt „Bergwork“.

### English

- Signing in with Microsoft 365 now works straight away – no client ID and no app registration by your IT needed.
- If your company requires IT to approve apps, Projects says so clearly and sends IT just a link to approve, by mail or
  PDF. Then simply sign in again.
- English is used when the system language is neither German nor English; sample data comes in German and English,
  and numbers and file sizes follow the chosen language.
- Mail drafts from templates: “Fill in project values again” only changes the placeholders; several recipients are
  possible.
- The main storage in the company settings can also be OneDrive or a network drive.
- The app now says “berg:work” instead of “Bergwork”.

## 0.1.3 – 2026-11-15

### Deutsch

- Neue Wortmarke „berg:work“ in Metadannye und das Werkzeichen von Projects als Zeichen und App-Symbol.

### English

- New “berg:work” wordmark in Metadannye, and the Projects Werkzeichen as mark and app icon.

## 0.1.2 – 2026-11-13

### Deutsch

- Beim Ziehen öffnet sich ein Reiter oder ein Projekt erst nach einer Sekunde Verweilen. Kurz zögern holt dich
  nicht mehr weg – fallen lassen legt ab, und du bleibst, wo du bist.
- Mit englischer Oberfläche sind die mitgelieferten Unternehmensvorlagen für Branchen jetzt auf Englisch
  (Status, Ordner, Projektvorlagen, Aufgaben, Rollen, Mailentwürfe).

### English

- While dragging, a tab or project now opens only after you hold over it for a second. A short pause no longer pulls
  you away – drop it there and you stay where you are.
- With the English interface, the included company templates for industries are now in English (status,
  folders, project templates, tasks, roles, mail drafts).

## 0.1.1 – 2026-11-13

### Deutsch

- Das Fenster passt sich beim Start an kleine Bildschirme an (z. B. Laptops mit 1366 × 768): Es ragt nicht mehr
  über den Rand, die Fensterknöpfe bleiben erreichbar.

### English

- The window now fits small screens on start (e.g. 1366 × 768 laptops): it no longer extends past the edge, and the
  window buttons stay reachable.

## 0.1.0 – 2026-11-12

### Deutsch

- Erste Testversion für den Einsatz im Büro: Projekte mit Dateien, Mail, Aufgaben, Chat, Kalender, Kontakten,
  Notes und Auswertung.
- Einrichtung beim ersten Start mit Unternehmensvorlage (allgemein oder je Branche), Ablage, Team und
  Programmen – jeder Schritt überspringbar – und ein Rundgang mit kurzen Clips (Konto › Rundgang).
- „Vollen Umfang freischalten“ zeigt, was ohne Freigabe der IT fehlt, mit Anleitung für die IT als PDF und Mail.
- Updates kommen ab jetzt direkt in der App („Update bereit – neu starten“).

### English

- First test version for use in the office: projects with files, mail, tasks, chat, calendar, contacts, notes and
  insights.
- First-run setup with a company template (general or by industry), storage, team and apps – every step
  can be skipped – and a tour with short clips (Account › Tour).
- “Unlock full scope” shows what is missing without IT approval, with a guide for IT as PDF and mail.
- Updates now arrive inside the app (“Update ready – restart”).
