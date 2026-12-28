// Zentraler Zustand: ein Snapshot, unveränderlich ersetzt. Änderungen laufen über `mutate`, das einen Entwurf
// bearbeitet (Immer: nur geänderte Pfade werden kopiert, der Rest wird geteilt), Undo/Redo pflegt und über die
// Plattform speichert (Web: localStorage, Desktop: Datei in userData). Adapter (Dateisystem, Microsoft Graph) hören über
// `onStateChange` mit und schreiben Ergebnisse von außen über `applyExternal` zurück (ohne Undo-Eintrag).
//
// Rückgängig speichert je Schritt nur die Gegenänderung (Patches, Listeneinträge per ID) und wendet sie auf den
// aktuellen Zustand an: Was zwischendurch von außen kam, bleibt erhalten und wird nie zurückgeschrieben.

import { useRef, useSyncExternalStore } from "react";
import type { State } from "../domain/types";
import { loadStandardSeed, seedFlavor, seedReady, standardSeed, variant, variantSeed } from "./variant";
import { currentLang, loadSeedTexts, seedCatalog } from "../i18n";
import { loadEnvelope, onExternalState, saveConfirmed, saveDelay, saveEnvelope, saveEnvelopeDurably, settledSaves, writesHeld } from "../platform/persist";
import { platform } from "../platform";
import type { AppMode, Envelope } from "../platform/types";
import { applyPatches, diff, produce, type Patch } from "./patches";
import { ablageBelegen, ablageWiederDa } from "../domain/ablage-schutz";
import { markCommitted } from "../domain/files";
import { markDerived, markStateCommitted, setPendingCheck } from "../domain/indexes";
import { dropPending, hydrateStep, hydrating, isPending, onSectionReady, steppingNow, type LazySection } from "../platform/sections";
import { digestSteps } from "../domain/digest-compute";
import { meldeGroesse } from "../platform/groessen";
import { afterFirstFrame } from "../platform/after-paint";

/** Neuer Zustand ist übernommen: Indexe dürfen ihn zwischenspeichern (Dateien erst, wenn sie geparst sind) */
function committed(s: State) {
  if (!isPending(s, "files")) markCommitted(s.files);
  markStateCommitted(s);
}

const HISTORY = 100;

/** Woher eine Zustandsänderung kommt (`remote`: Projektfenster übernimmt den Stand des Hauptfensters) */
export type ChangeSource = "mutate" | "undo" | "redo" | "external" | "reset" | "remote";

// Prüfdaten (`?seed=edge|empty|agentur|allgemein|gross`, store/variant.ts) ersetzen den gespeicherten Stand (nur Web)
/** Beispieldaten dieser Sitzung in der App-Sprache (auch für „Beispieldaten zurücksetzen“) */
// Die Standarddaten (domain/seed.ts) liegen nicht im Startpfad: main.tsx lädt sie vor dem Store, wenn kein Stand
// gespeichert ist; „Demo starten“ und „zurücksetzen“ laden sie sonst erst bei Bedarf.
const demoSeed = (): State => variantSeed() ?? standardSeed();
/**
 * `fn` sofort, wenn die Beispieldaten geladen sind, sonst nach dem Nachladen. Das Ergebnis sagt, wann es gelaufen ist:
 * nach einem frischen Modulstart kommen die Beispieldaten asynchron, wer danach liest, wartet darauf.
 */
const withSeed = (fn: () => void): Promise<void> => {
  // Texte der Beispieldaten in der aktuellen Sprache: nach einem Sprachwechsel lädt der Katalog erst nach. Ohne ihn
  // fiele `seed()` auf das deutsche Standardbüro zurück (#422)
  const lang = currentLang();
  const texte = seedCatalog(seedFlavor, lang) === undefined ? loadSeedTexts(seedFlavor, lang).catch(() => undefined) : null;
  return seedReady() && !texte ? (fn(), Promise.resolve()) : Promise.all([seedReady() ? undefined : loadStandardSeed(), texte]).then(() => fn());
};
// Messpunkte (User Timing, docs/PERFORMANCE.md): Zustand laden bzw. Beispieldaten erzeugen, Speichern
const bootStarted = performance.now();
// (der große Prüfmandant wird gespeichert und beim nächsten Start geladen wie ein echter Stand)
const boot = variant && variant !== "gross" ? null : loadEnvelope();
let mode: AppMode = boot?.mode ?? "demo";
let known: string[] = boot?.known ?? [];
let state: State = boot?.state ?? initial();
/** Geladener Zustand (große Bereiche ggf. noch als Text, platform/sections.ts) */
const bootState = state;
committed(state);
performance.measure("bw:state", { start: bootStarted });
/** Ein Schritt: Patches, die ihn rückgängig (`past`) bzw. erneut (`future`) machen */
interface Step {
  label: string;
  patches: Patch[];
  /**
   * Beim Rückgängigmachen anwenden (#407): nimmt aus den Patches, was inzwischen nicht mehr zurückgenommen werden darf
   * (z. B. eine abgelegte Datei, die seitdem bearbeitet wurde). Liefert die anzuwendenden Patches.
   */
  schutz?: (s: State, patches: Patch[]) => Patch[];
}

/** Marke eines Rückgängig-Schritts (für `mutateSplit` `folgtAuf`) */
export type SchrittMarke = object;

/** Schritt der Änderung, die die Beobachter gerade melden (nur während `commit`) */
let gelegt: Step | undefined;

/**
 * Rückgängig-Schritt der gerade gemeldeten Änderung – nur in einem `onStateChange`-Beobachter gültig, sonst und bei
 * Änderungen ohne Schritt (Abgleich, Rückgängig, `undoable: false`) undefined. Automationen hängen ihre Folgen daran (#407).
 */
export function letzterSchritt(): SchrittMarke | undefined {
  return gelegt;
}

/** Liegt dieser Schritt noch oben (nichts dazwischen, nicht zurückgenommen)? */
export function obenAuf(marke: SchrittMarke): boolean {
  return past.at(-1) === marke;
}

/**
 * Patches eines Rückgängig-Schritts (bzw. Wiederholen ohne Schutz), wie sie gleich angewendet werden – der eine Weg für
 * Strg Z/Y, `undoThis` und `revertSteps` (#407): mit Schutz ist belegt, was sie entfernen (der Abgleich darf es
 * nachträglich löschen); was sie wieder einfügen, verliert seinen Beleg.
 */
function anzuwenden(step: Pick<Step, "patches" | "schutz">, s: State, schuetzen = true): Patch[] {
  const patches = schuetzen && step.schutz ? step.schutz(s, step.patches) : step.patches;
  if (schuetzen && step.schutz) ablageBelegen(s, patches);
  ablageWiederDa(patches);
  return patches;
}
let past: Step[] = [];
let future: Step[] = [];
const listeners = new Set<() => void>();
const changeListeners = new Set<(prev: State, next: State, source: ChangeSource) => void>();
// Größen im Protokoll (platform/groessen.ts, #331): Verlauf (Schritte, Patches) und Zuhörer
meldeGroesse("store.verlauf", () => past.length + future.length);
meldeGroesse("store.verlaufPatches", () => past.reduce((n, x) => n + x.patches.length, 0) + future.reduce((n, x) => n + x.patches.length, 0));
meldeGroesse("store.hoerer", () => listeners.size + changeListeners.size);

/** Erster Start: Web zeigt sofort die Beispieldaten, die App die Anmeldung (Microsoft oder Demo) */
function initial(): State {
  // Gespeicherter Stand unlesbar, Beispieldaten deshalb nicht vorgeladen (selten): kurz leer, dann Beispieldaten
  if (!seedReady()) {
    void loadStandardSeed().then(() => start("demo", initial()));
    return blankState();
  }
  const s = demoSeed();
  if (platform.kind !== "web") s.signedIn = false;
  return s;
}

function blankState(): State {
  const company = { id: "co", name: "", domain: "", sharedMailboxId: "", teamName: "" };
  return { version: 3, me: "", signedIn: false, company, people: [], projects: [], buckets: [], tasks: [], fileRoots: [], files: [], mailboxes: [], mailFolders: [], mails: [], conversations: {}, channels: [], chat: [], events: [], work: [], activities: [], timerMemory: null, contacts: [], notebooks: [], sections: [], pages: [], templates: [], sync: [] };
}

const envelope = (): Envelope => ({ format: 1, mode, state, known, savedAt: new Date().toISOString() });

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function save() {
  // Projektfenster speichern nie: den Stand schreibt allein das Hauptfenster (store/fenster-leiter.ts)
  if (replica) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // Ein Projektfenster liest gerade den gespeicherten Stand: kurz warten (platform/persist.ts `holdWrites`)
    if (writesHeld()) return save();
    saveTimer = undefined;
    const started = performance.now();
    void saveEnvelope(envelope());
    performance.measure("bw:save", { start: started });
  }, saveDelay);
}

/**
 * Jetzt dauerhaft, billig: nur die Änderungen ins Journal (ohne Start-Auszug, den holt das reguläre Speichern kurz
 * danach nach). Für Ereignisse der Automationen, die erst im Leerlauf laufen – ein Absturz dazwischen verliert nichts.
 */
export function persistNow(): Promise<void> {
  if (replica) return Promise.resolve();
  const written = saveEnvelope(envelope(), { light: true });
  save();
  return written;
}

/**
 * Jetzt auf die Platte, mit Ergebnis (platform/persist.ts `saveEnvelopeDurably`): `true` erst, wenn der Stand auf der
 * Platte steht. Projektfenster schreiben nie selbst – `false`
 */
export function persistDurably(): Promise<boolean> {
  if (replica) return Promise.resolve(false);
  const written = saveEnvelopeDurably(envelope());
  save();
  return written;
}

/** Ausstehendes Speichern sofort ausführen (Fenster schließt) */
export async function flush(): Promise<void> {
  if (replica) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    await saveEnvelope(envelope());
  }
  await settledSaves();
}

/** Vor dem Versionswechsel auch ohne Timer prüfen: ein früherer Schreibfehler hat die
 * Journalbasis verworfen. Änderungen während des Schreibens mitnehmen. Ändert sich der Stand
 * in jeder Runde, bleibt die App nach drei Versuchen offen. */
export async function flushForUpdate(): Promise<boolean> {
  if (replica) return false;
  for (let attempt = 0; attempt < 3; attempt++) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    const current = envelope();
    if (!(await saveConfirmed(current))) break;
    if (state === current.state && known === current.known && mode === current.mode) return true;
  }
  save(); // einmal im Hintergrund nachholen, auch ohne weitere Eingabe
  return false;
}

function emit() {
  cancelEmit();
  for (const listener of listeners) listener();
}

// Änderungen von außen (Dateiabgleich, Microsoft 365) kommen oft in vielen kleinen Schüben (je Ordner, je Seite):
// die Oberfläche höchstens einmal je Bild neu zeichnen. Eigene Änderungen (`mutate`, Rückgängig) sofort.
let emitFrame = 0;
let emitTimer: ReturnType<typeof setTimeout> | undefined;
function cancelEmit() {
  if (emitFrame) cancelAnimationFrame(emitFrame);
  clearTimeout(emitTimer);
  emitFrame = 0;
  emitTimer = undefined;
}
function emitSoon() {
  if (emitFrame || emitTimer || typeof requestAnimationFrame !== "function") {
    if (typeof requestAnimationFrame !== "function") emit();
    return;
  }
  emitFrame = requestAnimationFrame(emit);
  // ohne Bilder (Fenster verborgen) trotzdem nachziehen
  emitTimer = setTimeout(emit, 100);
}

/**
 * `quiet`: nur Buchhaltung (z. B. Warteschlange der Automationen) – höchstens einmal je Bild neu zeichnen;
 * `"silent"`: gar nicht neu zeichnen (die nächste Änderung zeigt es mit)
 */
function commit(next: State, source: ChangeSource, quiet: boolean | "silent" = false) {
  const prev = state;
  state = next;
  committed(next);
  save();
  if (quiet !== "silent") {
    if (quiet || source === "external" || source === "remote") emitSoon();
    else emit();
  }
  try {
    for (const l of changeListeners) l(prev, next, source);
  } finally {
    gelegt = undefined;
  }
}

export function getState(): State {
  return state;
}

/** Bei jeder Zustandsänderung (außerhalb von React, z. B. Vorbauen der Suchtexte in shell/searchWarm.ts) */
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Ganzer Zustand; zeichnet bei JEDER Änderung neu. Für Ansichten, die fast alles lesen. Shell und Teile, die nur
 * wenige Bereiche brauchen, nehmen `useStateOf`/`useSelect` (docs/PERFORMANCE.md, „Feine Store-Abos“).
 */
export function useAppState(): State {
  return useSyncExternalStore(subscribe, getState, getState);
}

/** Flache Gleichheit: gleiche Werte (Object.is) je Stelle bzw. Feld */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/**
 * Ausschnitt des Zustands: zeichnet nur neu, wenn sich das Ergebnis von `select` ändert (Standard: flach gleich).
 * `select` darf bei jedem Zeichnen neu entstehen (liest Props); es läuft je Zustandsversion höchstens einmal.
 */
export function useSelect<T>(select: (s: State) => T, eq: (a: T, b: T) => boolean = shallowEqual): T {
  const memo = useRef<{ state: State; ready: number; select: (s: State) => T; value: T } | null>(null);
  const read = () => {
    const m = memo.current;
    if (m && m.state === state && m.ready === ready && m.select === select) return m.value;
    const next = select(state);
    if (m && eq(m.value, next)) {
      memo.current = { state, ready, select, value: m.value };
      return m.value;
    }
    memo.current = { state, ready, select, value: next };
    return next;
  };
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Ganzer (aktueller) Zustand, neu gezeichnet aber nur, wenn sich einer der Werte aus `deps` ändert – meist die
 * Bereiche (`s.mails`, `s.projects` …), aus denen die Komponente rechnet. Immer teilt unveränderte Bereiche, also
 * bleibt z. B. die Projektleiste stehen, wenn sich nur Zeiten oder Dateien ändern. Was nicht in `deps` steht, wird
 * beim nächsten Zeichnen trotzdem aktuell gelesen.
 */
export function useStateOf(deps: (s: State) => readonly unknown[]): State {
  useSelect(deps);
  return state;
}

/**
 * Ganzer Zustand wie `useAppState`, ohne neu zu zeichnen, wenn sich nur Bereiche aus `ohne` ändern – für Ansichten, die
 * fast alles lesen, aber laufend geänderte Bereiche (Dateien beim Einlesen) nicht zeigen. `ohne` außerhalb der Komponente.
 */
export function useStateOhne(ohne: readonly (keyof State)[]): State {
  useSelect((s) => (Object.keys(s) as (keyof State)[]).filter((k) => !ohne.includes(k)).map((k) => peekSection(s, k as LazySection)));
  return state;
}

// ---------------------------------------------------------------- Große Bereiche nach dem Start (platform/sections.ts)
//
// Der Startzustand parst große Bereiche (Mails, Zeitsegmente …) erst beim ersten Zugriff. Wird einer geparst (Zugriff
// oder Leerlauf), ist er derselbe Zustand – Abos rechnen ihren Ausschnitt neu (`ready`) und zeichnen, wenn er sich
// ändert. Teile der ersten Ansicht, die große Bereiche nur für Zahlen brauchen, hängen sie über `peekSection` an und
// zeigen bis dahin die Zahlen aus dem gespeicherten Auszug (domain/digest.ts), statt den Start aufzuhalten.

setPendingCheck(isPending);

/** Zahl der seit dem Start geparsten Bereiche (Teil des Abo-Schlüssels) */
let ready = 0;
let readySoon = false;
onSectionReady((key, value) => {
  markDerived(value);
  if (key === "files") markCommitted(value as State["files"]);
  ready += 1;
  // im Leerlauf eingesetzt: der Leerlauf benachrichtigt (nach dem Vorrechnen, siehe `startHydration`)
  if (steppingNow()) return;
  // Zugriff, kann mitten im Zeichnen passieren: danach benachrichtigen
  if (readySoon) return;
  readySoon = true;
  queueMicrotask(() => {
    readySoon = false;
    emit();
  });
});

/**
 * Eine Quelle außerhalb des Zustands hat sich geändert, aus der Selektoren rechnen (Zahl „Einzusortieren“ aus dem
 * Datei-Index, platform/intake-index.ts): alle Abos rechnen ihren Ausschnitt neu und zeichnen, wenn er sich ändert.
 */
export function refreshDerived(): void {
  ready += 1;
  emit();
}

/** Bereich, falls schon geparst – sonst undefined, ohne ihn zu parsen (für Abo-Abhängigkeiten) */
export function peekSection<K extends LazySection>(s: State, key: K): State[K] | undefined {
  return isPending(s, key) ? undefined : s[key];
}

/** Ausstehende Bereiche Block für Block im Leerlauf parsen (nach der ersten Ansicht; Zugriffe parsen sofort) */
let hydrateStarted = false;
const hydrated: (() => void)[] = [];
/** Reihenfolge: was die Hülle zuerst braucht (Zeitleiste, Projektleiste), dann der Rest */
const ORDER: LazySection[] = ["work", "activities", "mails", "files", "events", "chat", "contacts", "pages"];
/**
 * Nach dem Einsetzen eines Bereichs im Leerlauf vorrechnen, was die gezeigte Hülle sofort neu rechnen würde (Mails:
 * Index, geteilte Kopien, Projektzahlen – bis dahin gilt der Auszug), in kleinen Schritten; dann neu zeichnen.
 */
const WARM: Partial<Record<LazySection, (s: State) => Iterator<unknown>>> = { mails: (s) => digestSteps(s, {}) };
export function startHydration(): void {
  if (hydrateStarted || !hydrating()) return;
  hydrateStarted = true;
  const idle = (fn: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 150 }) : setTimeout(fn, 0));
  let warm: Iterator<unknown> | null = null;
  const step = () => {
    const started = performance.now();
    // ein Block ~10–20 ms; nach 8 ms Pause, damit Eingaben und Bilder dazwischen kommen
    while (performance.now() - started < 8) {
      if (warm) {
        if (!warm.next().done) continue;
        warm = null;
        emit();
        break;
      }
      if (!hydrating()) break;
      const finished = hydrateStep(ORDER);
      if (!finished) continue;
      const make = WARM[finished];
      // nur, solange der Zustand noch der geladene ist (sonst rechnet ohnehin die nächste Änderung)
      if (make && !isPending(state, finished) && state === bootState) warm = make(state);
      else {
        emit();
        break;
      }
    }
    if (warm || hydrating()) return void idle(step);
    performance.mark("bw:hydrated");
    for (const fn of hydrated.splice(0)) fn();
  };
  idle(step);
}

/**
 * Vorrechnen im echten Leerlauf (ohne Frist), in Scheiben von ~8 ms: z. B. Sätze je Zeitsegment für die Auswertung.
 * Läuft nach dem Parsen der großen Bereiche; was es rechnet, liegt in Zwischenspeichern je Datenstand.
 */
export function warmWhenIdle(start: () => Iterator<unknown> | Promise<Iterator<unknown>>): void {
  if (typeof requestIdleCallback !== "function") return;
  // nach dem ersten Bild: sonst lädt `start` seine Module noch davor (#336)
  void whenHydrated()
    .then(() => afterFirstFrame())
    .then(start)
    .then((it) => {
      const step = (deadline: IdleDeadline) => {
        const started = performance.now();
        while (Math.min(deadline.timeRemaining(), 8 - (performance.now() - started)) > 0) if (it.next().done) return;
        requestIdleCallback(step);
      };
      requestIdleCallback(step);
    })
    .catch((error) => console.error("Vorrechnen", error));
}

/** Wartet, bis alle großen Bereiche geparst sind (Leerlaufarbeit nach dem Start, z. B. Dateiabgleich) */
export function whenHydrated(): Promise<void> {
  if (!hydrating()) return Promise.resolve();
  // startet mit der ersten Ansicht; ohne sie (z. B. Anmeldeseite) spätestens nach 1,5 s
  setTimeout(startHydration, 1500);
  return new Promise((resolve) => hydrated.push(resolve));
}

/** Jede Zustandsänderung mit Herkunft (für Adapter wie den Dateiabgleich) */
export function onStateChange(listener: (prev: State, next: State, source: ChangeSource) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/**
 * Ändert den Zustand. `fn` bekommt einen Entwurf und darf ihn direkt verändern.
 * `label` erscheint bei Rückgängig. `undoable: false` für Zeiterfassungs-Ticks u. ä.
 */
export function mutate(label: string, fn: (draft: State) => void, options: { undoable?: boolean; quiet?: boolean | "silent" } = {}): void {
  const { next } = produce(state, fn);
  if (next === state) return;
  if (replica) return void toLeader("mutate", label, next, options.undoable !== false);
  if (options.undoable !== false) {
    const patches = diff(next, state);
    if (patches.length) {
      past.push((gelegt = { label, patches }));
      if (past.length > HISTORY) past.shift();
      future = [];
    }
  }
  commit(next, "mutate", options.quiet);
}

/**
 * Ein Commit aus zwei Teilen: `tracked` wird ein Rückgängig-Schritt (Gegenänderung wird geliefert), `untracked` kommt
 * ohne Rückgängig dazu und sieht diese Gegenänderung (Automationen: Änderungen eines Laufs + Protokoll + Warteschlange
 * in einer Änderung statt vier – jede kostet ein Neuzeichnen).
 */
export function mutateSplit(
  label: string,
  tracked: (draft: State) => void,
  untracked: (draft: State, undo: Patch[]) => void,
  opts: {
    /**
     * Folge dieses Schritts (#407: Automation nach dem Zuordnen): ist er noch der oberste, kommt die Gegenänderung in ihn
     * – ein Strg Z nimmt beides zurück. Liegt etwas dazwischen, ein eigener Schritt (das Dazwischenliegende bleibt).
     */
    folgtAuf?: SchrittMarke;
    schutz?: Step["schutz"];
  } = {},
): Patch[] {
  const { next: mid } = produce(state, tracked);
  const patches = mid === state ? [] : diff(mid, state);
  const { next } = produce(mid, (d) => untracked(d, patches));
  if (next === state) return patches;
  if (replica) {
    toLeader("mutate", label, next, patches.length > 0);
    return patches;
  }
  if (patches.length) {
    const oben = past.at(-1);
    if (opts.folgtAuf && oben === opts.folgtAuf) {
      // erst die Folge zurücknehmen, dann den Schritt selbst; Schutz beider Teile
      oben.patches = [...patches, ...oben.patches];
      const [neu, alt] = [opts.schutz, oben.schutz];
      if (neu && neu !== alt) oben.schutz = alt ? (s, p) => alt(s, neu(s, p)) : neu;
      gelegt = oben;
    } else {
      past.push((gelegt = { label, patches, ...(opts.schutz ? { schutz: opts.schutz } : {}) }));
      if (past.length > HISTORY) past.shift();
    }
    future = [];
  }
  commit(next, "mutate", !patches.length);
  return patches;
}

/**
 * Wie `mutate`, liefert aber die Gegenänderung (Patches) dieses Schritts – Automationen sammeln sie je Lauf, damit
 * „Lauf rückgängig“ auch später noch genau ihre Änderungen zurücknimmt (`revertSteps`).
 */
export function mutateTracked(label: string, fn: (draft: State) => void): Patch[] {
  const { next } = produce(state, fn);
  if (next === state) return [];
  const patches = diff(next, state);
  if (replica) {
    toLeader("mutate", label, next, true);
    return patches;
  }
  if (patches.length) {
    past.push((gelegt = { label, patches }));
    if (past.length > HISTORY) past.shift();
    future = [];
  }
  commit(next, "mutate");
  return patches;
}

/**
 * Nimmt gesammelte Schritte zurück (neueste zuerst) – auf den aktuellen Zustand, wie Strg Z: Was seitdem von außen
 * kam, bleibt. Ist selbst ein Rückgängig-Schritt (Strg Z stellt den Lauf wieder her).
 */
export function revertSteps(label: string, steps: Patch[][], schutz?: Step["schutz"]): void {
  // in einem Durchgang: applyPatches friert am Ende seine Listenkopien ein, ein zweiter Aufruf im selben Entwurf
  // fände sie eingefroren vor
  const all = anzuwenden({ patches: [...steps].reverse().flat(), schutz }, state);
  mutate(label, (d) => applyPatches(d, all));
}

/**
 * Änderung von außen (Platte, Microsoft 365): kein Undo-Eintrag, Adapter schreiben sie nicht zurück.
 * Liefert `fn` false, bleibt der Zustand unverändert.
 */
export function applyExternal(fn: (draft: State) => void | boolean): void {
  const { next, result } = produce(state, fn);
  if (result === false || next === state) return;
  if (replica) return void toLeader("external", "", next, false);
  commit(next, "external");
}

export function canUndo() {
  return replica ? replica.history().canUndo : past.length > 0;
}
export function canRedo() {
  return replica ? replica.history().canRedo : future.length > 0;
}
export function undoLabel() {
  return replica ? replica.history().undoLabel : past.at(-1)?.label;
}

// ---------------------------------------------------------------- Mehrere Fenster (Projekt in eigenem Fenster)
//
// Den Datenstand führt allein das Hauptfenster (src-tauri/src/fenster.rs). Ein Projektfenster ist ein Abbild: Es
// zeigt eigene Änderungen sofort (wie gewohnt über `mutate`), schickt sie als Patches ans Hauptfenster und übernimmt
// von dort den geführten Stand (store/fenster-folger.ts). Rückgängig ist ein gemeinsamer Verlauf wie in einem Programm.

/** Verbindung eines Projektfensters zum Hauptfenster (store/fenster-folger.ts) */
export interface Replica {
  /** eigene Änderung (Patches vom aktuellen zum neuen Stand) ans Hauptfenster */
  forward(kind: "mutate" | "external", label: string, patches: Patch[], undoable: boolean): void;
  undo(): void;
  redo(): void;
  history(): { canUndo: boolean; canRedo: boolean; undoLabel?: string };
}
let replica: Replica | null = null;

/** Projektfenster: ab jetzt Abbild (vor dem ersten Zeichnen) */
export function setReplica(r: Replica): void {
  replica = r;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  past = [];
  future = [];
}

function toLeader(kind: "mutate" | "external", label: string, next: State, undoable: boolean) {
  replica!.forward(kind, label, diff(state, next), undoable);
  commit(next, kind);
}

/** Projektfenster: vom Hauptfenster geführten Stand übernehmen (ohne Verlauf, ohne Speichern) */
export function adoptLeaderState(next: State): void {
  if (next === state) return emit();
  commit(next, "remote");
}

/**
 * Hauptfenster: Änderung aus einem Projektfenster übernehmen – wie dort mit `mutate` gemacht (Rückgängig-Eintrag,
 * Adapter schreiben sie nach Microsoft 365 und auf die Platte) bzw. wie `applyExternal` (kam von außen).
 */
export function applyFromWindow(kind: "mutate" | "external", label: string, patches: Patch[], undoable: boolean): void {
  if (kind === "external") return applyExternal((d) => applyPatches(d, patches));
  mutate(label, (d) => applyPatches(d, patches), { undoable });
}

/** Wendet einen Schritt auf den aktuellen Zustand an und legt die Gegenrichtung in `other` ab */
function replay(step: Step, other: Step[], source: "undo" | "redo") {
  const patches = anzuwenden(step, state, source === "undo");
  const { next } = produce(state, (d) => applyPatches(d, patches));
  if (next === state) return;
  // der Schutz bleibt am Schritt (Strg Z, Strg Y, Strg Z: wieder geschützt); angewendet nur beim Rückgängigmachen
  other.push({ label: step.label, patches: diff(next, state), ...(step.schutz ? { schutz: step.schutz } : {}) });
  commit(next, source);
}

export function undo(): string | undefined {
  if (replica) return void replica.undo();
  const step = past.pop();
  if (!step) return undefined;
  replay(step, future, "undo");
  return step.label;
}

/**
 * „Rückgängig“ eines Hinweises: nimmt genau den eben gemachten Schritt zurück – auch wenn danach schon anderes geschah
 * (zweite Löschung, Automation, Umbenennen). Nur `undo()` nähme den jeweils letzten Schritt, also womöglich einen
 * anderen als den, von dem der Hinweis spricht. Schon zurückgenommen (Strg Z): tut nichts.
 */
export function undoThis(): () => void {
  const step = past.at(-1);
  return () => {
    if (!step) return;
    const i = past.lastIndexOf(step);
    if (i < 0) return;
    if (i === past.length - 1) {
      undo();
      return;
    }
    // weiter unten im Stapel: auf den aktuellen Stand anwenden (wie revertSteps) und den Schritt aus dem Stapel nehmen
    past.splice(i, 1);
    const patches = anzuwenden(step, state);
    mutate(step.label, (d) => applyPatches(d, patches));
  };
}

export function redo(): string | undefined {
  if (replica) return void replica.redo();
  const step = future.pop();
  if (!step) return undefined;
  replay(step, past, "redo");
  return step.label;
}

// ---------------------------------------------------------------- Modus (Demo / echt)

/** Demo = Beispieldaten ohne Konto und ohne echte Dateien; echt = Microsoft 365 und lokale Ordner */
export function getMode(): AppMode {
  return mode;
}

function start(nextMode: AppMode, next: State) {
  // ganz neuer Zustand: nicht geparste Bereiche des geladenen Stands (Text) freigeben
  if (state === bootState && hydrating()) {
    dropPending();
    for (const fn of hydrated.splice(0)) fn();
  }
  mode = nextMode;
  known = [];
  past = [];
  future = [];
  commit(next, "reset");
  flushSoon();
}

function flushSoon() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  // neuer Zustand: ganzer Schnappschuss statt Journaleintrag
  void saveEnvelope(envelope(), { snapshot: true });
}

export function resetDemo(): Promise<void> {
  return withSeed(() => start("demo", demoSeed()));
}

/** Abmelden und neu beginnen (Fehlerbild, abgebrochener erster Abgleich): Beispieldaten, abgemeldet */
export function resetSignedOut(): Promise<void> {
  return withSeed(() => {
    const s = demoSeed();
    s.signedIn = false;
    start("demo", s);
  });
}

/** Demo starten (Beispieldaten, angemeldet) */
export function startDemo(): Promise<void> {
  return withSeed(() => {
    const s = demoSeed();
    s.signedIn = true;
    start("demo", s);
  });
}

/** Echten Modus mit einem vorbereiteten Zustand starten (Microsoft-Anmeldung oder lokaler Ordner) */
export function startReal(next: State) {
  start("real", next);
}

// ---------------------------------------------------------------- Abgleich-Buchhaltung (Desktop)

/** Knoten, die beim letzten Abgleich auf der Platte lagen */
export function getKnown(): Set<string> {
  return new Set(known);
}

export function setKnown(ids: Iterable<string>) {
  known = [...ids];
  save();
}

export { uid } from "../domain/id";

// Andere Tabs desselben Browsers: Zustand übernehmen statt überschreiben.
onExternalState((next) => {
  state = next;
  committed(next);
  emit();
});

if (typeof window !== "undefined") window.addEventListener("beforeunload", () => void flush());
