// Gespeicherter Zustand in Zeilen (docs/PERFORMANCE.md, „Phase D3“): Die erste Zeile ist die Hülle mit dem Kern des
// Zustands, danach folgen große Bereiche (Mails, Zeitsegmente, Termine, Chat, Notizseiten, Kontakte) als eigene Zeilen
// zu je ~1 MB: `{"k":"mails","v":[…]}`. JSON.parse kostet je Objekt, nicht je Byte – der Start parst nur den Kern.
//
// Ein großer Bereich steht im geladenen Zustand als Getter: Der erste Zugriff parst ihn synchron (Verhalten wie vorher,
// nur später bezahlt), im Leerlauf nach der ersten Ansicht werden die Bereiche Block für Block vorab geparst
// (`hydrateStep`). Journaleinträge, die einen Bereich betreffen, werden beim Laden zurückgestellt und beim Parsen des
// Bereichs in der ursprünglichen Reihenfolge angewendet (Patches verschiedener Bereiche berühren sich nie).
// Alte Stände (eine Zeile) laden wie bisher; der nächste Schnappschuss schreibt das neue Format.

import { applyPatches, type Patch } from "../store/patches";
import { logInfo } from "./applog";

/** Bereiche, die getrennt gespeichert und erst bei Bedarf geparst werden (nach Größe im großen Mandanten) */
export const LAZY_SECTIONS = ["mails", "activities", "events", "chat", "pages", "files", "work", "contacts"] as const;
export type LazySection = (typeof LAZY_SECTIONS)[number];

/** Kleinere Listen bleiben im Kern (lohnt nicht, und kleine Stände bleiben einzeilig wie bisher) */
const MIN_ITEMS = 500;
/** Zielgröße einer Bereichszeile (~10–20 ms JSON.parse) */
const CHUNK_CHARS = 1_000_000;

const lazyKeys = new Set<string>(LAZY_SECTIONS);
const isLazyKey = (k: unknown): k is LazySection => typeof k === "string" && lazyKeys.has(k);

/** Wird der Bereich getrennt geschrieben? */
export const splitsSection = (key: string, value: unknown): boolean => isLazyKey(key) && Array.isArray(value) && value.length >= MIN_ITEMS;

/** Zeilenanfang einer Bereichszeile (Rest: JSON der Einträge, durch Kommas getrennt, dann `]}`) */
export const sectionLineStart = (key: string) => `{"k":${JSON.stringify(key)},"v":[`;
export const SECTION_LINE_END = "]}";
export const CHUNK_TARGET = CHUNK_CHARS;

// ---------------------------------------------------------------- Laden

interface Pending {
  /** noch nicht geparste Zeilen */
  lines: Line[];
  /** schon geparste Einträge (Leerlauf, Block für Block) */
  items: unknown[];
  /** zurückgestellte Journal-Patches (Pfad beginnt mit diesem Bereich) */
  patches: Patch[];
}

/** Ausstehende Bereiche des geladenen Zustands (nur der Startzustand hat welche) */
let root: Record<string, unknown> | null = null;
const pending = new Map<LazySection, Pending>();
const listeners = new Set<(key: LazySection, value: unknown[]) => void>();

/**
 * Einmalige Bereinigung je Eintrag, wenn ein Bereich geparst wird (Migrationen gespeicherter Stände). So parst eine
 * Migration den Bereich nicht vorzeitig beim Laden; ist er nicht ausstehend, ruft der Aufrufer sie selbst auf.
 */
const fixes = new Map<LazySection, (item: unknown) => void>();
export function fixOnParse(key: LazySection, fix: (item: unknown) => void): void {
  fixes.set(key, fix);
}

/** Ein Bereich ist geparst (Store: Index freigeben, neu zeichnen) */
export function onSectionReady(listener: (key: LazySection, value: unknown[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Zeile als Text oder UTF-8 (IndexedDB liefert Bytes; dekodiert wird erst beim Parsen) */
export type Line = string | Uint8Array;
// kodierung-ok: gespeicherter Zustand der App (eigenes JSON, UTF-8), keine Nutzerdatei
const utf8 = new TextDecoder();
const text = (line: Line) => (typeof line === "string" ? line : utf8.decode(line));

/** Block in Zeilen teilen (Bytes: Ansichten ohne Kopie) */
export function splitLines(block: Line): Line[] {
  if (typeof block === "string") return block.split("\n");
  const out: Uint8Array[] = [];
  let at = 0;
  for (;;) {
    const end = block.indexOf(10, at);
    if (end < 0) break;
    out.push(block.subarray(at, end));
    at = end + 1;
  }
  out.push(block.subarray(at));
  return out;
}

const keyOfLine = (line: Line): string | null => /^\{"k":"([A-Za-z]+)","v":\[/.exec(text(line.slice(0, 40)))?.[1] ?? null;

/**
 * Zeilen eines Schnappschusses lesen: erste Zeile = Hülle (wird geparst), weitere = Bereiche (bleiben Text, bis sie
 * gebraucht werden). Eine einzige Zeile ist das alte Format (alles in der Hülle).
 */
export function decodeLines<T extends object>(lines: Line[], lazy = true): T {
  const env = JSON.parse(text(lines[0]!)) as T;
  if (lazy) {
    pending.clear();
    root = null;
  }
  if (lines.length === 1) return env;
  const state = (env as { state?: Record<string, unknown> }).state;
  if (!state || typeof state !== "object") throw new Error("state: section lines without envelope");
  const byKey = new Map<LazySection, Line[]>();
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!line.length) continue;
    const key = keyOfLine(line);
    if (!isLazyKey(key) || key in state) throw new Error(`state: unknown line ${text(line.slice(0, 40))}`);
    let list = byKey.get(key);
    if (!list) byKey.set(key, (list = []));
    list.push(line);
  }
  // Sicherungen neben dem offenen Stand lesen, ohne dessen träge Bereiche umzubinden.
  if (!lazy) {
    for (const [key, ls] of byKey) state[key] = ls.flatMap(parseLine);
    return env;
  }
  root = byKey.size ? state : null;
  for (const [key, ls] of byKey) {
    pending.set(key, { lines: ls, items: [], patches: [] });
    Object.defineProperty(state, key, {
      configurable: true,
      enumerable: true,
      get: () => materialize(key, state),
      set: (value: unknown) => {
        pending.delete(key);
        install(state, key, value);
      },
    });
  }
  return env;
}

function install(state: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(state, key, { configurable: true, enumerable: true, writable: true, value });
}

/** Steht der Bereich noch als Text aus? (ohne ihn zu parsen) */
export function isPending(state: object, key: string): boolean {
  return state === root && pending.has(key as LazySection);
}

/** Ausstehende Bereiche des Zustands */
export function pendingSections(state: object): LazySection[] {
  return state === root ? [...pending.keys()] : [];
}

/**
 * Journal-Patches beim Laden: solche in ausstehende Bereiche zurückstellen (in Reihenfolge), Rest zurückgeben.
 */
export function deferPatches(state: object, patches: Patch[]): Patch[] {
  if (state !== root || !pending.size) return patches;
  const now: Patch[] = [];
  for (const p of patches) {
    const head = p.path[0];
    const entry = typeof head === "string" && isLazyKey(head) ? pending.get(head) : undefined;
    if (entry) entry.patches.push(p);
    else now.push(p);
  }
  return now;
}

const parseLine = (line: Line): unknown[] => (JSON.parse(text(line)) as { v: unknown[] }).v;

/** Bereich sofort parsen (erster Zugriff) */
function materialize(key: LazySection, state: Record<string, unknown> = root!): unknown[] {
  const entry = state === root ? pending.get(key) : undefined;
  if (!entry) {
    // verworfen (`dropPending`): der alte Zustand wird nicht mehr gezeigt – leer statt Fehler
    install(state, key, []);
    return state[key] as unknown[];
  }
  pending.delete(key);
  // Messhilfe: welcher Zugriff parst sofort statt im Leerlauf (`globalThis.__bwTraceLazy = true`, docs/PERFORMANCE.md)
  if ((globalThis as { __bwTraceLazy?: boolean }).__bwTraceLazy && !stepping) console.warn(`LAZY ${key}`, new Error().stack);
  const items = entry.items;
  const t0 = performance.now();
  for (const line of entry.lines) for (const x of parseLine(line)) items.push(x);
  // #274: Parsen beim ersten Zugriff steckt sonst unsichtbar in „Erste Ansicht nach N ms“ (nur Name, Zahl, Zeit)
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (!stepping) logInfo("speicher", `Bereich ${key} beim Zugriff geparst: ${items.length} Einträge in ${Math.round(performance.now() - t0)} ms (nach ${Math.round(t0)} ms)`);
  const holder = { [key]: items };
  if (entry.patches.length) applyPatches(holder, entry.patches);
  const value = holder[key] as unknown[];
  const fix = fixes.get(key);
  if (fix) for (const x of value) fix(x);
  install(state, key, value);
  if (!pending.size) root = null;
  for (const l of listeners) l(key, value);
  return value;
}

/**
 * Leerlauf: einen Block des nächsten ausstehenden Bereichs parsen. Liefert den Bereich, falls dieser Block ihn
 * fertig gemacht hat (eingesetzt wie bei einem Zugriff), sonst null. `hydrating()` sagt, ob noch etwas aussteht.
 */
let stepping = false;
export function hydrateStep(order: readonly LazySection[] = LAZY_SECTIONS): LazySection | null {
  const key = order.find((k) => pending.has(k)) ?? pending.keys().next().value;
  if (!key) return null;
  const entry = pending.get(key)!;
  const line = entry.lines.shift();
  if (line !== undefined) for (const x of parseLine(line)) entry.items.push(x);
  if (entry.lines.length) return null;
  stepping = true;
  try {
    materialize(key);
  } finally {
    stepping = false;
  }
  return key;
}

/** Steht noch ein Bereich aus? */
export const hydrating = () => pending.size > 0;

/** Wird gerade im Leerlauf eingesetzt (nicht durch einen Zugriff)? */
export const steppingNow = () => stepping;

/** Ausstehendes verwerfen: der geladene Zustand wird nicht mehr gebraucht (neuer Zustand, z. B. Demo zurückgesetzt) */
export function dropPending(): void {
  pending.clear();
  root = null;
}
