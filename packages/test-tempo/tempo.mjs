// Tempo-Prüfungen, die ihre Kapazität mitmessen (#385): Kern für Fernwork und berg:work Projects, ohne Testrahmen.
// Feste Millisekunden gelten nur für eine ruhige Maschine. Direkt vor und nach jeder Messung läuft darum eine kurze
// Eichaufgabe; ihr Verhältnis zum Ruhewert DIESER Maschine (Faktor, 1 = ruhig) entscheidet mit:
//   unter der Grenze                        → gruen (fremde Last macht Code nie schneller)
//   über der Grenze, Maschine ruhig         → rot
//   über der Grenze, Maschine belastet      → rot nur deutlich über der mitgewachsenen Grenze, sonst nicht-gemessen
//   über der Grenze, zu voll/kein Ruhewert  → nicht-gemessen
// Ruhewert anlegen, einmal je Maschine und Node-Hauptversion (fehlt er: UNGEEICHT laut melden): heavy --exclusive -- node packages/test-tempo/tempo.mjs --eichen
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus, homedir, hostname, loadavg } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// Schwellen gemessen am 22.12.2026 auf dem PC (apps/bergwork-projects/docs/PERFORMANCE.md):
/** bis hierhin gilt die Maschine als ruhig, die feste Grenze gilt (ruhig meist ≤ 1,13, ab zwei Lastprozessen meist ≥ 1,35) */
export const RUHIG = 1.25;
/** darüber ist sie zu voll für jedes rote Urteil */
export const VOLL = 3;
/** Spielraum auf die mitgewachsene Grenze: lange Rechnungen litten bis 1,1× so stark wie die Eichaufgabe, sehr kurze bis 1,5× */
export const SPIEL = 1.5;

const N = 60_000;
let daten = null;
let karte;

/** Wie der gemessene Code: verstreut in einer großen Karte nachschlagen, gruppieren, kopieren, sortieren, Text bauen */
function aufgabe() {
  const gruppen = new Map();
  for (let i = 0; i < N; i += 3) {
    const e = karte.get(daten[(i * 48271) % N].id);
    const g = gruppen.get(e.gruppe);
    if (g) g.push(e);
    else gruppen.set(e.gruppe, [e]);
  }
  let summe = 0;
  for (const g of gruppen.values()) {
    const k = g.map((e) => ({ ...e, zeit: e.zeit + e.teile[1] })).sort((a, b) => a.zeit - b.zeit);
    summe += k[0].zeit + k.map((e) => e.text).join(" ").length;
  }
  return summe;
}

const cpuMs = () => {
  const c = process.cpuUsage();
  return (c.user + c.system) / 1000;
};

/** Stoppuhr ohne Eichung: CPU-Zeit (Verdrängung zählt nicht), nie mehr als die Wanduhr (Speicherbereinigung nebenher) */
export function uhr() {
  const w = performance.now();
  const c = cpuMs();
  return () => Math.min(performance.now() - w, cpuMs() - c);
}

/** Eichaufgabe: `cpu` schnellster von drei Durchgängen, `wand` ihr Mittel */
export function eiche() {
  if (!daten) {
    daten = Array.from({ length: N }, (_, i) => ({ id: `probe-${(i * 7919) % N}`, gruppe: `g${(i * 31) % 300}`, zeit: (i * 104_729) % 1_000_003, text: `Eintrag ${i}`, teile: [i, i + 1, i + 2] }));
    karte = new Map(daten.map((e) => [e.id, e]));
    for (let i = 0; i < 40; i += 1) aufgabe(); // erst übersetzt laufen lassen
  }
  let cpu = Infinity;
  const w = performance.now();
  for (let i = 0; i < 3; i += 1) {
    const u = uhr();
    aufgabe();
    cpu = Math.min(cpu, u());
  }
  return { cpu, wand: (performance.now() - w) / 3 };
}

const ruheDatei = () => process.env.TEMPO_RUHE_DATEI || join(homedir(), ".config", "bergwork", "tempo-ruhe.json");
// zum Ruhewert gehören Eichaufgabe, Node-Hauptversion und Prozessor: ein umgezogenes Heimverzeichnis eicht nicht mit
const SCHLUESSEL = `js-1/node-${process.versions.node.split(".")[0]}/${cpus()[0]?.model.trim() ?? "unbekannt"}`;
/** Meldung, solange dieser Maschine der Ruhewert fehlt: dann kann hier keine Tempo-Prüfung rot werden */
export const UNGEEICHT = `MASCHINE NICHT GEEICHT (${hostname()}, ${SCHLUESSEL}): hier wird keine Tempo-Prüfung rot. Nachholen: heavy --exclusive -- node packages/test-tempo/tempo.mjs --eichen`;
let ruhe;

function ruheLesen() {
  try {
    return JSON.parse(readFileSync(ruheDatei(), "utf8"));
  } catch {
    return {};
  }
}

/** Ruhewert dieser Maschine in ms, null ohne Eichung */
export function ruhewert() {
  if (ruhe === undefined) ruhe = ruheLesen()[SCHLUESSEL] ?? null;
  return ruhe;
}

/** Messung mit Eichung davor und danach. `wand` für Asynchrones: dort zählt auch Warten, das keine CPU-Zeit kostet. */
export function starte(art = "cpu") {
  const vor = eiche()[art];
  const w = performance.now();
  const u = uhr();
  return () => {
    const ms = art === "cpu" ? u() : performance.now() - w;
    const nach = eiche()[art];
    return { ms, vor, nach, ruhe: ruhewert()?.[art] ?? null, load: loadavg()[0] / availableParallelism() };
  };
}

/** Schnellster von `n` Läufen (synchroner Code) */
export function schnellster(fn, n = 3) {
  const ende = starte();
  let ms = Infinity;
  for (let i = 0; i < n; i += 1) {
    const u = uhr();
    fn();
    ms = Math.min(ms, u());
  }
  return { ...ende(), ms };
}

/** langsamere der beiden Eichungen gegenüber dem Ruhewert (1 = ruhig), null ohne Ruhewert */
export const faktorVon = ({ vor, nach, ruhe: r }) => (r ? Math.max(vor, nach) / r : null);

export function urteile(wert, grenze) {
  const { ms } = wert;
  if (ms < grenze) return "gruen";
  const faktor = faktorVon(wert);
  if (faktor === null) return "nicht-gemessen";
  if (faktor <= RUHIG) return "rot";
  return faktor <= VOLL && ms > grenze * faktor * SPIEL ? "rot" : "nicht-gemessen";
}

const rund = (x) => (x === null ? null : Math.round(x * 100) / 100);

/** Messwert in den Feldern der Nachhol-Liste (TEMPO-TESTS-VORGABE); `test` und `commit` ergänzt der Aufrufer */
export const alsEintrag = (w, grenze) => ({ host: hostname(), zeit: new Date().toISOString(), wert_ms: rund(w.ms), grenze_ms: grenze, eich_vor_ms: rund(w.vor), eich_nach_ms: rund(w.nach), eich_ruhe_ms: rund(w.ruhe), load_je_thread: rund(w.load) });

/** eine Zeile für Berichte */
export function alsText(name, w, grenze) {
  const f = faktorVon(w);
  return `${name} ${w.ms.toFixed(1)} ms (Grenze ${grenze} ms, Eichung ${f === null ? "ohne Ruhewert dieser Maschine" : `${f.toFixed(2)}× Ruhewert`}, Load je Thread ${w.load.toFixed(2)})`;
}

/** Belegung aller Kerne seit dem Start der Maschine (ms), ohne diesen Prozess */
function fremdBelegt() {
  let summe = 0;
  for (const { times: t } of cpus()) summe += t.user + t.nice + t.sys + t.irq;
  return summe - cpuMs();
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--eichen")) {
  eiche();
  const w = performance.now();
  const f = fremdBelegt();
  const proben = Array.from({ length: 60 }, () => eiche());
  // Anteil der Maschine, den andere belegen: eine dauernd volle Maschine lernte sonst einen zu hohen Ruhewert
  const fremd = (fremdBelegt() - f) / (performance.now() - w) / availableParallelism();
  const mitte = (art) => rund(proben.map((e) => e[art]).sort((a, b) => a - b)[proben.length / 2]);
  const wert = { cpu: mitte("cpu"), wand: mitte("wand"), fremd: rund(fremd), zeit: new Date().toISOString() };
  if (fremd > 0.15) {
    console.error(`nicht ruhig genug zum Eichen: ${JSON.stringify(wert)}`);
    process.exit(1);
  }
  mkdirSync(dirname(ruheDatei()), { recursive: true });
  writeFileSync(ruheDatei(), `${JSON.stringify({ ...ruheLesen(), [SCHLUESSEL]: wert }, null, 2)}\n`);
  console.log(`Ruhewert ${SCHLUESSEL}: ${JSON.stringify(wert)} → ${ruheDatei()}`);
}
