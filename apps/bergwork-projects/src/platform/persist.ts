// Wo der Zustand liegt: Web-Vorschau im localStorage (nur Beispieldaten, roher Zustand wie bisher),
// Tauri als `state.json` im App-Datenordner (Rust schreibt atomar mit Sicherungen, siehe src-tauri/src/statefile.rs).
//
// Große Zustände (Desktop immer, Web ab ~20 000 Einträgen in IndexedDB) werden inkrementell gespeichert
// (docs/PERFORMANCE.md): ein Schnappschuss und danach je Speichern nur ein Journaleintrag mit den Patches seit dem
// letzten Speichern (`diff` nutzt die geteilte Struktur, kostet also so viel wie die Änderung). Der Schnappschuss wird
// in kleinen Scheiben serialisiert (kein langer Block im Hauptthread) und erst geschrieben, wenn das Journal lang wird.
// Beim Start: Schnappschuss + Journal nachspielen.

import type { State } from "../domain/types";
import type { Envelope } from "./types";
import { migrateState, repairDataKeys } from "../domain/status";
import { mailTextMigrieren } from "../domain/mail-text";
import { platform, takeBootJournal, takeBootState } from "./index";
import { WEB_KEY } from "./web";
import { applyPatches, diff, type Patch } from "../store/patches";
import { setBootDigest, digestFits, digestHead, type Digest } from "../domain/digest";
import { applyDigestChanges, digestChanges, digestSteps } from "../domain/digest-compute";
import { CHUNK_TARGET, LAZY_SECTIONS, SECTION_LINE_END, decodeLines, deferPatches, fixOnParse, isPending, pendingSections, splitLines, sectionLineStart, splitsSection } from "./sections";
import { meldeGroesse } from "./groessen";
import { appLog } from "./applog";

// gespeicherte Mails von vor 0.1.63: Platzhalter beim Parsen des Bereichs entfernen (#294)
fixOnParse("mails", (m) => mailTextMigrieren(m as { body?: unknown }));

/** Datenstände, die diese Version liest: 2 (feste Bucketklassen) wird beim Lesen auf 3 (Statusmodell) migriert.
 *  scripts/release.mjs schreibt die Liste als `stateVersions` ins Update-Manifest; der Rückweg auf eine ältere Version
 *  (features/about) wird nur angeboten, wenn sie den heutigen Datenstand liest – sonst begänne sie leer. */
export const STATE_VERSIONS: readonly number[] = [2, 3];
const valid = (s: unknown): s is State => STATE_VERSIONS.includes((s as { version?: number } | null)?.version ?? 0);

interface JournalEntry {
  seq: number;
  patches?: Patch[];
  mode?: Envelope["mode"];
  /** Abgleich-Buchhaltung ganz … */
  known?: string[];
  /** … oder als Änderung (meist: wenige Knoten dazu/weg) */
  knownAdd?: string[];
  knownDel?: string[];
  /** geänderte Werte des Auszugs für den Start (domain/digest.ts) */
  digest?: Digest;
}

/** Ab so vielen Einträgen (Mails, Aufgaben, Termine …) speichert das Web inkrementell in IndexedDB */
const BIG = 20_000;
// (ausstehende Bereiche: Stand kam aus dem Journalspeicher, ohne sie zu parsen)
const size = (s: State) => (pendingSections(s).length ? Infinity : 0) || s.mails.length + s.tasks.length + s.events.length + s.activities.length + s.work.length + s.chat.length + s.files.length + s.contacts.length + s.pages.length;
const journaling = (s: State) => !!platform.journal && (platform.kind !== "web" || size(s) > BIG);

/**
 * Ab so viel Journal einen neuen Schnappschuss schreiben (im Leerlauf, in Scheiben): jeder Start liest und parst das
 * Journal ganz – große Abgleiche (Tausende Dateiknoten) sollen nicht bei jedem Start nachgespielt werden
 */
const FOLD_ENTRIES = 400;
const FOLD_BYTES = 2_000_000;

/** Im Journalmodus: zuletzt gespeicherte Hülle (Basis des nächsten Eintrags) */
let base: Envelope | null = null;
/** Auszug für den Start zum zuletzt geschriebenen Stand (null = unbekannt: beim nächsten Speichern ganz) */
let digest: Digest | null = null;
/** Ein `light`-Eintrag hat den Stand ohne Auszug geschrieben: das nächste reguläre Speichern rechnet ihn nach */
let digestStale = false;
let seq = 0;
let entries = 0;
let bytes = 0;
let chain: Promise<void> = Promise.resolve();
/** Speicheraufträge in der Kette, die noch nicht fertig sind (hängt die Kette, hält jeder seinen ganzen Stand fest, #331) */
let offen = 0;
const enqueue = (job: () => Promise<void>) => {
  offen += 1;
  return (chain = chain
    .then(job)
    .then(saveOk, saveFailed)
    .finally(() => void (offen -= 1)));
};
meldeGroesse("speichern.offen", () => offen);

/**
 * Speichern gescheitert (Platte voll, Datei gesperrt, Speicher des Fensters voll): früher nur in der Konsole – die
 * Änderungen gingen beim nächsten Start still verloren. Jetzt ein Hinweis mit „Erneut versuchen“; das nächste
 * Speichern schreibt den ganzen Stand (ein fehlender Journaleintrag ließe spätere Einträge ins Leere zeigen).
 */
let saveBroken = false;
/** gescheiterte Speichervorgänge seit dem Start (`saveEnvelopeDurably` sagt nur zu, wenn dazwischen keiner scheiterte) */
let failures = 0;
/** zuletzt zu speichernder Stand („Erneut versuchen“ schreibt ihn ganz) */
let lastEnvelope: Envelope | null = null;
function saveFailed(error: unknown) {
  console.error("Zustand nicht gespeichert", error);
  failures += 1;
  base = null;
  const first = !saveBroken;
  saveBroken = true;
  void import("./hinweis-melden").then((m) => m.meldeSpeichern(error, first, () => lastEnvelope && saveEnvelope(lastEnvelope, { snapshot: true })));
}
function saveOk() {
  if (!saveBroken) return;
  saveBroken = false;
  void import("./hinweis-melden").then((m) => m.speichernBehoben());
}

/**
 * Nummer des letzten Eintrags, der sicher auf der Platte steht, neben dem Zustand (#402). Lädt der Start einen Stand mit
 * kleinerer Nummer, ist er älter als der zuletzt gespeicherte – gleich, wodurch (Sicherung wiederhergestellt, `state.json`
 * beschädigt, Dateien zurückkopiert). Der Merker folgt dem Schreiben, kann also nie zu hoch stehen: kein Fehlalarm
 */
const STAND_KEY = "bergwork:stand-nr";
const spiegelt = () => platform.kind !== "web" && typeof localStorage !== "undefined";
function merkeStand(nr: number | null) {
  if (!spiegelt()) return;
  try {
    if (nr === null) localStorage.removeItem(STAND_KEY);
    else localStorage.setItem(STAND_KEY, String(nr));
  } catch {
    /* Speicher voll bzw. gesperrt: dann wird ein älterer Stand nicht erkannt */
  }
}
/** Zeitpunkt für den ersten Journaleintrag nach dem Laden eines älteren Stands (`base` trägt ihn schon) */
let aelterOffen: string | null = null;
function pruefeStand(env: Envelope) {
  if (!spiegelt()) return;
  const bekannt = Number(localStorage.getItem(STAND_KEY) ?? "0");
  if (!(bekannt > seq)) return;
  aelterOffen = new Date().toISOString();
  env.state.wiederhergestellt = aelterOffen;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "zustand", `älterer Stand geladen: Eintrag ${seq} statt ${bekannt} – Automationen fragen vor Post nach außen für frühere Ereignisse`);
}

/** Gespeicherten Zustand lesen (Web: roher Zustand, Tauri: Hülle mit Modus) und das Journal nachspielen */
export function loadEnvelope(): Envelope | null {
  const raw = takeBootState();
  const lines = takeBootJournal();
  if (!raw) {
    // ganz neu (kein Zustand): der Merker gehört zu nichts mehr
    merkeStand(null);
    return null;
  }
  let env: Envelope | null = null;
  // Zeilenformat (platform/sections.ts): Hülle mit dem Kern, dann große Bereiche; eine Zeile = altes Format
  const rows = typeof raw === "string" ? raw.split("\n") : Array.isArray(raw) ? raw.flatMap(splitLines) : raw.lines;
  let legacy = rows.length === 1;
  try {
    const parsed = decodeLines<Envelope | State>(rows);
    if ("format" in parsed && valid(parsed.state)) env = { ...parsed, state: migrateState(parsed.state) };
    else if (valid(parsed)) env = { format: 1, mode: "demo", state: migrateState(parsed as State) };
    // #294: Mail-Text ohne „[cid:…]“ – ausstehender Bereich erst, wenn er ohnehin geparst wird, sonst jetzt
    if (env && !isPending(env.state, "mails")) for (const m of env.state.mails ?? []) mailTextMigrieren(m);
  } catch {
    /* beschädigt: neu anfangen (Tauri lädt vorher selbst die letzte Sicherung) */
    legacy = false;
  }
  digest = digestFits(env?.digest) ? env!.digest! : null;
  if (env) delete env.digest;
  if (!env || !lines) {
    if (env) setBootDigest(env.state, digest, (key) => isPending(env!.state, key));
    return env;
  }
  // Journal nachspielen (Einträge nach dem Schnappschuss)
  seq = env.seq ?? 0;
  const replay: JournalEntry[] = [];
  let replayBytes = 0;
  for (const line of lines) {
    try {
      const e = JSON.parse(line) as JournalEntry;
      if (e.seq > seq) {
        replay.push(e);
        replayBytes += line.length;
      }
    } catch {
      break;
    }
  }
  replay.sort((a, b) => a.seq - b.seq);
  if (replay.length) {
    // frisch gelesener Zustand gehört noch niemandem: direkt anwenden (ohne Immer-Entwurf), alle Einträge in einem
    // Durchgang (Positionskarten großer Listen einmal statt je Eintrag). Patches in noch nicht geparste Bereiche
    // warten, bis der Bereich gebraucht wird (platform/sections.ts).
    const now: Patch[] = [];
    for (const e of replay) {
      if (e.patches) for (const p of deferPatches(env.state, e.patches)) now.push(p);
      if (e.mode) env.mode = e.mode;
      if (e.digest) digest = digest ? applyDigestChanges(digest, e.digest) : digestFits(e.digest) ? e.digest : null;
      if (e.known) env.known = e.known;
      if (e.knownAdd || e.knownDel) {
        const set = new Set(env.known ?? []);
        for (const id of e.knownDel ?? []) set.delete(id);
        for (const id of e.knownAdd ?? []) set.add(id);
        env.known = [...set];
      }
    }
    applyPatches(env.state, now);
    seq = replay.at(-1)!.seq;
    // #347: Datennamen auf dem Endstand reparieren – das Journal brachte Schlüssel zurück, die `migrateState` im
    // Schnappschuss schon ersetzt hatte. Nur lokal; die nächsten Einträge tragen die Reparatur nicht (Diff gegen `base`),
    // sie läuft bei jedem Laden, bis der nächste Schnappschuss sie enthält.
    repairDataKeys(env.state);
  }
  pruefeStand(env);
  base = env;
  const loaded = env;
  setBootDigest(loaded.state, digest, (key) => isPending(loaded.state, key));
  entries = replay.length;
  bytes = replayBytes;
  // Journal erst in einen neuen Schnappschuss falten, wenn es lang ist (wie beim Speichern) – nicht bei jedem Start:
  // den ganzen Zustand neu zu schreiben kostet direkt nach dem Start Rechenzeit, das Nachspielen nur Millisekunden.
  // Großer Stand im alten Format (eine Zeile): einmal im neuen Format schreiben, damit der nächste Start schnell ist.
  if (entries > FOLD_ENTRIES || bytes > FOLD_BYTES || (legacy && LAZY_SECTIONS.some((k) => splitsSection(k, (env!.state as unknown as Record<string, unknown>)[k])))) scheduleSnapshot();
  return env;
}

export const saveDelay = platform.kind === "web" ? 120 : 400;

/**
 * Speichern. Kleiner Zustand: ganz (wie bisher). Großer Zustand: Journaleintrag mit den Änderungen seit dem letzten
 * Speichern; `snapshot` (neuer Zustand, z. B. Demo gestartet) schreibt gleich einen ganzen Schnappschuss.
 */
export function saveEnvelope(envelope: Envelope, opts: { snapshot?: boolean; light?: boolean } = {}): Promise<void> {
  lastEnvelope = envelope;
  const j = platform.journal;
  if (!j || !journaling(envelope.state)) {
    if (base) {
      // wieder klein (Beispieldaten zurückgesetzt): Journal verwerfen, ab jetzt wie bisher
      base = null;
      // still: altes Journal: der nächste Start liest state.json
      void j?.clear?.().catch(() => undefined);
    }
    const json = platform.kind === "web" ? JSON.stringify(envelope.state) : JSON.stringify(envelope);
    return platform.saveState(json).then(saveOk, saveFailed);
  }
  if (!base || opts.snapshot) {
    aelterOffen = null;
    return snapshot(envelope);
  }
  const entry: JournalEntry = { seq: 0 };
  const patches = diff(base.state, envelope.state);
  if (aelterOffen) {
    if (envelope.state.wiederhergestellt === aelterOffen) patches.unshift({ op: "set", path: ["wiederhergestellt"], value: aelterOffen });
    aelterOffen = null;
  }
  if (patches.length) entry.patches = patches;
  if (envelope.mode !== base.mode) entry.mode = envelope.mode;
  if (envelope.known !== base.known) Object.assign(entry, knownChange(base.known ?? [], envelope.known ?? []));
  // `light`: nur die Änderungen ins Journal, sofort und billig (Ereignisse der Automationen vor dem Lauf); den Auszug
  // (Startbeschleunigung, ~50 ms im großen Mandanten) rechnet das nächste reguläre Speichern nach
  const changed = envelope.state !== base.state;
  if (opts.light && changed) digestStale = true;
  const state = !opts.light && (changed || digestStale) ? envelope.state : null;
  if (state) digestStale = false;
  base = envelope;
  if (!entry.patches && !entry.mode && !entry.known && !entry.knownAdd && !entry.knownDel && !state) return chain;
  // In der Warteschlange: Auszug für den nächsten Start (in Scheiben, nur geänderte Werte – ganz, falls bisher
  // unbekannt), dann Nummer vergeben und anhängen. Reihenfolge der Einträge bleibt die der Änderungen.
  enqueue(async () => {
    if (state) {
      const next = await digestSliced(state);
      const changes = digestChanges(digest ?? {}, next);
      if (changes) entry.digest = changes;
      digest = next;
    }
    if (!entry.patches && !entry.mode && !entry.known && !entry.knownAdd && !entry.knownDel && !entry.digest) return;
    seq += 1;
    entry.seq = seq;
    const line = JSON.stringify(entry);
    entries += 1;
    bytes += line.length;
    await j.append([line]);
    merkeStand(entry.seq);
    if (entries > FOLD_ENTRIES || bytes > FOLD_BYTES) scheduleSnapshot();
  });
  return chain;
}

/**
 * Wiederherstellen einer Sicherung ist angefordert (graph/device-backups.ts): bis zum Neuladen schreibt die Rust-Seite
 * nichts mehr (statefile.rs `restore_pending`), meldet aber Erfolg – ab jetzt nichts mehr als dauerhaft zusagen
 */
let durableStopped = false;
export function stopDurableSaves(stop = true) {
  durableStopped = stop;
}

/**
 * Jetzt auf die Platte, mit Ergebnis (Merker „Sendeaufruf abgesetzt“ vor `POST …/send`, graph/exec.ts). `true` erst,
 * wenn der Stand geschrieben und auf die Platte gebracht ist: Desktop/Android schreiben über die Rust-Seite
 * (src-tauri/src/statefile.rs – Journal `append` mit `sync_data`, Schnappschuss `replace_file` mit `sync_all`), der
 * Aufruf kehrt erst danach zurück. `false`: Schreiben gescheitert (auch ein früheres, noch nicht nachgeholtes) oder
 * dieser Speicher sagt es nicht zu (Web: IndexedDB/localStorage; Wiederherstellen angefordert).
 */
export async function saveEnvelopeDurably(envelope: Envelope): Promise<boolean> {
  if (!platform.journal?.durable || durableStopped || !journaling(envelope.state)) return false;
  return saveConfirmed(envelope, true);
}

/** Bestätigung des Speichers, auch wenn dieser Stand schon in der Kette wartet. Vor dem Update
 * regulär samt Start-Auszug schreiben, bei einem Aufruf nach außen nur die Änderungen. */
export async function saveConfirmed(envelope: Envelope, light = false): Promise<boolean> {
  if (durableStopped) return false;
  const before = failures;
  // wartet auf die ganze Kette: auf den eigenen Eintrag bzw. – ohne Änderung seit dem letzten Speichern – auf den,
  // der diesen Stand schon trägt. Scheiterte vorher etwas, schreibt `saveEnvelope` den ganzen Stand (`base` = null)
  await saveEnvelope(envelope, { light });
  return failures === before && !saveBroken && !durableStopped;
}

/** Auszug in Scheiben (Speichern läuft neben der Oberfläche; die Rechnung trifft meist gemerkte Werte) */
async function digestSliced(state: State): Promise<Digest> {
  const out: Digest = {};
  const steps = digestSteps(state, out);
  let started = performance.now();
  // Der Auszug ist nur eine Startbeschleunigung: scheitert er an einem unerwarteten Zustand, wird trotzdem gespeichert
  try {
    while (!steps.next().done) {
      if (performance.now() - started < 8) continue;
      await yieldToMain();
      started = performance.now();
    }
  } catch (error) {
    console.warn("Auszug nicht berechnet", error);
    return digestHead();
  }
  return out;
}

/** Änderung der Abgleich-Buchhaltung (Tausende Knoten-IDs nicht bei jedem Speichern ganz schreiben) */
function knownChange(before: string[], after: string[]): Partial<JournalEntry> {
  const a = new Set(before);
  const b = new Set(after);
  const knownAdd = after.filter((id) => !a.has(id));
  const knownDel = before.filter((id) => !b.has(id));
  if (knownAdd.length + knownDel.length > after.length / 2) return { known: after };
  return { ...(knownAdd.length ? { knownAdd } : {}), ...(knownDel.length ? { knownDel } : {}) };
}

/** Ganzer Schnappschuss (in Scheiben serialisiert); Journal bis hierher wird danach verworfen */
function snapshot(envelope: Envelope): Promise<void> {
  base = envelope;
  entries = 0;
  bytes = 0;
  // in der Warteschlange: Nummer des letzten Eintrags davor und Auszug (spätere Einträge beziehen sich auf ihn)
  return enqueue(async () => {
    const at = seq;
    const next = (digest = await digestSliced(envelope.state));
    const parts = await serialize({ ...envelope, seq: at, digest: next });
    await platform.journal!.snapshot(parts, at);
    merkeStand(at);
    if (platform.kind === "web") {
      try {
        localStorage.removeItem(WEB_KEY);
      } catch {
        /* privat */
      }
    }
  });
}

// Einen Takt abgeben über EINEN dauerhaft gehaltenen MessageChannel (wie der React-Scheduler): Ein je Aufruf neuer
// Kanal, auf den nichts mehr zeigt, darf die Speicherbereinigung samt wartender Nachricht einsammeln – das Versprechen
// löst nie auf, die Speicherkette steht für immer und jedes spätere Speichern mit ihr. In Node nachgewiesen
// (24.11.2026: Hänger nach einigen Tausend Abgaben unter Speicherdruck, absturz.test.ts lief unter Last in den
// Timeout). Absichtlich kein eigenes Modul: es wäre ein weiterer Chunk im Startpfad (scripts/bundle-budget.mjs).
/** Node (Tests, Skripte): ein Port mit Empfänger hält den Prozess wach – nur solange jemand wartet */
type NodePort = MessagePort & { ref?: () => void; unref?: () => void };

let channel: MessageChannel | null = null;
const waiting: (() => void)[] = [];

export function yieldToMain(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!channel) {
      const ch = new MessageChannel();
      // Reihenfolge bleibt: je Nachricht genau der älteste Wartende
      ch.port1.onmessage = () => {
        const next = waiting.shift();
        if (!waiting.length) (ch.port1 as NodePort).unref?.();
        next?.();
      };
      channel = ch;
    }
    if (!waiting.length) (channel.port1 as NodePort).ref?.();
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });
}

let snapTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSnapshot() {
  if (snapTimer) return;
  snapTimer = setTimeout(() => {
    const run = () => {
      snapTimer = undefined;
      // Ein Projektfenster liest gerade Schnappschuss + Journal: nicht dazwischen neu falten
      if (writesHeld()) return scheduleSnapshot();
      if (base) void snapshot(base);
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 10_000 });
    else run();
  }, 2000);
}


/**
 * Schnappschuss als Text in Scheiben (kein langer Block im Hauptthread; der Zustand ist unveränderlich, das Ergebnis
 * bleibt ein Stand). Zeilenformat (platform/sections.ts): erste Zeile = Hülle mit dem Kern des Zustands – genau
 * `JSON.stringify` ohne die großen Bereiche –, danach je großem Bereich Zeilen `{"k":…,"v":[…]}` zu ~1 MB. Ein Teil
 * `"\n"` steht allein (Speicher darf dort in Blöcke teilen). Ohne große Bereiche: eine Zeile wie `JSON.stringify`.
 */
export async function serialize(envelope: Envelope, budgetMs = 8): Promise<string[]> {
  const parts: string[] = [];
  let started = performance.now();
  const breathe = async () => {
    if (performance.now() - started < budgetMs) return;
    await yieldToMain();
    started = performance.now();
  };
  const sections: [string, unknown[]][] = [];
  // Hülle und Zustand als Objekte (Reihenfolge der Felder wie JSON.stringify), große Listen in Scheiben
  const object = async (o: object, top: boolean) => {
    parts.push("{");
    let first = true;
    for (const [key, value] of Object.entries(o)) {
      if (value === undefined || typeof value === "function") continue;
      if (!top && splitsSection(key, value)) {
        sections.push([key, value as unknown[]]);
        continue;
      }
      const prefix = `${first ? "" : ","}${JSON.stringify(key)}:`;
      first = false;
      if (top && key === "state") {
        parts.push(prefix);
        await object(value as object, false);
      } else if (Array.isArray(value) && value.length > 200) {
        parts.push(`${prefix}[`);
        for (let i = 0; i < value.length; i += 200) {
          const chunk = JSON.stringify(value.slice(i, i + 200));
          parts.push(`${i ? "," : ""}${chunk.slice(1, -1)}`);
          await breathe();
        }
        parts.push("]");
      } else parts.push(prefix + JSON.stringify(value));
      await breathe();
    }
    parts.push("}");
  };
  await object(envelope, true);
  for (const [key, list] of sections) {
    let size = CHUNK_TARGET;
    for (let i = 0; i < list.length; i += 200) {
      const chunk = JSON.stringify(list.slice(i, i + 200)).slice(1, -1);
      if (size >= CHUNK_TARGET) {
        if (i) parts.push(SECTION_LINE_END);
        parts.push("\n", sectionLineStart(key));
        size = 0;
      } else parts.push(",");
      parts.push(chunk);
      size += chunk.length;
      await breathe();
    }
    parts.push(SECTION_LINE_END);
  }
  return parts;
}

/** Ausstehendes schreiben (Fenster schließt) */
export function settledSaves(): Promise<void> {
  return chain;
}

// Projekt in eigenem Fenster (store/fenster-leiter.ts): Das neue Fenster liest den gespeicherten Stand wie beim
// Start (schnell, große Bereiche erst bei Bedarf) und übernimmt danach die Änderungen des Hauptfensters. Dazwischen
// darf nichts geschrieben werden, sonst läse es einen neueren Stand als den angesagten (oder Schnappschuss und Journal
// aus verschiedenen Ständen). Das Speichern wartet so lange (höchstens `HOLD_MAX`); Schließen speichert trotzdem.
const HOLD_MAX = 20_000;
const holds = new Map<string, ReturnType<typeof setTimeout>>();

/** Schreiben anhalten, bis `release` (bzw. spätestens nach 20 s) */
export function holdWrites(key: string): () => void {
  clearTimeout(holds.get(key));
  const release = () => {
    clearTimeout(holds.get(key));
    holds.delete(key);
  };
  holds.set(key, setTimeout(release, HOLD_MAX));
  return release;
}

/** Ist das Schreiben gerade angehalten? */
export const writesHeld = () => holds.size > 0;

/** Andere Tabs desselben Browsers (nur Web) */
export function onExternalState(listener: (state: State) => void) {
  if (platform.kind !== "web" || typeof window === "undefined") return;
  window.addEventListener("storage", (event) => {
    if (event.key !== WEB_KEY || !event.newValue) return;
    try {
      const next = JSON.parse(event.newValue) as State;
      if (valid(next)) listener(migrateState(next));
    } catch {
      /* ignorieren */
    }
  });
}
