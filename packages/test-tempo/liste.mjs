// Nachhol-Liste der Tempo-Tests (Vorgabe Rückmeldung 21.12.2026, docs/testing/STRATEGY.md): Was auf voller Maschine „nicht
// gemessen“ wurde, bleibt offen, bis derselbe Test auf diesem oder einem neueren Commit gruen oder rot gemessen ist.
// Es gibt keine gepflegte Datei, nur angehängte JSON-Zeilen, eine je Testlauf und Test (auch gruen und rot); die Liste
// wird daraus berechnet. So stören sich gleichzeitige Läufe nicht. Die Zeilen liegen im Testverlauf
// (~/Workspace/fw-test-history/runs/<Monat>/tempo-*.jsonl) und kommen mit ihm von Oracle zurück.
//   node packages/test-tempo/liste.mjs [--projekt fernwork] [--commit HEAD] [--json]   offene Einträge, Exit 3 wenn es welche gibt
//   node packages/test-tempo/liste.mjs nacht --stand <datei.json> --datum <jjjj-mm-tt> --seit <ISO-Zeit> [--projekt …] [--commit …]
//     Abschnitt für den Nachtbericht; zählt in <datei.json> die Nächte in Folge ohne Messung
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const NICHT_GEMESSEN = "nicht-gemessen";
/** ab so vielen Nächten in Folge ohne Messung meldet der Nachtbericht den Test laut */
export const NAECHTE_LAUT = 3;

const ordner = () => join(process.env.TEMPO_DIR || process.env.FW_TEST_HISTORY_DIR || join(homedir(), "Workspace", "fw-test-history"), "runs");
const hier = dirname(fileURLToPath(import.meta.url));

const git = (...args) => {
  try { return execFileSync("git", args, { cwd: hier, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
};
/** Start dieses Prozesses im Dateinamen: Prozessnummern wiederholen sich, und eingesammelte Dateien dürfen sich nicht überschreiben */
const GESTARTET = new Date(performance.timeOrigin).toISOString().replace(/[-:]/g, "").replace(/\.(\d+)Z$/, "$1Z");
let stand;
/** Commit des Arbeitsbaums; ein Export ohne .git nennt ihn in FW_COMMIT */
const eigenerStand = () => (stand ??= process.env.FW_COMMIT
  ? { commit: process.env.FW_COMMIT, ...(process.env.FW_DIRTY === "1" ? { unsauber: true } : {}) }
  : { commit: git("rev-parse", "HEAD"), ...(git("status", "--porcelain", "--untracked-files=no") ? { unsauber: true } : {}) });

/** Hängt das Ergebnis eines Tempo-Tests an: { projekt, test, ergebnis, wert_ms, grenze_ms, eich_…, load_je_thread, … } */
export function melde(eintrag) {
  if (process.env.FW_TEST_HISTORY === "off") return null;
  const zeile = { ...eigenerStand(), host: hostname(), zeit: new Date().toISOString(), ...eintrag };
  const monat = join(ordner(), zeile.zeit.slice(0, 7));
  mkdirSync(monat, { recursive: true });
  appendFileSync(join(monat, `tempo-${GESTARTET}-${zeile.host}-${process.pid}.jsonl`), `${JSON.stringify(zeile)}\n`);
  return zeile;
}

/** Alle Zeilen, älteste zuerst; `dir` = Ordner mit runs/ (Standard: der Testverlauf) */
export function lies(dir) {
  const wurzel = dir ? join(dir, "runs") : ordner();
  if (!existsSync(wurzel)) return [];
  const zeilen = [];
  for (const monat of readdirSync(wurzel)) for (const name of readdirSync(join(wurzel, monat))) {
    if (!/^tempo-.*\.jsonl$/.test(name)) continue;
    zeilen.push(...zeilenAus(readFileSync(join(wurzel, monat, name), "utf8")));
  }
  return nachZeit(zeilen);
}

const nachZeit = (zeilen) => zeilen.sort((a, b) => (a.zeit < b.zeit ? -1 : a.zeit > b.zeit ? 1 : 0));

/** Zeilen aus dem Text solcher Dateien (auch mehrerer hintereinander), älteste zuerst */
export function zeilenAus(text) {
  return nachZeit(text.split("\n").flatMap((zeile) => {
    try { const z = JSON.parse(zeile); return z.test && z.ergebnis && z.zeit ? [z] : []; } catch { return []; /* leere oder halbe Zeile */ }
  }));
}

const schluessel = (z) => `${z.projekt ?? ""}\0${z.test}`;

/**
 * Offene Einträge: je Test und Commit der letzte „nicht gemessen“, den keine spätere Messung (gruen, rot) desselben oder
 * eines neueren Commits erledigt hat. `enthaelt(alt, neu)`: Ist `alt` gleich `neu` oder ein Vorfahr davon?
 * Mit `commit` nur, was in diesem Stand steckt (so prüft ein Release sich selbst und nicht fremde Zweige).
 */
export function offene(zeilen, { commit, projekt, enthaelt = istVorfahr } = {}) {
  const offen = new Map();
  for (const z of zeilen) {
    if (projekt && z.projekt !== projekt) continue;
    if (!offen.has(schluessel(z))) offen.set(schluessel(z), new Map());
    const jeCommit = offen.get(schluessel(z));
    if (z.ergebnis === NICHT_GEMESSEN) {
      const vorher = jeCommit.get(z.commit);
      jeCommit.set(z.commit, { ...z, mal: (vorher?.mal ?? 0) + 1, seit: vorher?.seit ?? z.zeit });
      continue;
    }
    // Ein Arbeitsbaum mit ungesicherten Änderungen belegt nichts über den Commit, auf dem er steht.
    for (const [alt, eintrag] of jeCommit) if ((!z.unsauber || eintrag.unsauber) && enthaelt(alt, z.commit)) jeCommit.delete(alt);
  }
  const ergebnis = [];
  for (const jeCommit of offen.values()) {
    const passend = [...jeCommit.values()].filter((z) => !commit || enthaelt(z.commit, commit));
    // Derselbe Test auf mehreren Commits desselben Stands: einmal nachholen genügt.
    if (commit && passend.length) ergebnis.push({ ...passend.at(-1), mal: passend.reduce((n, z) => n + z.mal, 0), seit: passend.map((z) => z.seit).sort()[0] });
    else ergebnis.push(...passend);
  }
  return ergebnis;
}

const gemerkt = new Map();
/** `alt` steckt in `neu`. Ein Schnappschuss-Commit (test:affected, flotte) hängt an keinem Zweig: dort zählt sein Elternteil. */
export function istVorfahr(alt, neu) {
  if (!alt || !neu) return false;
  if (alt === neu) return true;
  const k = `${alt} ${neu}`;
  if (!gemerkt.has(k)) {
    const basis = /snapshot|Schnappschuss/i.test(git("show", "-s", "--format=%s", alt)) ? `${alt}^` : alt;
    let ja = false;
    try { execFileSync("git", ["merge-base", "--is-ancestor", basis, neu], { cwd: hier, stdio: "ignore" }); ja = true; } catch { /* nein oder unbekannt */ }
    gemerkt.set(k, ja);
  }
  return gemerkt.get(k);
}

/**
 * Nächte in Folge ohne Messung. `stand`: { [test]: { naechte, seit, zuletzt } } der letzten Nacht, `zeilen`: die dieser
 * Nacht (Lauf und Nachholen). Gemessen → weg; gar nicht gelaufen → bleibt stehen, zählt aber nicht weiter.
 */
export function zaehleNaechte(stand, zeilen, datum) {
  const neu = { ...stand };
  const letzte = new Map();
  for (const z of zeilen) {
    // Einmal gemessen in dieser Nacht genügt, egal in welcher Reihenfolge.
    if (letzte.get(z.test)?.ergebnis && letzte.get(z.test).ergebnis !== NICHT_GEMESSEN && z.ergebnis === NICHT_GEMESSEN) continue;
    letzte.set(z.test, z);
  }
  for (const [test, z] of letzte) {
    if (z.ergebnis !== NICHT_GEMESSEN) delete neu[test];
    else if (neu[test]?.zuletzt !== datum) neu[test] = { naechte: (neu[test]?.naechte ?? 0) + 1, seit: neu[test]?.seit ?? datum, zuletzt: datum };
  }
  return neu;
}

const zahl = (x, stellen = 0) => (Number.isFinite(x) ? x.toFixed(stellen) : "?");
/** eine Zeile für Berichte */
export const alsZeile = (z) => `${z.test}: ${zahl(z.wert_ms)} ms (Grenze ${zahl(z.grenze_ms)} ms), Eichung ${zahl(z.eich_vor_ms, 1)}/${zahl(z.eich_nach_ms, 1)} ms ` +
  `(Ruhe ${zahl(z.eich_ruhe_ms, 1)} ms), Load je Thread ${zahl(z.load_je_thread, 1)}${z.fremd === undefined ? "" : `, fremd belegt ${zahl(z.fremd * 100)} %`}, ${z.host} ${String(z.commit).slice(0, 9)}`;

/** Abschnitt „nicht gemessen“ des Nachtberichts (Markdown, Englisch wie der Bericht); leer, wenn alles gemessen ist */
export function nachtAbschnitt(offen, stand) {
  const laut = Object.entries(stand).filter(([, s]) => s.naechte >= NAECHTE_LAUT);
  if (!offen.length && !laut.length) return "";
  const zeilen = [`## Not measured (${offen.length} time guards, the machine had no capacity for a verdict; neither red nor green)`, ""];
  if (laut.length) {
    zeilen.push(`**ATTENTION: ${laut.length} without a measurement for ${NAECHTE_LAUT} nights or more. These guards guard nothing until they run in quiet:**`, "");
    for (const [test, s] of laut) zeilen.push(`- ${s.naechte} nights, since ${s.seit}: ${test}`);
    zeilen.push("");
  }
  for (const z of offen) zeilen.push(`- ${alsZeile(z)}`);
  return `${zeilen.join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const wert = (name) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  const ref = wert("--commit") ?? "HEAD";
  const commit = git("rev-parse", "--verify", `${ref}^{commit}`);
  if (!commit) { console.error(`liste: Commit ${ref} unbekannt`); process.exit(2); }
  const projekt = wert("--projekt");
  const zeilen = lies();
  const offen = offene(zeilen, { commit, projekt });
  if (process.argv[2] === "nacht") {
    const datei = wert("--stand");
    let stand = {};
    try { stand = JSON.parse(readFileSync(datei, "utf8")); } catch { /* erste Nacht */ }
    const dieseNacht = zeilen.filter((z) => Date.parse(z.zeit) >= Date.parse(wert("--seit")) && z.commit === commit && !z.unsauber && (!projekt || z.projekt === projekt));
    stand = zaehleNaechte(stand, dieseNacht, wert("--datum"));
    writeFileSync(datei, `${JSON.stringify(stand, null, 1)}\n`);
    process.stdout.write(nachtAbschnitt(offen, stand));
    process.exit(0);
  }
  if (process.argv.includes("--json")) console.log(JSON.stringify(offen, null, 1));
  else {
    console.log(`${offen.length} Tempo-Tests nicht gemessen (Stand ${commit.slice(0, 12)})`);
    for (const z of offen) console.log(`  ${z.projekt ? `[${z.projekt}] ` : ""}${alsZeile(z)}${z.mal > 1 ? `, ${z.mal}-mal` : ""}`);
  }
  process.exit(offen.length ? 3 : 0);
}
