// Änderungen als Patches für Rückgängig/Wiederholen. Statt ganzer Zustände wird je Schritt nur die Gegenänderung
// gespeichert und beim Rückgängigmachen auf den AKTUELLEN Zustand angewendet. So bleiben Änderungen, die zwischendurch
// von außen kamen (Microsoft 365, Platte), erhalten.
//
// Einträge in Listen werden über ihre `id` angesprochen, nicht über die Position: Kommt von außen eine Mail hinzu,
// trifft die Gegenänderung trotzdem den richtigen Eintrag. Listen ohne IDs (Schlagwörter, ID-Listen) gelten als Wert.
// Ausnahme (#418): Personen bzw. Adressen eines Eintrags (Zuständige, Teilnehmer, Kategorien, `MERGE_KEYS`) tragen
// zusätzlich `was`, den Wert, den die Änderung ersetzt. Steht beim Anwenden etwas anderes da (ein Kollege hat inzwischen
// jemanden eingetragen), wird nur der eigene Unterschied angewendet – Hinzugefügte raus bzw. rein, alle anderen bleiben.
// Steht noch genau `was` da, wie bisher. Patches ohne `was` (Journal, Fenster, gespeicherte Läufe älterer Fassungen)
// wirken wie bisher.
// `diff` nutzt geteilte Struktur (unveränderte Teilbäume sind dasselbe Objekt) und ist daher so teuer wie die Änderung.

import { createDraft, current, finishDraft, isDraft, setAutoFreeze } from "immer";
import { rawItems } from "../domain/draft";

// Ältere Adapter/Tests ändern übernommene Objekte teils noch selbst; eingefrorene Zustände würden sie brechen
setAutoFreeze(false);

/**
 * `fn` auf einem Entwurf von `base` ausführen (Immer: nur geänderte Pfade werden kopiert, der Rest geteilt).
 * Domänenfunktionen dürfen darin `structuredClone` auf Teile des Entwurfs anwenden (Immer-Entwürfe sind Proxys, die
 * sich nicht klonen lassen) – dafür wird es kurz umgeleitet.
 */
export function produce<T extends object>(base: T, fn: (draft: T) => unknown): { next: T; result: unknown } {
  const draft = createDraft(base);
  const clone = globalThis.structuredClone;
  globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => {
    try {
      return clone(isDraft(value) ? current(value) : value, options);
    } catch {
      return clone(JSON.parse(JSON.stringify(value)), options);
    }
  }) as typeof structuredClone;
  let result: unknown;
  try {
    result = fn(draft as T);
  } finally {
    globalThis.structuredClone = clone;
  }
  return { next: finishDraft(draft) as T, result };
}

/** Pfadstück: Feldname oder Listeneintrag mit dieser ID */
export type Seg = string | { id: string };

export type Patch =
  /** `was`: nur bei `MERGE_KEYS` – Wert, den die Änderung ersetzt (#418) */
  | { op: "set"; path: Seg[]; value: unknown; was?: unknown[] }
  | { op: "del"; path: Seg[]; was?: unknown[] }
  /** Eintrag einfügen, nach `after` (null = an den Anfang); `index` als Ersatz, falls `after` fehlt */
  | { op: "ins"; path: Seg[]; value: { id: string }; after: string | null; index: number }
  | { op: "rem"; path: Seg[]; id: string }
  /** Reihenfolge dieser Einträge herstellen (andere bleiben, wo sie sind) */
  | { op: "ord"; path: Seg[]; ids: string[] };

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Listen von Personen bzw. Adressen eines Eintrags, bei denen Rückgängig/Wiederholen nur den eigenen Unterschied anwendet
 * (#418): Schlüssel je Element (gleich = dieselbe Person bzw. Kategorie). Nur direkt unter einem Listeneintrag mit ID
 * (Aufgabe, Termin, Mail), nie anderswo.
 */
type MergeKey = ((x: unknown) => string | null) & { only?: string };
const scoped = (only: string, key: (x: unknown) => string | null): MergeKey => Object.assign(key, { only });
const MERGE_KEYS: Record<string, MergeKey> = {
  assigneeIds: (x) => (typeof x === "string" ? x : null),
  attendeeIds: (x) => (typeof x === "string" ? x : null),
  categories: (x) => (typeof x === "string" ? x : null),
  optional: (x) => (typeof x === "string" ? x.toLowerCase() : null),
  external: (x) => (isObj(x) && typeof x.email === "string" ? x.email.toLowerCase() : null),
  // Kontakte (#418 K1): Nummern, Mailadressen, Projektzuordnungen – nur dort (gleichnamige Felder anderswo bleiben Werte)
  phones: scoped("contacts", (x) => (typeof x === "string" ? x.trim() : null)),
  emails: scoped("contacts", (x) => (typeof x === "string" ? x.trim().toLowerCase() : null)),
  projectIds: scoped("contacts", (x) => (typeof x === "string" ? x : null)),
};

/** Schlüssel der Elemente, wenn `path` eine solche Liste ist und alle Elemente einen haben */
function mergeKey(path: Seg[], ...lists: unknown[]): MergeKey | null {
  const last = path[path.length - 1];
  const parent = path[path.length - 2];
  if (typeof last !== "string" || !parent || typeof parent === "string") return null;
  const key = MERGE_KEYS[last];
  if (!key || (key.only && (path.length !== 3 || path[0] !== key.only))) return null;
  for (const l of lists) if (l !== undefined && (!Array.isArray(l) || l.some((x) => key(x) === null))) return null;
  return key;
}

/** Nur den eigenen Unterschied (`was` → `value`) auf `current` anwenden; Reihenfolge von `current` bleibt */
function ownDifference(current: unknown[], value: unknown[], was: unknown[], key: (x: unknown) => string | null): unknown[] {
  const before = new Set(was.map(key));
  const after = new Set(value.map(key));
  const out = current.filter((x) => !(before.has(key(x)) && !after.has(key(x))));
  for (const x of value) if (!before.has(key(x)) && !out.some((y) => key(y) === key(x))) out.push(x);
  return out;
}

function idList(...arrays: unknown[][]): boolean {
  let any = false;
  for (const arr of arrays) {
    const seen = new Set<string>();
    for (const el of arr) {
      if (!isObj(el) || typeof el.id !== "string" || seen.has(el.id)) return false;
      seen.add(el.id);
      any = true;
    }
  }
  return any;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ka = Object.keys(a as Obj).filter((k) => (a as Obj)[k] !== undefined);
  const kb = Object.keys(b as Obj).filter((k) => (b as Obj)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Obj)[k], (b as Obj)[k]));
}

/** Menge der IDs einer Liste; abgeleitete Mengen teilen die Grundmenge und merken nur die Abweichungen */
interface IdSet {
  has(id: string): boolean;
}
class DerivedIds implements IdSet {
  constructor(
    readonly base: Set<string>,
    readonly add: Set<string>,
    readonly del: Set<string>,
  ) {}
  has(id: string) {
    return this.add.has(id) || (this.base.has(id) && !this.del.has(id));
  }
}

/** IDs einer Liste, falls sie eine ID-Liste ist (je Liste gemerkt – übernommene Listen ändern sich nicht mehr) */
const idSets = new WeakMap<unknown[], { n: number; ids: IdSet | null }>();
function idsOf(list: unknown[]): IdSet | null {
  const hit = idSets.get(list);
  if (hit && hit.n === list.length) return hit.ids;
  let ids: Set<string> | null = new Set<string>();
  for (const x of list) {
    if (!isObj(x) || typeof x.id !== "string" || ids.has(x.id)) {
      ids = null;
      break;
    }
    ids.add(x.id);
  }
  idSets.set(list, { n: list.length, ids });
  return ids;
}

/**
 * IDs von `a`, wenn `a` und `b` bis `n` dieselben IDs tragen. Ist nur die Menge von `b` bekannt (der übernommene
 * Zustand, `a` frisch erzeugt), wird sie abgeleitet (Grundmenge geteilt, nur das Ende als Abweichung) statt über alle
 * Einträge neu aufgebaut – Änderung für Änderung, bis die Abweichungen groß werden.
 */
function alignedIds(a: unknown[], b: unknown[], n: number): IdSet | null {
  const hit = idSets.get(a);
  if (hit && hit.n === a.length) return hit.ids;
  const other = idSets.get(b);
  if (!other || other.n !== b.length || !other.ids) return idsOf(a);
  const o = other.ids;
  const base = o instanceof DerivedIds ? o.base : (o as Set<string>);
  const add = new Set(o instanceof DerivedIds ? o.add : []);
  const del = new Set(o instanceof DerivedIds ? o.del : []);
  // b länger: dessen Ende gehört nicht zu a; a länger: dessen Ende muss neu und eindeutig sein
  for (let i = n; i < b.length; i += 1) {
    const id = (b[i] as Obj).id as string;
    if (!add.delete(id)) del.add(id);
  }
  const ids = new DerivedIds(base, add, del);
  for (let i = n; i < a.length; i += 1) {
    const x = a[i];
    if (!isObj(x) || typeof x.id !== "string" || ids.has(x.id)) {
      idSets.set(a, { n: a.length, ids: null });
      return null;
    }
    if (!del.delete(x.id)) add.add(x.id);
  }
  // zu viele Abweichungen: wieder eine eigene Menge
  if (add.size + del.size > 2000) {
    idSets.delete(a);
    return idsOf(a);
  }
  idSets.set(a, { n: a.length, ids });
  return ids;
}

/**
 * Schnellweg für große ID-Listen (Mails, Termine, Zeitsegmente): gleiche Einträge an gleicher Stelle, höchstens am
 * Ende angehängt oder entfernt – dann ohne Mengen und Karten über alle Einträge. Ergebnis wie der allgemeine Weg;
 * `false`, wenn der Fall nicht vorliegt.
 */
function diffAligned(a: unknown[], b: unknown[], path: Seg[], out: Patch[]): boolean {
  const n = Math.min(a.length, b.length);
  if (n < 32) return false;
  for (let i = 0; i < n; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x !== y && (!isObj(x) || !isObj(y) || x.id !== y.id)) return false;
  }
  const ids = alignedIds(a, b, n);
  if (!ids) return false;
  const tail = b.slice(n);
  const seen = new Set<string>();
  for (const y of tail) {
    if (!isObj(y) || typeof y.id !== "string" || ids.has(y.id) || seen.has(y.id)) return false;
    seen.add(y.id);
  }
  for (const x of a.slice(n)) out.push({ op: "rem", path, id: (x as Obj).id as string });
  tail.forEach((y, k) => out.push({ op: "ins", path, value: y as { id: string }, after: ((b[n + k - 1] as Obj | undefined)?.id as string | undefined) ?? null, index: n + k }));
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) diff(a[i], b[i], [...path, { id: (b[i] as Obj).id as string }], out);
  return true;
}

/** Patches, die `a` in `b` überführen */
export function diff(a: unknown, b: unknown, path: Seg[] = [], out: Patch[] = []): Patch[] {
  if (a === b) return out;
  if (Array.isArray(a) && Array.isArray(b) && diffAligned(a, b, path, out)) return out;
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(a)) {
      if (a[k] !== undefined && b[k] === undefined) {
        const at = [...path, k];
        out.push(mergeKey(at, a[k]) ? { op: "del", path: at, was: a[k] as unknown[] } : { op: "del", path: at });
      }
    }
    for (const k of Object.keys(b)) {
      if (b[k] === undefined) continue;
      if (a[k] === undefined) {
        const at = [...path, k];
        out.push(mergeKey(at, b[k]) ? { op: "set", path: at, value: b[k], was: [] } : { op: "set", path: at, value: b[k] });
      }
      // gleich: kein Pfad anlegen (große Zuordnungen wie `conversations` haben Zehntausende Schlüssel)
      else if (a[k] !== b[k]) diff(a[k], b[k], [...path, k], out);
    }
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b) && idList(a, b)) {
    const before = new Map((a as Obj[]).map((x) => [x.id as string, x] as const));
    const after = new Set((b as Obj[]).map((x) => x.id as string));
    for (const id of before.keys()) if (!after.has(id)) out.push({ op: "rem", path, id });
    let prev: string | null = null;
    (b as Obj[]).forEach((x, index) => {
      const id = x.id as string;
      const old = before.get(id);
      if (!old) out.push({ op: "ins", path, value: x as { id: string }, after: prev, index });
      prev = id;
    });
    const common = (b as Obj[]).map((x) => x.id as string).filter((id) => before.has(id));
    const oldOrder = (a as Obj[]).map((x) => x.id as string).filter((id) => after.has(id));
    if (common.some((id, i) => id !== oldOrder[i])) out.push({ op: "ord", path, ids: common });
    for (const x of b as Obj[]) {
      const old = before.get(x.id as string);
      if (old && old !== x) diff(old, x, [...path, { id: x.id as string }], out);
    }
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b) && deepEqual(a, b)) return out;
  if (!Array.isArray(a) && !Array.isArray(b) && deepEqual(a, b)) return out;
  out.push(Array.isArray(a) && Array.isArray(b) && mergeKey(path, a, b) ? { op: "set", path, value: b, was: a } : { op: "set", path, value: b });
  return out;
}

/**
 * Positionen der Einträge einer Liste (per ID), einmal je Liste und Aufruf von `applyPatches`. Bei Immer-Entwürfen
 * aus dem unveränderten Stand gelesen – über den Entwurf zu laufen legte für jeden Eintrag einen Proxy an (große
 * Listen: Mails, Termine, Zeitsegmente). Nach Einfügen/Entfernen nur noch Schätzung, `locate` prüft die Fundstelle.
 */
interface Pos {
  map: Map<string, number>;
  /** seit dem Aufbau eingefügt/entfernt: Positionen können verschoben sein */
  dirty: boolean;
}
type Positions = Map<unknown[], Pos>;

/**
 * Zustand eines `applyPatches`-Aufrufs: Positionskarten und die in diesem Aufruf angelegten Kopien (dürfen verändert
 * werden). Listen eines Immer-Entwurfs, in die eingefügt/aus denen entfernt wird, werden einmal durch eine flache
 * Kopie ersetzt – `splice` über den Entwurf verschöbe jeden Eintrag einzeln durch den Proxy. Darunter wird beim
 * Schreiben flach kopiert, damit der übernommene (geteilte) Zustand nie verändert wird.
 */
interface Run {
  cache: Positions;
  owned: WeakSet<object>;
  /** durch eigene Kopien ersetzte Listen eines Entwurfs (am Ende flach eingefroren, siehe `applyPatches`) */
  lists?: unknown[][];
}

function build(src: readonly unknown[]): Map<string, number> {
  const map = new Map<string, number>();
  src.forEach((x, i) => {
    if (isObj(x) && typeof x.id === "string" && !map.has(x.id)) map.set(x.id, i);
  });
  return map;
}

function positionsOf(cache: Positions, list: unknown[]): Pos {
  let pos = cache.get(list);
  if (!pos) {
    pos = { map: build(rawItems(list)), dirty: false };
    cache.set(list, pos);
  }
  return pos;
}

/** Position eines Listeneintrags per ID (geschätzte Stelle und Nachbarn prüfen, sonst neu aufbauen bzw. suchen) */
function locate(list: unknown[], id: string, cache: Positions): number {
  const at = (i: number) => i >= 0 && i < list.length && isObj(list[i]) && (list[i] as Obj).id === id;
  const pos = positionsOf(cache, list);
  const near = () => {
    const guess = pos.map.get(id);
    if (guess !== undefined)
      for (let d = 0; d <= 8; d += 1) {
        if (at(guess + d)) return guess + d;
        if (d && at(guess - d)) return guess - d;
      }
    return -1;
  };
  const hit = near();
  if (hit >= 0) return hit;
  // Jede Einfügung steht in der Karte: fehlt die ID dort, fehlt der Eintrag. Sonst hat sich die Stelle verschoben –
  // Karte einmal neu aufbauen (Entwurf: über die Rohwerte, ohne Proxys).
  if (!pos.map.has(id)) return -1;
  if (pos.dirty) {
    pos.map = build(rawItems(list));
    pos.dirty = false;
    const again = near();
    if (again >= 0) return again;
  }
  return list.findIndex((x) => isObj(x) && x.id === id);
}

/** Einfügen/Entfernen merken (eingefügter Eintrag: genaue Stelle) */
function spliced(cache: Positions, list: unknown[], inserted?: { id: string; at: number }) {
  const pos = positionsOf(cache, list);
  pos.dirty = true;
  if (inserted) pos.map.set(inserted.id, inserted.at);
}

/** Element unter `seg` in `parent` (Feld oder Listeneintrag per ID); unter eigenen Kopien zum Schreiben kopiert */
function step(parent: unknown, seg: Seg, run: Run): unknown {
  let key: string | number;
  if (typeof seg === "string") {
    if (!isObj(parent)) return undefined;
    key = seg;
  } else {
    if (!Array.isArray(parent)) return undefined;
    key = locate(parent, seg.id, run.cache);
    if (key < 0) return undefined;
  }
  const value = (parent as Record<string | number, unknown>)[key];
  if (!run.owned.has(parent as object) || typeof value !== "object" || value === null || run.owned.has(value) || isDraft(value)) return value;
  const copy = Array.isArray(value) ? value.slice() : { ...(value as Obj) };
  (parent as Record<string | number, unknown>)[key] = copy;
  run.owned.add(copy);
  if (Array.isArray(value) && run.cache.has(value)) run.cache.set(copy as unknown[], run.cache.get(value)!);
  return copy;
}

function resolve(root: unknown, path: Seg[], run: Run): unknown {
  let cur = root;
  for (const seg of path) {
    cur = step(cur, seg, run);
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** Liste unter `path` zum Einfügen/Entfernen: Entwurf einmal durch eine eigene flache Kopie ersetzen */
function ownList(draft: unknown, path: Seg[], run: Run): unknown {
  const list = resolve(draft, path, run);
  const last = path[path.length - 1];
  if (!Array.isArray(list) || !isDraft(list) || typeof last !== "string") return list;
  const container = resolve(draft, path.slice(0, -1), run);
  if (!isObj(container)) return list;
  const copy = rawItems(list).slice();
  container[last] = copy;
  run.owned.add(copy);
  (run.lists ??= []).push(copy);
  if (run.cache.has(list)) run.cache.set(copy, run.cache.get(list)!);
  return copy;
}

/**
 * Wendet Patches auf `draft` an (verändert ihn; mit Immer-Entwurf oder Kopie). Pfade, die es nicht mehr gibt
 * (Eintrag inzwischen von außen gelöscht), werden übersprungen.
 */
export function applyPatches(draft: unknown, patches: Patch[]): void {
  const cache: Positions = new Map();
  const run: Run = { cache, owned: new WeakSet() };
  for (const p of patches) {
    if (p.op === "set" || p.op === "del") {
      if (!p.path.length) continue;
      const last = p.path[p.path.length - 1]!;
      // Listeneintrag löschen: Liste wie beim Entfernen behandeln
      const parent = p.op === "del" && typeof last !== "string" ? ownList(draft, p.path.slice(0, -1), run) : resolve(draft, p.path.slice(0, -1), run);
      if (typeof last === "string") {
        if (!isObj(parent)) continue;
        // Personen bzw. Adressen (#418): steht nicht mehr der ersetzte Wert da, nur den eigenen Unterschied
        const key = p.was ? mergeKey(p.path, p.was, p.op === "set" ? p.value : undefined) : null;
        const cur = key ? (isDraft(parent[last]) ? current(parent[last] as object) : parent[last]) : undefined;
        if (key && (cur === undefined || Array.isArray(cur)) && !deepEqual(cur ?? [], p.was) && (cur === undefined || cur.every((x) => key(x) !== null))) {
          const merged = ownDifference((cur as unknown[] | undefined) ?? [], p.op === "set" ? (p.value as unknown[]) : [], p.was!, key);
          if (merged.length || p.op === "set") parent[last] = merged;
          else delete parent[last];
          continue;
        }
        if (p.op === "set") parent[last] = p.value;
        else delete parent[last];
      } else if (Array.isArray(parent)) {
        const i = locate(parent, last.id, cache);
        if (i < 0) continue;
        if (p.op === "set") parent[i] = p.value;
        else {
          parent.splice(i, 1);
          spliced(cache, parent);
        }
      }
      continue;
    }
    const list = ownList(draft, p.path, run);
    if (!Array.isArray(list)) {
      // Liste fehlt ganz (z. B. optionales Feld): beim Einfügen anlegen
      if (p.op === "ins" && p.path.length) {
        const parent = resolve(draft, p.path.slice(0, -1), run);
        const last = p.path[p.path.length - 1]!;
        if (isObj(parent) && typeof last === "string" && parent[last] === undefined) parent[last] = [p.value];
      }
      continue;
    }
    const indexOf = (id: string) => locate(list, id, cache);
    if (p.op === "rem") {
      const i = indexOf(p.id);
      if (i >= 0) {
        list.splice(i, 1);
        spliced(cache, list);
      }
    } else if (p.op === "ins") {
      if (indexOf(p.value.id) >= 0) continue;
      const at = p.after === null ? 0 : indexOf(p.after);
      const where = at < 0 ? Math.min(p.index, list.length) : p.after === null ? 0 : at + 1;
      list.splice(where, 0, p.value);
      spliced(cache, list, { id: p.value.id, at: where });
    } else {
      const wanted = new Set(p.ids);
      const slots: number[] = [];
      const items = new Map<string, unknown>();
      list.forEach((x, i) => {
        if (isObj(x) && typeof x.id === "string" && wanted.has(x.id)) {
          slots.push(i);
          items.set(x.id, x);
        }
      });
      const ordered = p.ids.filter((id) => items.has(id)).map((id) => items.get(id));
      slots.forEach((slot, i) => {
        list[slot] = ordered[i];
      });
      spliced(cache, list);
    }
  }
  // Eigene Listenkopien ohne Entwürfe flach einfrieren: Immer durchläuft beim Abschluss neue (nicht eingefrorene)
  // Werte sonst rekursiv – bei 30 000 Mails ~200 ms je Rückgängig, sobald irgendwo noch ein Entwurf offen ist.
  // Spätere Änderungen laufen über Immer (kopiert beim Schreiben), eingefrorene Listen sind dort erlaubt.
  for (const list of run.lists ?? []) if (!list.some((x) => isDraft(x))) Object.freeze(list);
}
