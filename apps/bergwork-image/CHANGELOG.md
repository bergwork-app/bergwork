# Änderungen – berg:work Image

Versionshinweise der Desktop-App. `scripts/release.mjs` liest den Abschnitt der Version (Deutsch und English) und
schreibt ihn ins Update-Manifest; die App zeigt ihn vor dem Neustart. Ältere Stände (0.1.0) waren interne Builds
ohne Updater, noch unter der Kennung `de.fernwork.bildeditor`.

## 0.1.8 – 2026-12-31

### Deutsch

- Erste Version für den Mac, für Intel und Apple-Chips.
- Mac: Ein Doppelklick im Finder öffnet das Bild. Vor dem Beenden fragt die App nach ungespeicherten Änderungen.

### English

- First version for the Mac, for Intel and Apple chips.
- Mac: double-clicking a picture in Finder opens it. Before quitting, the app asks about unsaved changes.

## 0.1.7 – 2026-12-30

### Deutsch

- Auf großen Bildern gehen beim Malen keine Teile eines Pinselstrichs mehr verloren.
- Direkt nach dem Start geht kein Klick auf das Farbfeld und kein eingefügtes Bild mehr verloren.
- Beim Speichern siehst du den Fortschritt und kannst abbrechen. Image bleibt dabei bedienbar.
- Große Projekte zeigen beim Öffnen sofort eine Vorschau, wenn sie mit dieser Version gespeichert wurden.
- Beim Vergrößern erscheinen keine grauen Linien mehr im Bild.
- Beim Verschieben mit dem Finger bleibt das Bild dort, wo du loslässt.
- In schmalen Fenstern bleibt der Knopf zum Zuschneiden erreichbar.
- Vor dem Ersetzen der alten Datei prüft Image auch eingebettete Dateien auf Schäden.

### English

- Painting on large pictures no longer loses parts of a brush stroke.
- Right after the start, a click on the color field or a pasted picture is no longer lost.
- Saving shows its progress and can be cancelled. Image stays usable meanwhile.
- Large projects show a preview right away when opened, if they were saved with this version.
- Zooming in no longer shows grey lines in the picture.
- When you move the picture with a finger, it stays where you let go.
- The button to confirm a crop stays within reach in narrow windows.
- Before replacing the old file, Image also checks embedded files for damage.

## 0.1.6 – 2026-12-28

### Deutsch

- Das Update-Fenster zeigt lange Listen mit Bildlauf. „Jetzt neu starten“ und „Später“ bleiben immer sichtbar.
- Darstellung „System“, „Hell“ oder „Dunkel“ unter Ansicht. Voreingestellt ist „System“: Bei hell eingestelltem System ist Image jetzt hell.
- Beim Hochskalieren zeigt Image an, wie lange es voraussichtlich noch dauert.
- Die Objektauswahl funktioniert jetzt auch unter Windows und lässt sich abbrechen.
- Objektauswahl: Ein Rahmen wählt jetzt das Objekt darin aus.
- Linux: Die Objektauswahl braucht deutlich weniger Speicher und stürzt unter Ubuntu 24.04 nicht mehr ab.
- Entfernen arbeitet jetzt ohne KI-Modell, weil dessen Lizenz die Nutzung nicht erlaubt.
- Nach einem Absturz zeigen auch sehr große Bilder sofort alle wiederhergestellten Änderungen.
- Nach dem Wiederherstellen eines sehr großen Bildes schlägt das Sichern nicht mehr fehl.
- Photoshop-Dateien: RGB-Farben mit eingebettetem Profil stimmen. Gedrehter, gespiegelter und fetter Text, Masken und verformte Ebenen bleiben beim Speichern an ihrem Platz.
- WebP-Fotos vom Handy stehen richtig herum.
- Windows: Kopierte Bilder lassen sich aus mehr Programmen einfügen.
- Ebenen lassen sich auch in sehr große Projekte ziehen, mit ihren Bildern und Schriften.
- Reparieren, Weichzeichnen und Stempeln gehen auch auf sehr großen Leinwänden. Ist beim Stempeln die Maske ausgewählt, sagt Image das.
- Strg+S sichert auch aus den Feldern der Textleiste.
- Entf auf einer schon leeren Stelle legt keinen leeren Schritt mehr an.
- Zahlenfelder zeigen auf Deutsch ein Komma und nehmen Komma und Punkt. Schriftschnitte heißen „Fett“ und „Kursiv“.

### English

- The update window shows long lists with a scrollbar. “Restart now” and “Later” always stay in sight.
- Appearance “System”, “Light” or “Dark” in the View menu. “System” is the default: with a light system, Image is now light.
- Image shows the estimated time remaining while upscaling.
- Object Selection now works on Windows and can be cancelled.
- Object Selection: a box now selects the object inside it.
- Linux: Object Selection needs far less memory and no longer crashes on Ubuntu 24.04.
- Remove now works without the AI model, because its licence does not permit the use.
- After a crash, very large pictures show all recovered changes right away.
- Saving no longer fails after recovering a very large picture.
- Photoshop files: RGB colors with an embedded profile are right. Rotated, mirrored and bold text, masks and warped layers keep their place when saved.
- WebP photos from phones are the right way up.
- Windows: copied pictures can be pasted from more programs.
- Layers can be dragged into very large projects too, with their pictures and fonts.
- Healing, blurring and cloning work on very large canvases too. If the mask is selected while cloning, Image says so.
- Ctrl+S also saves from the fields of the text bar.
- Delete on an area that is already empty no longer adds an empty step.
- Number fields take a comma or a point. In German they show a comma, and font styles have German names.

## 0.1.5 – 2026-12-27

### Deutsch

- „Sichern“ ersetzt die bisherige Datei erst, wenn die neue vollständig geprüft ist. Beim Schließen mit ungesicherten Änderungen fragt die App nach, nach einem Absturz bietet sie an, die Arbeit wiederherzustellen.
- Projekte mit Schlagschatten und anderen Effekten zeigen nach dem Öffnen sofort ihr Bild.
- Projekte aus einem PNG ohne Transparenz lassen sich wieder öffnen, auch mit 0.1.3 gesicherte.
- Reparaturpinsel, Stempel und die übrigen Werkzeuge gehen auch in gespeicherten und wieder geöffneten Projekten.
- Fotos mit „Öffnen …“ (Strg+O) oder dem Ordner-Symbol öffnen: Das Projekt heißt wie das Foto, „Sichern“ schlägt eine eigene .fwimg-Datei vor, und das Foto selbst bleibt unverändert.
- „Bildgröße“ nimmt Formen, Text und Masken richtig mit.
- Farbflächen, Masken und vergrößerte Bilder laufen am Rand nicht mehr durchsichtig aus.
- Das Farbfenster ändert nur noch das Projekt, zu dem es gehört.
- Projekte aus Photoshop-Dateien behalten beim Wiederöffnen ihre Ordner, Schnittmasken und Einstellungen.
- Text aus Photoshop-Dateien lässt sich verschieben, drehen und spiegeln.
- Beim Verschieben bleiben Größe und Winkel einer Ebene genau gleich.
- Strg+S sichert auch, während du Text tippst.
- Entf löscht bei aktiver Auswahl nur deren Inhalt, nie die ganze Ebene.
- Einfügen nach einem abgebrochenen Dateidialog fügt die kopierte Form ein, kein altes Bild.
- Bei vielen offenen Projekten bleibt der gewählte Reiter samt Schließen-Knopf sichtbar. Die Dateiauswahl zeigt nur Formate, die die App öffnen kann.
- Neue dunkle Darstellung „Graphit“.
- Neue Schrift für „berg:work“ und ein neues Zeichen für Image, auch in der Taskleiste.
- KI-Entfernen und KI-Hochskalieren brauchen viel weniger Arbeitsspeicher und geben ihn danach wieder frei.
- Beim Laden eines KI-Modells läuft die Anzeige mit, und „Abbrechen“ beendet zuerst nur das Laden.
- „Über“ zeigt die Version.
- KI-Hochskalieren nennt die Ebene, die es bearbeitet, und macht den Rand durchsichtiger Ebenen nicht mehr dunkel.
- KI-Hochskalieren geht jetzt auch bei kleinen Bildern mit ungerader Seitenlänge.
- „Entfernen“ arbeitet mit dem sichtbaren Bild: Mehrere Objekte lassen sich nacheinander entfernen.
- KI-Entfernen füllt auch große Gegenstände auf Handyfotos passend zur Umgebung und ist dabei viel schneller.
- KI-Entfernen und KI-Hochskalieren nehmen Fotos bis 13 Megapixel. Aus größeren Bildern entfernt die App ohne KI.
- Linux: Einfügen bei leerer Zwischenablage beendet die App nicht mehr.
- Linux: Datei-Dialoge schlagen den eigenen Ordner vor.
- Windows: Sichern geht auch auf Netzlaufwerken, auf denen man Dateien nur ändern darf.
- Windows: Updates bleiben nicht mehr stehen, wenn ein anderes Programm die alte Datei kurz festhält.
- „Jetzt neu starten“ sagt immer, was passiert, auch wenn das Update nicht startet. Image bleibt dann offen, und ein zweiter Versuch geht sofort.

### English

- “Save” replaces the previous file only after the new one has been fully checked. Closing with unsaved changes asks first; after a crash, the app offers to restore your work.
- Projects with drop shadows and other effects show their picture right after opening.
- Projects made from a PNG without transparency open again, including those saved with 0.1.3.
- The healing brush, the clone stamp and the other tools work in saved and reopened projects too.
- Open photos with “Open” (Ctrl+O) or the folder icon: the project is named after the photo, “Save” suggests a separate .fwimg file, and the photo itself stays unchanged.
- “Image Size” takes shapes, text and masks along correctly.
- Color areas, masks and enlarged pictures no longer fade out at their edges.
- The color window changes only the project it belongs to.
- Projects made from Photoshop files keep their folders, clipping masks and settings when reopened.
- Text from Photoshop files can be moved, rotated and flipped.
- Moving a layer keeps its size and angle exactly.
- Ctrl+S also saves while you are typing text.
- With an active selection, Delete clears only its content, never the whole layer.
- Pasting after a cancelled file dialog pastes the copied shape, not an old picture.
- With many open projects, the chosen tab and its close button stay visible. The file chooser shows only formats the app can open.
- New dark look “Graphite”.
- New lettering for “berg:work” and a new mark for Image, in the taskbar too.
- AI Remove and AI Upscale use much less memory and release it afterwards.
- While an AI model is loading, its progress moves, and “Cancel” first ends only the download.
- About shows the version.
- AI Upscale names the layer it works on and no longer darkens the edge of transparent layers.
- AI Upscale now also works on small pictures with an odd width or height.
- “Remove” works on the visible picture: you can remove several objects one after another.
- AI Remove also fills large objects in phone photos to match their surroundings, and much faster.
- AI Remove and AI Upscale take photos up to 13 megapixels. In larger pictures, the app removes objects without AI.
- Linux: pasting with an empty clipboard no longer closes the app.
- Linux: file dialogs suggest your own folder.
- Windows: saving also works on network drives where you may only change files.
- Windows: updates no longer stall when another program briefly holds the old file.
- “Restart now” always says what is happening, even when the update does not start. Image then stays open, and you can try again right away.

## 0.1.3 – 2026-12-22

### Deutsch

- Fenster wie „Exportieren“, die Befehlsliste und die Textleiste gehen jetzt immer auf, auch auf langsamen Rechnern und während die Ansicht noch zoomt. Vorher konnten sie ausbleiben.
- Der Windows-Installer spricht Deutsch, wenn Windows auf Deutsch eingestellt ist, sonst Englisch.

### English

- Windows such as "Export", the command list and the text bar now always open, also on slow computers and while the view is still zooming. Before, they could fail to appear.
- The Windows installer speaks German when Windows is set to German, English otherwise.

## 0.1.2 – 2026-12-21

### Deutsch

- „KI-Assistent verbinden“ im Menü: Claude Code, Codex, Claude Desktop oder VS Code arbeiten mit berg:work Image auf diesem Rechner, ohne Server.
- Für Agenten auch über die Befehlszeile: `--mcp-install`, `--mcp-status`, `--mcp-uninstall`.
- Fehlerbericht und Rückmeldungen aus Agentenprüfungen verbessert.

### English

- "Connect AI assistant" in the menu: Claude Code, Codex, Claude Desktop or VS Code work with berg:work Image on this computer, without a server.
- For agents on the command line too: `--mcp-install`, `--mcp-status`, `--mcp-uninstall`.
- Bug report and findings from agent checks improved.

## 0.1.1 – 2026-12-21

### Deutsch

- Erste Testversion mit Updates aus der App: Ist eine neue Version geladen, erscheint unten rechts „Update bereit – neu starten“.
- Neue Kennung `app.bergwork.image`. Einstellungen und Zwischenspeicher einer älteren Testinstallation werden beim ersten Start übernommen.
- Installer für Windows (je Benutzer, ohne Adminrechte) und Linux (AppImage, .deb), mit Lizenz-Kurzfassung.

### English

- First test version with updates from inside the app: once a new version is downloaded, "Update ready – restart"
  appears in the bottom right corner.
- New identifier `app.bergwork.image`; settings and caches of an older test installation are taken over on the first start.
- Installers for Windows (per user, no admin rights) and Linux (AppImage, .deb), with a short licence summary.
