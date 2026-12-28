// Bundle-Budget (docs/PERFORMANCE.md): Was beim Start immer geladen wird, und der größte nachgeladene Chunk.
//   node scripts/bundle-budget.mjs [dist]        (läuft nach `npm run build`)
// Startpfad = Einstieg aus index.html + die Chunks, die main.tsx beim Start immer nachlädt (App, Sitzung,
// Microsoft-Anbindung, Store, deutscher Katalog) samt ihrer statischen Importe. Größen gzip (wie ausgeliefert).

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/** Grenzen in kB (gzip), mit Puffer über dem Stand vom 12.11.2026 */
export const BUDGET = {
  /**
   * Anheben 290→292 entschieden vom Rückmeldung am 24.11.2026 (Rückmeldung 23.11.: die Regel darf gelockert werden); die Wache hatte
   * „ohne Anheben“ vorgegeben. 295 kB: Rückmeldung 24.11.2026 auf Frage 294 (PC-Messung) vs. 292 → „anheben“.
   * 320 kB: Rückmeldung 24.11.2026: bis 500 kB sind vertretbar; Leitstand wählt 320 als Puffer, maßgeblich ist die Startzeit
   * auf dem langsamen Büro-PC. 325 kB: Projects-Hauptthread 27.11.2026 – sieben Fehlerbehebungen zusammen (0.1.45) +1 kB
   * über 320; gedeckt durch Rückmeldung: bis 500 kB sind vertretbar (24.11.). 320 kB wieder ab #253 (27.11.2026): Startpfad
   * verschlankt (319 → 263 kB, 16 → 7 Dateien) – Auswertung, Ablageziele und Dateiabgleich nach dem ersten Bild, Hülle
   * gebündelt (vite.config.ts `manualChunks`).
   */
  startJs: 320,
  startCss: 40,
  /**
   * größter einzelner Chunk (Sprachkatalog, Dateien-Ansicht …). 75 → 80 kB: Projects-Hauptthread (Release-Führung) 27.11.2026 – der Abgleich-Chunk
   * (graph/exec.ts + sync.ts) wuchs mit Signatur-HTML, Benachrichtigen und Stunden-Entfernen auf ~76 kB; er liegt nicht
   * im Startpfad (lädt nach der Anmeldung). Seit #234 (28.11.2026) nach Bereichen aufgeteilt: der Abgleich-Chunk hat
   * ~45 kB statt 81 kB, Mail/Termine/Dateien/Planner/Teams laden je 6–13 kB beim ersten Auftrag dieser Art nach.
   */
  chunk: 80,
  /**
   * größter Chunk der Datei-Vorschau (`vorschau-*`, vite.config.ts): Bibliotheken je Dateiart, geladen erst beim Öffnen
   * einer solchen Datei (SheetJS ~121 kB, docx-preview, geotiff, proj4 …) – nie im Startpfad, nie beim Wechseln der Ansicht
   */
  previewChunk: 130,
  /** alle Vorschau-Chunks zusammen (Installer-Größe; gzip) */
  previewTotal: 900,
  /** Anzahl Chunks im Startpfad (Wasserfall begrenzen); 16 → 15 mit #253 (heute 7) */
  startFiles: 15,
  /**
   * Über das Netz bis zum ersten Bild (tests/startpfad-netz.spec.ts, gebauter Stand, Web-Vorschau `#/personal/mail`,
   * #254): mehr als der Startpfad, weil die App die Ansicht der Route samt Abhängigkeiten schon vorlädt. 27.11.2026:
   * 0.1.50 103 Dateien / 543 kB, nach #253 78 / 529 kB. Grenzen = heutiger Stand mit Puffer gegen Rückschritte.
   * #264 (27.11.2026): 67 / 497 kB – Mail- und Verlauf-Ansicht schlanker, dafür die Ansicht samt Verlauf vorgeladen
   * (scripts/vite-start-preload.ts). Mit 0.1.56 (28.11.): warm 69 / 501 kB, kalt (erster Aufruf nach dem Bauen, Marke
   * `bw:first-frame` spät) 76 / 505 kB – die Zählung schwankt mit dem Zeitpunkt des ersten Bildes. Grenzen 85 Dateien /
   * 530 kB: Puffer gegen dieses Schwanken, 0.1.50 (103 Dateien) bleibt rot. #336 (17.12.2026): 0.1.78 lag bei 72 / 530 kB;
   * Symbole nach Hülle, Startansicht und Rest getrennt, Auswertung nach dem ersten Bild → 70 / 516 kB.
   * 535 kB: Rückmeldung 27.12.2026 – 0.1.105 stand mit 850e21789 schon auf 530, die Korrekturen gegen Datenverlust (#423–#429:
   * Kalender, Aufgaben, Rückfragen, Texte) bringen verteilt rund 1 kB dazu, kein einzelner Brocken. `startJs` bleibt bei 320
   * (heute 295). Nächste Version: Kalender-Teile (`domain/calendar`, ~4,5 kB) aus dem Start der Mail-Ansicht lösen.
   */
  netFiles: 85,
  netJs: 535,
};

/** Beim Start immer geladen (Dateinamen-Anfang der Chunks aus main.tsx) */
// Hülle gebündelt (vite.config.ts `manualChunks`, Namen mit `app-`): nur sie und der Katalog; sonst die früheren Chunks
const BOOT_SHELL = /^(app-shell|de)-[\w-]+\.js$/;
const BOOT_OLD = /^(App|session|boot|store|de)-[\w-]+\.js$/;

/**
 * Startpfad aus dem gebauten Stand (#254): vite.config.ts schreibt `.vite/start-modules.json` – in welcher Datei die
 * Module liegen, die main.tsx beim Start immer lädt (App, Sitzung, Microsoft-Anbindung, Zustandswahl, deutscher
 * Katalog) bzw. die vor der App laden. Von dort folgen statische Importe und CSS dem Vite-Manifest. Unabhängig davon,
 * wie die Chunks heißen (0.1.51: ein Modul `features/shell/shell.ts` hieß wie die Hülle und wurde mitgezählt).
 */
const START_SOURCES = ["src/main.tsx", "src/App.tsx", "src/platform/session.ts", "src/graph/boot.ts", "src/store/variant.ts", "src/i18n/de.ts"];
/** Lädt vor der App (Einstieg, Zustandswahl, Beispielstände, Plattform, Fenster-Abgleich): darf die Hülle nicht mitziehen */
const EARLY_SOURCES = /^src\/(main\.tsx|store\/variant\.ts|domain\/seed[\w-]*\.ts|platform\/tauri\.ts|store\/fenster-start\.ts)$/;

function fromManifest(dir) {
  const manifestFile = path.join(dir, ".vite", "manifest.json");
  const modulesFile = path.join(dir, ".vite", "start-modules.json");
  if (!fs.existsSync(manifestFile) || !fs.existsSync(modulesFile)) return null;
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  const modules = JSON.parse(fs.readFileSync(modulesFile, "utf8"));
  const keyOf = new Map(Object.entries(manifest).map(([k, m]) => [m.file, k]));
  const base = (f) => f.replace(/^assets\//, "");
  const reach = (files) => {
    const js = new Set();
    const css = new Set();
    const seen = new Set();
    const visit = (key) => {
      const m = manifest[key];
      if (!m || seen.has(key)) return;
      seen.add(key);
      if (m.file.endsWith(".js")) js.add(base(m.file));
      for (const c of m.css ?? []) css.add(base(c));
      for (const dep of m.imports ?? []) visit(dep);
    };
    // Datei aus start-modules.json oder direkt ein Manifest-Schlüssel (index.html: der Einstieg selbst)
    for (const f of files) visit(manifest[f] ? f : (keyOf.get(f) ?? ""));
    return { js, css };
  };
  const at = (src) => modules[src];
  const start = reach(["index.html", ...START_SOURCES.map(at).filter(Boolean)]);
  const early = reach(["index.html", ...Object.keys(modules).filter((k) => EARLY_SOURCES.test(k)).map(at)]);
  const shell = at("src/App.tsx") ?? null;
  return { start: start.js, css: [...start.css], shellTooEarly: shell && early.js.has(base(shell)) ? [base(shell)] : [] };
}

export function analyse(dir) {
  const assets = path.join(dir, "assets");
  const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  const entry = [...html.matchAll(/<script[^>]+src="[^"]*assets\/([^"]+\.js)"/g)].map((m) => m[1]);
  const css = [...html.matchAll(/<link[^>]+href="[^"]*assets\/([^"]+\.css)"/g)].map((m) => m[1]);
  const files = fs.readdirSync(assets);
  const gz = (f) => zlib.gzipSync(fs.readFileSync(path.join(assets, f))).length;
  const staticImports = (f) => {
    const text = fs.readFileSync(path.join(assets, f), "utf8");
    return [...text.matchAll(/(?:^|[;\s}])(?:import|export)\s*(?:[\w${},\s*]*?from\s*)?["']\.\/([^"']+\.js)["']/g)].map((m) => m[1]);
  };
  const start = new Set();
  const visit = (f) => {
    if (start.has(f) || !files.includes(f)) return;
    start.add(f);
    for (const dep of staticImports(f)) visit(dep);
  };
  for (const f of entry) visit(f);
  const BOOT = files.some((x) => /^app-shell-/.test(x)) ? BOOT_SHELL : BOOT_OLD;
  for (const f of files.filter((x) => BOOT.test(x))) visit(f);
  // CSS der Start-Chunks (Vite legt sie neben die Chunks: App-*.css)
  for (const f of files.filter((x) => /^(App|index|app-shell[\w-]*|app-entry)-[\w-]+\.css$/.test(x))) if (!css.includes(f)) css.push(f);
  // Manifest vorhanden: Startpfad, Start-CSS und „Hülle vor der App“ daraus (Namen spielen dann keine Rolle)
  const fromBuild = fromManifest(dir);
  if (fromBuild) {
    start.clear();
    for (const f of fromBuild.start) start.add(f);
    css.length = 0;
    css.push(...fromBuild.css);
  }
  const sum = (list) => Math.round(list.reduce((n, f) => n + gz(f), 0) / 1024);
  const all = files.filter((f) => f.endsWith(".js")).map((f) => ({ f, kb: Math.round(gz(f) / 1024) })).sort((a, b) => b.kb - a.kb);
  const isPreview = (c) => c.f.startsWith("vorschau-");
  // größter nachgeladener Chunk: die Start-Chunks deckt das Startpfad-Budget ab (Hülle als ein Chunk, #253)
  const chunks = all.filter((c) => !isPreview(c) && !start.has(c.f));
  const preview = all.filter(isPreview);
  const leaked = preview.filter((c) => start.has(c.f)).map((c) => c.f);
  // Hülle (`shell-*` ohne `shell-base`/`shell-icons`) im statischen Graphen dessen, was vor der App lädt?
  const early = new Set();
  const visitEarly = (f) => {
    if (early.has(f) || !files.includes(f)) return;
    early.add(f);
    for (const dep of staticImports(f)) visitEarly(dep);
  };
  for (const f of entry) visitEarly(f);
  for (const f of files.filter((x) => /^(app-variant|seed[\w-]*|tauri|fenster-start)-[\w-]+\.js$/.test(x))) visitEarly(f);
  const shellTooEarly = fromBuild ? fromBuild.shellTooEarly : [...early].filter((f) => /^app-shell-/.test(f) && !/^app-shell-(base|icons)-/.test(f));
  // Startkette ohne Wasserfall (#264, scripts/vite-start-preload.ts): jede Startstufe als modulepreload im HTML, und die Ansicht
  // der Startadresse (Mail samt Verlauf und Gliederung) in der Karte, die main.tsx vorlädt
  const preloaded = new Set([...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="[^"]*assets\/([^"]+\.js)"/g)].map((m) => m[1]));
  const notPreloaded = [...start].filter((f) => !entry.includes(f) && !preloaded.has(f));
  const meta = html.match(/<meta name="bw-views" content="([^"]*)"/);
  const views = meta ? JSON.parse(meta[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&")).views : {};
  const mailJs = (views.mail?.js ?? []).map((f) => f.replace(/^assets\//, ""));
  const mailMissing = ["MailView", "VerlaufMail", "klassisch"].filter((n) => !mailJs.some((f) => f.startsWith(`${n}-`)));
  return { source: fromBuild ? "manifest" : "names", notPreloaded, mailMissing, shellTooEarly, startJs: sum([...start]), startCss: sum(css), startFiles: start.size, start: [...start], largest: chunks[0], chunks, preview, previewLargest: preview[0] ?? { f: "–", kb: 0 }, previewTotal: preview.reduce((n, c) => n + c.kb, 0), leaked };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const dir = process.argv[2] ?? "dist";
  const r = analyse(dir);
  const rows = [
    ["Startpfad JS (gzip)", r.startJs, BUDGET.startJs],
    ["Startpfad CSS (gzip)", r.startCss, BUDGET.startCss],
    ["Dateien im Startpfad", r.startFiles, BUDGET.startFiles],
    [`größter nachgeladener Chunk (${r.largest.f})`, r.largest.kb, BUDGET.chunk],
    // was vor der App lädt (Einstieg, Zustandswahl, Beispielstände), darf die Hülle nicht statisch mitziehen – sonst liefe
    // App- bzw. Store-Code vor `initPlatform` bzw. vor der Wahl des Beispielstands (#253, vite.config.ts `manualChunks`).
    // Die e2e laufen gegen den Entwicklungsserver und sähen das nicht.
    [`Hülle vor der App geladen (${r.shellTooEarly.join(", ") || "–"})`, r.shellTooEarly.length, 0],
    // fünf Stufen nacheinander kamen unter Last über 5 s bis zur ersten Mail (#264, Oracle 27.11. 22:42)
    [`Startstufen nicht vorgeladen (${r.notPreloaded.join(", ") || "–"})`, r.notPreloaded.length, 0],
    [`Mail-Startansicht nicht vorgeladen (${r.mailMissing.join(", ") || "–"})`, r.mailMissing.length, 0],
    [`größter Vorschau-Chunk (${r.previewLargest.f})`, r.previewLargest.kb, BUDGET.previewChunk],
    ["Vorschau-Chunks zusammen", r.previewTotal, BUDGET.previewTotal],
    ["Vorschau-Chunks im Startpfad", r.leaked.length, 0],
  ];
  let failed = false;
  for (const [label, value, max] of rows) {
    const ok = value <= max;
    failed ||= !ok;
    console.log(`${ok ? "ok  " : "ZU GROSS"} ${label}: ${value} (Budget ${max})`);
  }
  console.log(`Startpfad (${r.source === "manifest" ? "aus dem Vite-Manifest" : "nach Chunk-Namen"}): ${r.start.join(", ")}`);
  if (failed) {
    console.error("Bundle-Budget überschritten (scripts/bundle-budget.mjs, docs/PERFORMANCE.md)");
    process.exit(1);
  }
}
