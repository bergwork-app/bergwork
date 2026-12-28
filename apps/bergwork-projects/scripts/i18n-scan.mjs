// Findet hart kodierte deutschsprachige Texte in src/**/*.ts(x) (ohne i18n-Dateien, Beispieldaten, Tests).
// Aufruf: node scripts/i18n-scan.mjs [--json] [pfad…]   – Ausnahme im Code: Kommentar `i18n-ignore` in derselben oder
// der Zeile davor, für Blöcke `i18n-ignore-start` … `i18n-ignore-end` (nur für Daten, Protokolltexte, Dateinamen).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP = fileURLToPath(new URL("../", import.meta.url));

/** Dateien, deren Texte Daten sind (Beispieldaten, simulierte Microsoft-Daten) oder die Übersetzungen enthalten. */
export const EXCLUDE = [
  /^src\/vendor\//,
  /^src\/i18n\//,
  /\.test\.tsx?$/,
  /^src\/domain\/seed[^/]*\.ts$/,
  /^src\/domain\/insights-seed\.ts$/,
  /^src\/graph\/mock\//,
  /^src\/graph\/testing\.ts$/,
  /^src\/demo\//, // Inhalte der Beispieldateien je Beispielmandant (wie Beispieldaten)
];

const UMLAUT = /[äöüÄÖÜß]/;
// auch englische Wörter – zählen nicht als Hinweis auf Deutsch
const AMBIGUOUS = new Set(["Apr", "April", "Art", "Aug", "August", "Bild", "Budget", "Dez", "Do", "Element", "Feb", "Feld", "Filter", "Foto", "Fotos", "Info", "Jan", "Jul", "Jun", "Land", "Mai", "Mo", "Mobil", "Mär", "Name", "Nov", "November", "Okt", "Optional", "Pause", "Person", "Plan", "Recht", "Sep", "September", "So", "Standard", "Start", "Status", "System", "Tag", "Team", "Teams", "Text", "also", "gar", "hat", "man", "optional", "um", "will"]);
// typisch deutsche Wortendungen
const SUFFIX = /\b[A-Za-z]{3,}(?:ung|ungen|keit|heit|lich|liche|lichen|ieren|iert)\b/;
const NOT_SUFFIX = /\b(?:young|strung|sung|hung|among)\b/i;
// großgeschriebene Wörter mit typisch deutschen Wortstämmen (Komposita wie „Dateiordner“, „Projektablage“)
const STEM = /\b[A-ZÄÖÜ][a-zäöüß]*(?:[Dd]atei|[Oo]rdner|[Aa]ufgabe|[Pp]rojekt|Termin(?!al)|[Kk]ontakt|[Nn]otiz|[Nn]achricht|[Aa]rbeit|[Ee]instell|[Ss]peicher|[Aa]blage|[Kk]onto|[Aa]nmeld|[Aa]nsicht|[Vv]orlage|[Ee]intrag|[Ff]reigabe|[Rr]echnung|[Ll]eistung|[Pp]apierkorb|[Ee]ntwurf|[Aa]nhang|[Kk]alender|[Pp]ostfach|[Bb]esprech|[Ww]oche|[Mm]itarbeit|[Uu]nternehm|[Ee]rledig|[Bb]earbeit)/;
// Häufige deutsche Wörter, die in englischen Texten nicht vorkommen (Groß-/Kleinschreibung beachtet).
const WORDS = new Set(
  `und oder nicht mit der die das den dem des ein eine einen einem einer kein keine keinen ist sind wird werden wurde von zu zum zur im auf aus nach bei bis noch schon alle alles
  Alle Neu Neue Neuer Neues neu neue neuer Datei Dateien Ordner Aufgabe Aufgaben Projekt Projekte Projekten Kalender Kontakt Kontakte Notiz Notizen Termin Termine Ansicht Suche Suchen
  Einstellungen Speichern Abbrechen Bearbeiten Umbenennen Kopieren Einfügen Ausschneiden Zeit Zeiten Heute Gestern Morgen Woche Monat Jahr Tag Tage Stunde Stunden Minuten
  Unternehmen Mitarbeiter Vorlage Vorlagen Antworten Weiterleiten Senden Entwurf Entwürfe Anhang Anhänge Erledigt Offen Beschreibung Neuen Keine Kein Ein Eine Der Die Das
  Mit Ohne ohne Von Nach Bis Als als Hinzufügen Entfernen Anlegen Erstellen Anzeigen Ausblenden Alles Nichts Wählen Auswählen Datum Uhrzeit Ort Teilnehmer Betreff Nachricht
  Nachrichten Kanal Kanäle Seite Seiten Abschnitt Notizbuch Freigeben Teilen Herunterladen Hochladen Verschieben Liste Tabelle Spalte Spalten Zeile Filter Sortieren Gruppieren
  Benutzer Person Personen Konto Abmelden Anmelden Fehler Unbekannt Weiter Zurück Fertig Schließen Hilfe Wiederholen Rückgängig Gelöscht Papierkorb Favoriten Zuletzt Verlauf
  Status Priorität Fällig Zuständig Erinnerung Wiederholung Ganztägig Privat Wichtig Ungelesen Gelesen Markieren Archiv Archivieren Postfach Posteingang Gesendet Ordnern
  Aufgabenliste Bereich Bereiche Reiter Leiste Vorschau Öffnen Pause Ende Start Beginn Dauer Gesamt Summe Betrag Budget Stundensatz Abrechnung Rechnung Auswertung Bericht
  Mehr Weniger weitere Weitere einblenden ausblenden anzeigen öffnen erstellen löschen Löschen Datum Uhr Tätigkeit Arbeitszeit Wartet Persönlich Freigabe Rolle Rollen
  Synchronisation Synchronisieren Verbindung Verbunden Getrennt Anmeldung Sprache Darstellung Hell Dunkel System Tastenkürzel Befehle Befehl Ergebnis Ergebnisse Treffer
  auch nur wie wenn dann vom beim über unter wieder hier dort jetzt bitte mehr etwas ihre sein seine meine mein dein deine dir mich mir uns euch wir ihr sie er es man sich gibt hat haben kann können muss müssen soll sollen darf dürfen will wollen gerade bereits immer nie nichts etwa dass weil obwohl damit sowie sondern aber doch also nun sonst ganz gar eher erst zuerst zuletzt gleich sofort später früher vorher nachher heute morgen gestern zwischen gegen ohne durch um vor hinter neben während seit statt trotz wegen innerhalb außerhalb oben unten rechts vorne hinten
  erwartet unbekannt unbekanntes unbekannte mitliefern mindestens höchstens Zahl Text Zeitpunkt gültig ungültig Feld Felder Wert Werte Eintrag Einträge Element Elemente Objekt Objekte Inhalt Inhalte Größe Name Namen Titel Typ Art Farbe Farben Symbol Symbole Bild Bilder Foto Fotos Plan Pläne Angebot Firma Adresse Telefon Mobil Straße Stadt Land
  Archivierte Archivierten Erledigte Offene Gelöschte Ausgewählte Ausgewählt ausgewählt gewählt gespeichert gelöscht geändert angelegt erstellt entfernt hinzugefügt verschoben kopiert eingefügt geöffnet geschlossen gesendet empfangen markiert zugeordnet erledigt offen fehlt fehlen läuft laufend wartet beendet pausiert gestartet abgeschlossen synchronisiert verbunden getrennt verfügbar möglich nötig erforderlich optional Standard
  Beispiel Beispiele Hinweis Warnung Achtung Info Information Anleitung Rechte Recht Berechtigung Berechtigungen Zugang Zugriff Zugänge Freigaben Schnittstelle Gerät Geräte Rechner Programm Programme Speicherort Ablage Laufwerk Pfad Datei- Mail- Projekt- Aufgaben- Termin- Kontakt-
  Jan Feb Mär Apr Mai Jun Jul Aug Sep Okt Nov Dez Januar Februar März April Juni Juli August September Oktober November Dezember Montag Dienstag Mittwoch Donnerstag Freitag Samstag Sonntag Mo Di Mi Do Fr Sa So
  Vorname Nachname Anrede Herr Frau Kunde Kunden Auftraggeber Bauherr Ansprechpartner Mitarbeiterin Kollege Kollegen Leitung Projektleitung Team Teams Gruppe Gruppen
  Wochen Monate Jahre Tagen Wochenende Werktag Feiertag Urlaub Krank Abwesend Abwesenheit Anwesend Soll Ist Pausen Überstunden Stundenzettel
  Vorgang Vorgänge fehlgeschlagen erfolgreich Erfolg Fehlschlag abgelehnt bestätigt Bestätigung erlaubt verboten gesperrt entsperrt aktiv inaktiv aktiviert deaktiviert sichtbar unsichtbar privat öffentlich geteilt
  neu neuer neues alt alte alter altes klein groß kurz lang leer voll erste erster letzte letzter nächste nächster vorige voriger andere anderer anderes eigene eigener eigenes gemeinsam gemeinsame
  Nicht nicht Umbenannt umbenannt Zugewiesen zugewiesen Kopie Freigegebene Dokumente Antwort Antworten Danke danke Vollzugriff Adminrollen Konversation Konversationen Tel eingerichtet
  Kontaktlisten besprechen eingestempelt Zustimmungsanfrage Verweis Zitat Segment Segmente Arbeitstag Arbeitstage Unbekanntes Unbekannter Konflikt Klasse Raum gebucht freigegeben
  Kosten Abgerechnet Kommentar Klartext Werkzeug Dieser Diese Dieses je unbearbeitete gefunden Kleiner Besprechungsraum Preisliste Gebühren Mails
  Unbenannt Dokument Bild Grafik Arbeitsmappe Textdokument Punktwolke Quartal Besitzer Abgeschlossen Erstellt Wiederhergestellt Nein Eckdaten Netzlaufwerk
  Projektname Projektnummer Fenster Leer Niemand Aus Nummer Fortschritt Abgabe Vorlagenname Entpacken Herkunft Platzhalter Absender Eingang Ausgang Kennzeichnen
  Gekennzeichnet Signaturen Regeln Allen Mitglieder Angeheftet Projekttermine Endtag Erweitern Meine Extern Anrufen Organisation Aktionen Arbeitet Eingestempelt Keins
  Projektteam Verweise Zuordnen Auswahl Stempeluhr Widerrufen Bucketklasse Ziel Suchbegriff Adressen Telefonnummern Anschrift Eingabe Zeitsegment Typ Soll
  am ab zum zur KW bzw usw ggf inkl zzgl Strg Entf Umschalt Leertaste Klick Doppelklick Ziehen
  Zeile Zeilen Seite Abschnitte Notizbücher Kategorie Kategorien Markierung Kennzeichnung Wichtigkeit Lesebestätigung Signatur Vorlage`.split(/\s+/).filter((w) => w && !AMBIGUOUS.has(w)),
);

// Kein Text für Menschen: Pfade, E-Mail-Teile, HTML-Schnipsel, Platzhalter der Vorlagensprache (f{rollen.x.name})
const NOT_TEXT = /^(?:\/|<[^>]+>$|[\w.-]*@[\w.-]*$)|f\{|^\.?(?:variablen|rollen|projekt|ich)\.|^\.name\}?$/;

export function looksGerman(text) {
  const t = text.trim();
  if (!/[A-Za-zÄÖÜäöüß]{2}/.test(t) || NOT_TEXT.test(t)) return false;
  if (UMLAUT.test(t) || t.includes("„") || STEM.test(t)) return true; // „ = deutsche Anführungszeichen
  if (SUFFIX.test(t) && !NOT_SUFFIX.test(t)) return true;
  // Bezeichner, Pfade, CSS, URLs, Schlüssel – außer deutschen Komposita wie „Teams-Besprechung“
  if (/^[\w.:/#?=&%$@*+-]+$/.test(t) && !WORDS.has(t) && !/^[A-ZÄÖÜ][a-zäöüß]+(-[A-ZÄÖÜ][a-zäöüß]+)+$/.test(t)) return false;
  return t.split(/[^A-Za-zÄÖÜäöüß]+/).some((w) => WORDS.has(w));
}

const NON_UI_CALLS = new Set(["t", "tr", "kbd", "setAttribute", "getAttribute", "removeAttribute", "hasAttribute", "toggleAttribute", "require", "import", "querySelector", "querySelectorAll", "closest", "matches", "getItem", "setItem", "removeItem", "addEventListener", "removeEventListener", "getPropertyValue", "setProperty", "createElement", "invoke", "console.log", "console.error", "console.warn", "console.info", "console.debug", "localeCompare", "Intl.Collator", "Intl.DateTimeFormat", "Intl.NumberFormat"]);
const NON_UI_ATTRS = new Set(["className", "class", "id", "key", "href", "src", "type", "role", "name", "htmlFor", "style", "data-testid", "rel", "target", "accept", "autoComplete", "inputMode", "pattern", "lang", "dir"]);

function calleeName(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    const left = calleeName(expr.expression);
    return left ? `${left}.${expr.name.text}` : expr.name.text;
  }
  return "";
}

function skip(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) return true;
  if (ts.isLiteralTypeNode(p)) return true;
  if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name === node) return true;
  if (ts.isElementAccessExpression(p) && p.argumentExpression === node) return true;
  if (ts.isJsxAttribute(p) && NON_UI_ATTRS.has(p.name.getText())) return true;
  if (ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent) && NON_UI_ATTRS.has(p.parent.name.getText())) return true;
  if (ts.isCallExpression(p) && (NON_UI_CALLS.has(calleeName(p.expression)) || NON_UI_CALLS.has(calleeName(p.expression).split(".").pop()))) return true;
  if (ts.isCallExpression(p) && calleeName(p.expression).startsWith("console.")) return true;
  if (ts.isNewExpression(p) && /Error$/.test(calleeName(p.expression)) && false) return true;
  if (ts.isCaseClause(p)) return true;
  if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(p.operatorToken.kind)) return true;
  return false;
}

// Stellen, an denen nur übersetzter Text stehen darf: dort zählt jeder Text in natürlicher Sprache (auch ohne
// typisch deutsche Wörter), außer Produktnamen und Tastenbezeichnungen.
const UI_ATTRS = new Set(["title", "label", "placeholder", "aria-label", "data-tip", "hint", "alt", "tooltip", "description", "subtitle", "heading", "caption", "confirmLabel", "emptyText", "text"]);
const UI_PROPS = new Set(["label", "title", "hint", "placeholder", "description", "tip", "body", "message", "confirmLabel", "cancelLabel", "subtitle", "heading", "emptyText", "caption", "summary", "detail", "group", "tooltip"]);
const UI_CALLS = new Set(["toast", "mutate", "confirmAction", "t", "tr"]);
const BRAND = new Set("Outlook OneDrive SharePoint Teams Planner OneNote Microsoft 365 Exchange Entra Word Excel PowerPoint Bergwork berg work Projects PROJECTS To Do REST MCP API CSV JSON XLSX PDF ZIP vCard Windows Linux macOS Tauri Esc Enter Tab Alt Ctrl Cmd Shift F2 OK Inbox Zero GNSS ETRS89 UTM DHHN2016 Graph Notion Linear Figma ID URL HTTP HTTPS IMAP E Mail Claude Code Codex Desktop Cursor VS ms min KB MB GB px".split(" "));
export function uiPosition(node) {
  let n = node;
  for (let p = n.parent; p; n = p, p = p.parent) {
    if (ts.isConditionalExpression(p) && p.condition !== n) continue;
    if (ts.isBinaryExpression(p) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) continue;
    if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isJsxExpression(p)) continue;
    if (ts.isJsxAttribute(p)) return UI_ATTRS.has(p.name.getText());
    if (ts.isJsxElement(p) || ts.isJsxFragment(p)) return true; // Kindausdruck {…}
    if (ts.isPropertyAssignment(p) && p.initializer === n) return UI_PROPS.has(p.name.getText());
    if (ts.isCallExpression(p)) return UI_CALLS.has(calleeName(p.expression)) && p.arguments[0] === n && !["t", "tr"].includes(calleeName(p.expression));
    return false;
  }
  return false;
}
export function naturalText(text, jsx = false) {
  const t = text.trim();
  if (!/[A-Za-zÄÖÜäöüß]{2}/.test(t) || NOT_TEXT.test(t)) return false;
  if (!jsx && /^[a-z][\w.:/-]*$/.test(t)) return false; // Bezeichner
  const words = t.split(/[^A-Za-zÄÖÜäöüß0-9]+/).filter((w) => /[A-Za-zÄÖÜäöüß]{2}/.test(w));
  return words.some((w) => !BRAND.has(w));
}

/** Liefert Funde `{ file, line, text }` einer Datei. */
export function scanSource(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = source.split("\n");
  const out = [];
  const ignored = new Set();
  let block = false;
  lines.forEach((l, i) => {
    if (/i18n-ignore-start/.test(l)) block = true;
    if (block || /i18n-ignore(?!-)/.test(l)) ignored.add(i).add(i + 1);
    if (/i18n-ignore-end/.test(l)) block = false;
  });
  const add = (node, text, ui = false) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    if (ignored.has(line)) return;
    if (looksGerman(text) || (ui && naturalText(text, ui === "jsx"))) out.push({ file, line: line + 1, text: text.trim().replace(/\s+/g, " ").slice(0, 160) });
  };
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!skip(node)) add(node, node.text, uiPosition(node));
    } else if (ts.isTemplateExpression(node)) {
      if (!skip(node)) add(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" {} "), uiPosition(node));
    } else if (ts.isJsxText(node)) {
      if (node.text.trim()) add(node, node.text, "jsx");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

// ---------------------------------------------------------------- Datennamen (#347)
// Ein Katalogtext als **Name** (Ordner, Bibliothek, Site, Mail-Ordner, gespeicherter Zustand): t()/tr() geben vor dem
// Laden der Texte den Schlüssel zurück („common.projects“ als Outlook-Ordner). Dafür die Hilfsfunktionen in
// src/i18n/index.ts (`projectsFolder()`, `dataText(…)`).

/** Dateien, die Namen für Microsoft 365 und den Zustand bilden (Logik, keine Oberfläche) */
export const DATA_DIRS = [/^src\/domain\//, /^src\/graph\//];
const DATA_PROPS = new Set(["name", "site", "library", "path", "displayName"]);
const DATA_ARGS = new Set(["sharePointLibrary", "oneDriveStorage", "createFolder", "uniqueName", "childStorage"]);

/** Funde `{ file, line, text }`: t()/tr() als Name (Eigenschaft, Argument einer Ablage-Funktion, Vorgabeparameter) */
export function scanDataNames(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = source.split("\n");
  const out = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "t" || node.expression.text === "tr") && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      const parent = node.parent;
      const asProp = ts.isPropertyAssignment(parent) && parent.initializer === node && DATA_PROPS.has(parent.name.getText(sf));
      const asArg = ts.isCallExpression(parent) && parent.arguments.includes(node) && DATA_ARGS.has(parent.expression.getText(sf));
      const asDefault = ts.isParameter(parent) && parent.initializer === node;
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
      const ignored = /i18n-ignore/.test(lines[line] ?? "") || /i18n-ignore/.test(lines[line - 1] ?? "");
      if ((asProp || asArg || asDefault) && !ignored) out.push({ file, line: line + 1, text: node.getText(sf) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

export function scanAppDataNames(paths = [join(APP, "src")]) {
  const out = [];
  for (const p of paths) {
    for (const full of statSync(p).isDirectory() ? walk(p) : [p]) {
      const rel = relative(APP, full).replaceAll("\\", "/");
      if (!DATA_DIRS.some((re) => re.test(rel)) || EXCLUDE.some((re) => re.test(rel))) continue;
      out.push(...scanDataNames(rel, readFileSync(full, "utf8")));
    }
  }
  return out;
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) files.push(full);
  }
  return files;
}

export function scanApp(paths = [join(APP, "src")]) {
  const out = [];
  for (const p of paths) {
    const files = statSync(p).isDirectory() ? walk(p) : [p];
    for (const full of files) {
      const rel = relative(APP, full).replaceAll("\\", "/");
      if (EXCLUDE.some((re) => re.test(rel))) continue;
      out.push(...scanSource(rel, readFileSync(full, "utf8")));
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const paths = args.filter((a) => !a.startsWith("--"));
  const found = [...scanApp(paths.length ? paths : undefined), ...scanAppDataNames(paths.length ? paths : undefined).map((f) => ({ ...f, text: `Datenname: ${f.text}` }))];
  if (json) console.log(JSON.stringify(found, null, 1));
  else {
    for (const f of found) console.log(`${f.file}:${f.line}  ${f.text}`);
    console.log(`${found.length} Funde`);
  }
  process.exitCode = found.length ? 1 : 0;
}
