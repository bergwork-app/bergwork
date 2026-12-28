// Vorher/Nachher-Tabelle aus zwei Läufen von scripts/perf.mjs (Markdown):
//   node scripts/perf-compare.mjs vorher.json[,nachmessung.json] nachher.json
// Mehrere Dateien je Seite (Komma): spätere ergänzen/ersetzen Schritte früherer (z. B. eine Nachmessung einzelner Abschnitte).

import fs from "node:fs";

const load = (arg) =>
  arg.split(",").reduce((acc, file) => {
    const r = JSON.parse(fs.readFileSync(file, "utf8"));
    return { ...acc, ...r.steps };
  }, {});

const [beforeArg, afterArg] = process.argv.slice(2);
const before = load(beforeArg);
const after = load(afterArg);
/** Schrittnamen enthalten Punkte („start.cold“): längster passender Schritt, Rest als Feldpfad */
function get(steps, path) {
  const name = Object.keys(steps)
    .filter((n) => path === n || path.startsWith(`${n}.`))
    .sort((a, b) => b.length - a.length)[0];
  if (!name) return undefined;
  const rest = path.slice(name.length + 1);
  return rest ? rest.split(".").reduce((o, k) => (o == null ? undefined : o[k]), steps[name]) : steps[name];
}

const ROWS = [
  ["Kaltstart: erste Ansicht", "start.cold.firstView", "ms"],
  ["Kaltstart: interaktiv (1 s ohne Long Task)", "start.cold.interactive", "ms"],
  ["Kaltstart: Zustand laden/erzeugen", "start.cold.state", "ms"],
  ["Warmstart: erste Ansicht", "start.warm.firstView", "ms"],
  ["Warmstart: interaktiv", "start.warm.interactive", "ms"],
  ["Heap nach Start", "start.heapMB", "MB"],
  ["Projektwechsel (Median)", "project.switch.median", "ms"],
  ...["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights"].map((t) => [`Reiter ${t} (Projekt, warm)`, `tabs.project.warm.${t}.ms`, "ms"]),
  ...["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights"].map((t) => [`Reiter ${t} (Unternehmen, warm)`, `tabs.company.warm.${t}.ms`, "ms"]),
  ["Mail-Liste öffnen (persönlich)", "list.mail.personal.open.ms", "ms"],
  ["Aufgaben-Tabelle Unternehmen öffnen", "list.tasks.table.company.open.ms", "ms"],
  ["… DOM-Knoten", "list.tasks.table.company.dom", ""],
  ["… Scrollen (fps)", "list.tasks.table.company.scroll.fps", "fps"],
  ["Notizen Unternehmen öffnen", "list.notes.company.open.ms", "ms"],
  ["… DOM-Knoten", "list.notes.company.dom", ""],
  ["Kontakte Unternehmen öffnen", "list.contacts.company.open.ms", "ms"],
  ["… Scrollen (fps)", "list.contacts.company.scroll.fps", "fps"],
  ["Projekte-Tabelle öffnen", "list.projects.company.open.ms", "ms"],
  ["Ordner mit 30 000 Dateien öffnen", "list.files.bigfolder.openFolder.ms", "ms"],
  ["Tippen Kontakte-Suche (Median je Taste)", "list.contacts.company.typing.median", "ms"],
  ["Tippen Dateisuche (Median je Taste)", "list.files.bigfolder.typing.median", "ms"],
  ["Strg K öffnen", "palette.open.ms", "ms"],
  ["Strg K tippen (Median je Taste)", "palette.typing.median", "ms"],
  ["Strg K Treffer nach letzter Taste", "palette.hit.ms", "ms"],
  ["Board Unternehmen öffnen", "board.company.open.ms", "ms"],
  ["… Karten im DOM", "board.company.cards", ""],
  ["… Karte öffnen", "board.company.openCard.ms", "ms"],
  ["Kalender Woche (persönlich)", "calendar.personal.week.ms", "ms"],
  ["Kalender → Monat (persönlich)", "calendar.personal.month.ms", "ms"],
  ["Kalender → Woche zurück (persönlich)", "calendar.personal.back.ms", "ms"],
  ["Kalender Woche (Unternehmen)", "calendar.company.week.ms", "ms"],
  ["Kalender → Monat (Unternehmen)", "calendar.company.month.ms", "ms"],
  ["Kalender blättern (Unternehmen)", "calendar.company.next.ms", "ms"],
  ["Auswertung Unternehmen Jahr", "insights.company.year.open.ms", "ms"],
  ["Auswertung Unternehmen gesamt", "insights.company.all.open.ms", "ms"],
  ["Auswertung persönlich gesamt", "insights.personal.all.open.ms", "ms"],
  ["Mail öffnen (Median)", "mail.open.median", "ms"],
  ["Mail zuordnen", "mail.assign.ms", "ms"],
  ["Rückgängig (Strg Z)", "mail.undo.ms", "ms"],
  ["Geteilte Projektmail öffnen", "shared.open.ms", "ms"],
  ["… Erledigt (pro Projekt)", "shared.done.ms", "ms"],
  ["Eingang: Mail archivieren (Zahl sinkt)", "intake.archive.ms", "ms"],
  ["… Rückgängig (Zahl steigt)", "intake.undo.ms", "ms"],
  ["Vorlagen (Unternehmen) öffnen", "templates.tab.ms", "ms"],
  ["„Neu aus Vorlage …“ öffnen", "templates.dialog.ms", "ms"],
  ["Speichern je Änderung (Median)", "save.median", "ms"],
  ["Speichern je Änderung (max)", "save.max", "ms"],
  ["Heap nach 10 min Rundgang (Start → Ende)", "tour", "MB"],
];

const fmt = (v, unit) => {
  if (v === undefined || v === null) return "–";
  if (typeof v === "object") return `${v.heapStartMB} → ${v.heapEndMB}`;
  return `${typeof v === "number" ? v.toLocaleString("de-DE") : v}${unit && unit !== "fps" ? ` ${unit}` : unit === "fps" ? " fps" : ""}`;
};

console.log("| Messung | vorher | nachher |\n|---|---:|---:|");
for (const [label, path, unit] of ROWS) console.log(`| ${label} | ${fmt(get(before, path), unit)} | ${fmt(get(after, path), unit)} |`);
