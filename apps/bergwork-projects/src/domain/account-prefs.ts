// Einstellungen, die dem Microsoft-Konto folgen (Rückmeldung 21.11.2026: alles über das Microsoft-Konto, auch Sprache,
// Design und Ansichten; Ansichten getrennt nach PC und Handy; je Einstellung „Nur auf diesem Gerät“).
// Ein Speicher für alle statt kopierter localStorage-Helfer: sofort lokal (gilt auch ohne Anmeldung und in der Demo),
// der Abgleich (graph/prefs-sync.ts, nachgeladen) schreibt ihn in den OneDrive-App-Ordner:
//   ansichten.json  { format, all: {…}, desktop: {…}, phone: {…} }   Sprache, Design, Bild-Freigaben (all), Ansichten
//   chat.json       { format, all: {…} }                               Gelesen-Stand, stumm, zugeklappt, Entwürfe,
//                                                                      „zur Kenntnis genommen“ (seen.*)
// Jedes Feld trägt seinen Änderungszeitpunkt ({ v, at }, gelöscht = { at, del }): zusammengeführt wird je Feld, die
// neueste Änderung gewinnt – Handy und PC überschreiben sich nicht gegenseitig.
// Am Gerät bleiben nur Maße, Scrollstand, aufgeklappte Bäume und der zuletzt offene Ort (ui/remember.ts, nav.ts).

import type { Attachment } from "./types";
import { PHONE_MAX_TOUCH } from "@bergwork/schliff/breakpoints";
export type DeviceClass = "desktop" | "phone";
export type PrefFile = "ansichten" | "chat";
export type PrefSection = "all" | DeviceClass;
/** Einheit für „Nur auf diesem Gerät“ */
// i18n-ignore (Schlüssel, kein Text)
export type PrefGroup = "lang" | "theme" | "mailImages" | "views" | "tabs" | "chat" | "seen";
// i18n-ignore (Schlüssel, kein Text)
export const PREF_GROUPS: PrefGroup[] = ["lang", "theme", "views", "tabs", "chat", "mailImages"];

export interface PrefEntry {
  v?: unknown;
  at: string;
  del?: 1;
}
export type PrefFields = Record<string, PrefEntry>;
export type PrefDoc = { format: 1 } & Partial<Record<PrefSection, PrefFields>>;

export function groupOf(key: string): PrefGroup {
  if (key === "lang" || key === "theme") return key;
  if (key.startsWith("mail.images.")) return "mailImages";
  if (key.startsWith("tabs.")) return "tabs";
  if (key.startsWith("chat.")) return "chat";
  // „zur Kenntnis genommen“ der Benachrichtigungen (domain/notices.ts): auf allen Geräten gleich, nie nur hier
  if (key.startsWith("seen.")) return "seen";
  return "views";
}

export const fileOf = (g: PrefGroup): PrefFile => (g === "chat" || g === "seen" ? "chat" : "ansichten");
/** Ansichten und Mobil-Reiter je Geräteklasse, alles andere für alle Geräte */
export const sectionOf = (key: string, cls: DeviceClass): PrefSection => (groupOf(key) === "views" || groupOf(key) === "tabs" ? cls : "all");

const STORE_KEY = "bergwork-projects:prefs";
const OLD_FILES = "bergwork-projects:chat-draft-files";
const keyOf = (owner?: string | null) => owner ? `${STORE_KEY}:${owner}` : STORE_KEY;
/** Übernommene Altwerte (vor dem Konto-Abgleich): älter als jede echte Änderung, gewinnen nur, wo das Konto nichts hat */
export const MIGRATED_AT = "2000-01-01T00:00:00.000Z";

interface Persisted {
  owner?: string | null;
  /** Nur lokal, nie Teil von fields() und chat.json */
  files?: Record<string, Attachment[]>;
  e: Partial<Record<PrefSection, PrefFields>>;
  lo?: PrefGroup[];
  dirty?: PrefFile[];
  /** ETag der zuletzt übernommenen Fassung je Datei (unverändert → Inhalt nicht neu lesen) */
  tags?: Partial<Record<PrefFile, string>>;
}

export type StorageLike = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "key" | "length" | "removeItem">>;

export interface PrefStore {
  readonly deviceClass: DeviceClass;
  readonly owner: string | null | undefined;
  switchAccount(owner: string | null, previous?: string, wipe?: boolean): void;
  beforeSwitch(listener: () => void): () => void;
  draftFiles(): Record<string, Attachment[]>;
  setDraftFiles(files: Record<string, Attachment[]>): void;
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  remove(key: string): void;
  /** Alle Felder mit diesem Anfang (ohne den Anfang), stabil bis zur nächsten Änderung */
  group(prefix: string): Record<string, unknown>;
  subscribe(listener: () => void): () => void;
  localOnly(group: PrefGroup): boolean;
  setLocalOnly(group: PrefGroup, on: boolean): void;
  // ---- Abgleich (Zusammenführen selbst: graph/prefs-sync.ts, nachgeladen)
  /** Vor dem Abgleich auch Änderungen aus noch nicht zugestellten Speicherereignissen berücksichtigen. */
  refresh(): void;
  /** Alle Felder je Abschnitt (nur lesen) */
  fields(): Partial<Record<PrefSection, PrefFields>>;
  /** Felder übernehmen, ohne Änderungszeit neu zu setzen; `mark` = Dateien zum Schreiben vormerken */
  adopt(entries: [PrefSection, string, PrefEntry][], mark?: boolean): void;
  /** Übernahme der alten lokalen Werte abgeschlossen (beim ersten Start nachgeladen) */
  readonly ready: Promise<void>;
  dirty(): PrefFile[];
  /** Zähler je Datei: `clean(file, stamp)` nimmt die Markierung nur, wenn seither nichts mehr geändert wurde */
  stamp(file: PrefFile): number;
  clean(file: PrefFile, stamp: number): void;
  onDirty(listener: (file: PrefFile) => void): () => void;
  etag(file: PrefFile): string | undefined;
  setEtag(file: PrefFile, etag: string | undefined): void;
  /** Stand, den ein anderes Fenster derselben App gespeichert hat (`storage`-Ereignis), übernehmen statt überschreiben */
  external(raw: string | null, key?: string): void;
}

export function createPrefStore(storage: StorageLike | null, deviceClass: DeviceClass, clock: () => number = Date.now): PrefStore {
  let data: Persisted = { e: {} };
  let stored: string | null = null;
  // Auch ohne verfügbaren Webspeicher beim Zurückwechseln nichts verlieren.
  const memory = new Map<string, Persisted>();
  const load = (owner: string): Persisted => {
    stored = null;
    const cached = memory.get(owner);
    if (cached) return cached;
    try {
      stored = storage?.getItem(keyOf(owner)) ?? null;
      const saved = stored && (JSON.parse(stored) as Persisted);
      if (saved && saved.owner === owner && saved.e) return saved;
    } catch { /* privat oder beschädigt */ }
    return { e: {}, owner };
  };
  let fresh = true;
  try {
    stored = storage?.getItem(STORE_KEY) ?? null;
    if (stored) {
      data = JSON.parse(stored) as Persisted;
      fresh = false;
      if (data.owner) data = load(data.owner);
    }
    if (data.owner === undefined) data.files ??= JSON.parse(storage?.getItem(OLD_FILES) ?? "{}");
  } catch {
    /* privat oder beschädigt */
  }
  const lo = new Set(data.lo ?? []);
  const dirty = new Set(data.dirty ?? []);
  const stamps: Record<string, number> = {};
  const listeners = new Set<() => void>();
  const leaving = new Set<() => void>();
  const dirtyListeners = new Set<(f: PrefFile) => void>();
  const groups = new Map<string, Record<string, unknown>>();
  let last = "";
  let pending = false;

  const sec = (key: string) => sectionOf(key, deviceClass);
  const entry = (key: string) => data.e[sec(key)]?.[key];
  const replace = (next: Persisted) => {
    pending = false;
    data = next;
    lo.clear();
    for (const g of data.lo ?? []) lo.add(g);
    dirty.clear();
    for (const f of data.dirty ?? []) dirty.add(f);
    groups.clear();
    for (const l of listeners) l();
  };

  // #455: Im anderen Fenster kann schon eine Änderung stehen, bevor sein storage-Ereignis ankommt.
  const reconcile = (next: Persisted, writing: boolean) => {
    const before = new Set(dirty);
    const base: Persisted = writing && stored ? JSON.parse(stored) : { e: {} };
    const incomingChanges = new Set<PrefFile>();
    const keep = new Set<PrefFile>();
    for (const section of ["all", "desktop", "phone"] as const) {
      const mine = data.e[section] ?? {};
      const theirs = next.e[section] ?? {};
      for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
        const a = mine[k], b = theirs[k];
        if (a && b && a.at === b.at && JSON.stringify(a) === JSON.stringify(b)) continue;
        // Bei gleichem Zeitpunkt zählt der letzte Schreibvorgang, aber nur für wirklich geänderte Felder.
        if (a && (!b || a.at > b.at || (a.at === b.at && writing && a.at !== base.e[section]?.[k]?.at))) {
          (next.e[section] ??= {})[k] = a;
          keep.add(fileOf(groupOf(k)));
        } else incomingChanges.add(fileOf(groupOf(k)));
      }
    }
    if (writing) {
      // Lokale Metadaten ohne Zeitstempel nur dort ersetzen, wo dieses Fenster sie geändert hat.
      const local = new Set(next.lo);
      for (const g of PREF_GROUPS) {
        if (lo.has(g) === !!base.lo?.includes(g)) continue;
        if (lo.has(g)) local.add(g);
        else local.delete(g);
      }
      next.lo = [...local];
      for (const k of new Set([...Object.keys(base.files ?? {}), ...Object.keys(data.files ?? {})])) {
        const files = data.files?.[k];
        if (JSON.stringify(files) === JSON.stringify(base.files?.[k])) continue;
        if (files) (next.files ??= {})[k] = files;
        else delete next.files?.[k];
      }
      for (const file of ["ansichten", "chat"] as const) {
        if (data.tags?.[file] !== base.tags?.[file]) (next.tags ??= {})[file] = data.tags?.[file];
      }
    }
    for (const g of lo) if (!next.lo?.includes(g)) incomingChanges.add(fileOf(g));
    const incoming = new Set(next.dirty);
    for (const f of before) if (writing || keep.has(f)) incoming.add(f);
    next.dirty = [...incoming];
    replace(next);
    // Ein laufender Upload kennt die fremde Änderung noch nicht, auch bei bereits vorgemerkter Datei.
    for (const f of incoming) if (!before.has(f) || incomingChanges.has(f)) touch(f);
    // Zwei Fenster haben gleichzeitig geschrieben und das andere kannte unsere Felder noch nicht.
    if (!writing && keep.size) save();
  };

  const persist = () => {
    pending = false;
    try {
      if (storage) {
        const key = keyOf(data.owner);
        const raw = storage.getItem(key);
        if (raw !== stored) {
          if (raw) {
            const next = JSON.parse(raw) as Persisted;
            if (next.owner !== data.owner) return;
            reconcile(next, true);
          } else if (stored && data.owner) return; // inzwischen abgemeldet und gelöscht
        }
        const value = JSON.stringify({ ...data, lo: [...lo], dirty: [...dirty] });
        storage.setItem(key, value);
        stored = value;
        if (data.owner) memory.delete(data.owner);
        return;
      }
    } catch { /* privat oder voll */ }
    if (data.owner) memory.set(data.owner, { ...data, lo: [...lo], dirty: [...dirty] });
  };
  // Änderungen eines Bedienvorgangs bündeln, aber noch vor Navigation oder Schließen schreiben.
  const save = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(() => { if (pending) persist(); });
  };
  // Vor dem Abgleich und bei Speicherereignissen immer den aktuellen Stand desselben Kontos lesen.
  const refresh = () => {
    try {
      const raw = storage?.getItem(keyOf(data.owner));
      if (!raw || raw === stored) return;
      const next = JSON.parse(raw) as Persisted;
      if (next.owner !== data.owner) return;
      if (pending) return persist();
      stored = raw;
      reconcile(next, false);
    } catch { /* privat oder beschädigt */ }
  };
  const forget = (key: string) => {
    if (storage?.removeItem) storage.removeItem(key);
    else storage?.setItem(key, "");
  };
  /**
   * `key`: nur dieses Feld hat sich geändert – Gruppen mit anderem Anfang bleiben dasselbe Objekt, ihre Leser (Chat:
   * Gelesen-Stand, Stummschalten, Entwürfe) rechnen und zeichnen dann nicht neu. Sonst (Übernahme, Abgleich) alle neu.
   * Seit 0.1.18 schreibt jeder Projektwechsel „Zuletzt“ (store/recent.ts); vorher rechnete das jedes Mal die
   * Ungelesenen aller Chats nach (features/chat/badge.ts, interne Notiz reiterwechsel-0119)
   */
  const changed = (key?: string) => {
    if (key === undefined) groups.clear();
    else for (const prefix of [...groups.keys()]) if (key.startsWith(prefix) || prefix.startsWith(key)) groups.delete(prefix);
    save();
    for (const l of listeners) l();
  };
  const touch = (file: PrefFile) => {
    stamps[file] = (stamps[file] ?? 0) + 1;
    dirty.add(file);
    for (const l of dirtyListeners) l(file);
  };
  /** Zeitpunkt der Änderung, je Gerät streng steigend */
  const now = (previous?: string) => {
    let at = new Date(clock()).toISOString();
    if (previous && previous > last && Number.isFinite(Date.parse(previous))) last = previous;
    if (at <= last) at = new Date(new Date(last).getTime() + 1).toISOString();
    return (last = at);
  };
  const put = (key: string, e: PrefEntry) => {
    const s = sec(key);
    data.e = { ...data.e, [s]: { ...data.e[s], [key]: e } };
    const g = groupOf(key);
    // erst den neuen Stand sichtbar machen, dann den Abgleich anstoßen (der liest ihn)
    changed(key);
    if (!lo.has(g)) touch(fileOf(g));
  };

  const adopt = (entries: [PrefSection, string, PrefEntry][], mark = false) => {
    if (!entries.length) return;
    const files = new Set<PrefFile>();
    for (const [s, k, e] of entries) {
      data.e = { ...data.e, [s]: { ...data.e[s], [k]: e } };
      if (mark) files.add(fileOf(groupOf(k)));
    }
    changed();
    for (const f of files) touch(f);
  };

  // Einmal: Werte der bisherigen Helfer übernehmen (Florian und Martin haben schon lokale Einstellungen). Sprache und
  // Design sofort (vor dem ersten Bild), der Rest nachgeladen; nur, wo seither nichts gesetzt wurde
  let ready = Promise.resolve();
  if (fresh && storage) {
    // i18n-ignore (Schlüssel, kein Text)
    const lang = storage.getItem("bergwork-projects:lang");
    const first: [PrefSection, string, PrefEntry][] = [];
    // i18n-ignore (Schlüssel, kein Text)
    if (lang === "de" || lang === "en") first.push(["all", "lang", { v: lang, at: MIGRATED_AT }]);
    if (storage.getItem("bergwork-projects:theme") === "light") first.push(["all", "theme", { v: "light", at: MIGRATED_AT }]);
    adopt(first, true);
    save();
    ready = import("./account-prefs-legacy")
      .then((m) => {
        if (data.owner !== undefined) return;
        adopt(m.legacyPrefs(storage).filter(([k]) => !entry(k)).map(([k, v]) => [sec(k), k, { v, at: MIGRATED_AT }]), true);
        data.files = { ...JSON.parse(storage.getItem(OLD_FILES) ?? "{}"), ...data.files };
      })
      // still: Übernahme alter Einstellungen: der nächste Start versucht es erneut
      .catch(() => undefined);
  }

  return {
    deviceClass,
    get owner() { return data.owner; },
    beforeSwitch(fn) {
      leaving.add(fn);
      return () => void leaving.delete(fn);
    },
    draftFiles: () => data.files ?? {},
    setDraftFiles(files) {
      data.files = files;
      save();
    },
    switchAccount(owner, previous, wipe = false) {
      if (data.owner === owner && !wipe) return;
      for (const fn of leaving) fn();
      // Vor #431 gab es nur einen Stand. Er gehört zum bisher gebundenen Konto.
      const legacy = data.owner === undefined;
      if (legacy) {
        data.owner = previous ?? owner;
        stored = null;
      }
      if (wipe && previous) {
        memory.delete(previous);
        forget(keyOf(previous));
      } else if (data.owner) persist();
      // Der bisherige Schlüssel nennt nur noch das aktive Konto. Abgemeldet ist ein eigener, leerer Stand.
      try {
        const marker = JSON.stringify({ e: {}, owner });
        storage?.setItem(STORE_KEY, marker);
        if (!owner) stored = marker;
        if (legacy) forget(OLD_FILES);
        // Bei fast vollem Speicher passt der alte Stand erst nach dem Umzug der Schlüssel.
        if (legacy && data.owner && memory.has(data.owner)) persist();
      } catch { /* privat oder voll: der Wechsel gilt in diesem Fenster trotzdem */ }
      replace(owner ? load(owner) : { e: {}, owner });
    },
    get: (key) => {
      const e = entry(key);
      return e && !e.del ? e.v : undefined;
    },
    set(key, value) {
      const e = entry(key);
      if (e && !e.del && JSON.stringify(e.v) === JSON.stringify(value)) return;
      put(key, { v: value, at: now(e?.at) });
    },
    remove(key) {
      const e = entry(key);
      if (!e || e.del) return;
      put(key, { at: now(e.at), del: 1 });
    },
    group(prefix) {
      let g = groups.get(prefix);
      if (!g) {
        g = {};
        const fields = data.e[sec(prefix)] ?? {};
        for (const [k, e] of Object.entries(fields)) if (k.startsWith(prefix) && !e.del) g[k.slice(prefix.length)] = e.v;
        groups.set(prefix, g);
      }
      return g;
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    localOnly: (g) => lo.has(g),
    setLocalOnly(g, on) {
      if (on === lo.has(g)) return;
      if (on) lo.add(g);
      else lo.delete(g);
      changed();
      // wieder im Konto: beim nächsten Abgleich zusammenführen (neuere Änderung gewinnt)
      if (!on) touch(fileOf(g));
    },
    refresh,
    fields: () => data.e,
    adopt,
    ready,
    dirty: () => [...dirty],
    stamp: (file) => stamps[file] ?? 0,
    clean(file, stamp) {
      if ((stamps[file] ?? 0) !== stamp || !dirty.delete(file)) return;
      save();
    },
    onDirty(l) {
      dirtyListeners.add(l);
      return () => void dirtyListeners.delete(l);
    },
    external(raw, key) {
      if (key && key !== STORE_KEY) {
        if (key === keyOf(data.owner) && raw) refresh();
        return;
      }
      if (pending) persist();
      try {
        // Das Ereignis kann älter als unsere eigene Speicherung oder ein Kontowechsel sein.
        if (key && storage) raw = storage.getItem(key);
        if (key === keyOf(data.owner) && raw === stored) return;
        let next: Persisted = raw ? JSON.parse(raw) : { e: {} };
        if (key === STORE_KEY && next.owner) next = load(next.owner);
        else stored = raw;
        if (data.owner !== next.owner || !raw) replace(next);
        else reconcile(next, false);
      } catch { /* privat oder beschädigt */ }
    },
    etag: (file) => data.tags?.[file],
    setEtag(file, etag) {
      if (data.tags?.[file] === etag) return;
      data.tags = { ...data.tags, [file]: etag };
      save();
    },
  };
}

/**
 * Handy-Ansichten nur auf einem Handy bzw. Touch-Gerät: schmal **und** Finger als Hauptzeiger. Ein schmal geöffnetes
 * Desktop- oder Browserfenster bleibt „desktop“ und liest/schreibt die PC-Ansichten.
 */
export const deviceClassOf = (narrow: boolean, coarsePointer: boolean): DeviceClass => (narrow && coarsePointer ? "phone" : "desktop");

let shared: PrefStore | null = null;

/** Der Speicher dieser App (Tests legen eigene mit `createPrefStore` an) */
export function accountPrefs(): PrefStore {
  if (!shared) {
    let storage: StorageLike | null = null;
    try {
      storage = globalThis.localStorage ?? null;
    } catch {
      /* privat */
    }
    const media = (q: string) => typeof matchMedia !== "undefined" && matchMedia(q).matches;
    shared = createPrefStore(storage, deviceClassOf(media(`(max-width: ${PHONE_MAX_TOUCH}px)`), media("(pointer: coarse)")));
    // Haupt- und Projektfenster teilen den Speicher: Änderung des anderen Fensters übernehmen (Sprache, Design, Ansichten)
    const store = shared;
    if (typeof window !== "undefined")
      window.addEventListener("storage", (e) => {
        if (e.key?.startsWith(STORE_KEY)) store.external(e.newValue, e.key);
      });
  }
  return shared;
}
