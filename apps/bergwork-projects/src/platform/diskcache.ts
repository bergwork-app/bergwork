// Zwischenspeicher auf der Platte (IndexedDB des Fensters; in der Desktop-App im Profilordner von WebView2/WebKit):
// Vorschaubilder aus Microsoft 365, Mail-Inhalte (HTML + eingebettete Bilder), Programmsymbole je Endung.
// Rückmeldung 20.11.2026: Dateivorschauen zwischenspeichern (bei PDF aufgefallen). Schlüssel enthalten die Version des Inhalts (eTag,
// changeKey), damit nie Veraltetes gezeigt wird. Größe begrenzt (älteste Zugriffe fliegen zuerst), Fehler sind nie
// schlimm: ohne Speicher wird einfach neu geladen.

const DB_NAME = "bergwork-projects-cache";
const STORE = "entries";
/** Obergrenze für alles zusammen (Bytes) */
export const CACHE_MAX_BYTES = 200 * 1024 * 1024;
/** Ein Eintrag größer als das wird nicht gemerkt (große Mails mit vielen Bildern) */
const ENTRY_MAX_BYTES = 8 * 1024 * 1024;

interface Entry {
  value: Blob | string;
  size: number;
  /** letzter Zugriff (ms) – fürs Aufräumen */
  at: number;
}

let opening: Promise<IDBDatabase> | null = null;
let broken = false;

function db(): Promise<IDBDatabase> | null {
  if (broken || typeof indexedDB === "undefined") return null;
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      broken = true;
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const d = db();
  if (!d) return Promise.resolve(undefined);
  return d
    .then(
      (x) =>
        new Promise<T | undefined>((resolve) => {
          const t = x.transaction(STORE, mode);
          const req = fn(t.objectStore(STORE));
          t.oncomplete = () => resolve(req ? req.result : undefined);
          t.onerror = () => resolve(undefined);
          t.onabort = () => resolve(undefined);
        }),
    )
    // still: Platten-Zwischenspeicher: ohne ihn wird neu gerechnet bzw. geladen
    .catch(() => undefined);
}

const k = (ns: string, key: string) => `${ns}|${key}`;
const sizeOf = (v: Blob | string) => (typeof v === "string" ? v.length * 2 : v.size);

/** Gemerkter Wert oder undefined; frischt den Zugriff auf (ohne zu warten) */
export async function cacheGet<T extends Blob | string>(ns: string, key: string): Promise<T | undefined> {
  const e = await tx<Entry>("readonly", (s) => s.get(k(ns, key)));
  if (!e) return undefined;
  if (Date.now() - e.at > 3_600_000) void tx("readwrite", (s) => s.put({ ...e, at: Date.now() }, k(ns, key)));
  return e.value as T;
}

let pruneTimer: ReturnType<typeof setTimeout> | undefined;

/** Merken (still; zu große Einträge nicht) */
export async function cachePut(ns: string, key: string, value: Blob | string): Promise<void> {
  const size = sizeOf(value);
  if (size > ENTRY_MAX_BYTES) return;
  await tx("readwrite", (s) => s.put({ value, size, at: Date.now() } satisfies Entry, k(ns, key)));
  clearTimeout(pruneTimer);
  pruneTimer = setTimeout(() => void pruneCache(), 5_000);
}

export async function cacheDelete(ns: string, key: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(k(ns, key)));
}

/** Über der Obergrenze: älteste Zugriffe löschen, bis 80 % frei sind */
export async function pruneCache(max = CACHE_MAX_BYTES): Promise<{ bytes: number; removed: number }> {
  const all: { key: IDBValidKey; size: number; at: number }[] = [];
  await tx("readonly", (s) => {
    const req = s.openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const e = c.value as Entry;
      all.push({ key: c.key, size: e.size, at: e.at });
      c.continue();
    };
    return undefined;
  });
  let bytes = all.reduce((n, e) => n + e.size, 0);
  if (bytes <= max) return { bytes, removed: 0 };
  all.sort((a, b) => a.at - b.at);
  const drop: IDBValidKey[] = [];
  for (const e of all) {
    if (bytes <= max * 0.8) break;
    bytes -= e.size;
    drop.push(e.key);
  }
  await tx("readwrite", (s) => void drop.forEach((key) => s.delete(key)));
  return { bytes, removed: drop.length };
}

/**
 * Einmal laden, dann von der Platte: `load` läuft nur, wenn nichts gemerkt ist; gleichzeitige Anfragen teilen sich
 * einen Ladevorgang. `undefined`/`null` aus `load` wird nicht gemerkt (nächstes Mal neu versuchen).
 */
const running = new Map<string, Promise<unknown>>();
export function cached<T extends Blob | string>(ns: string, key: string, load: () => Promise<T | null | undefined>): Promise<T | null | undefined> {
  const id = k(ns, key);
  const busy = running.get(id) as Promise<T | null | undefined> | undefined;
  if (busy) return busy;
  const job = (async () => {
    const hit = await cacheGet<T>(ns, key);
    if (hit !== undefined) return hit;
    const fresh = await load();
    if (fresh !== null && fresh !== undefined) void cachePut(ns, key, fresh);
    return fresh;
  })().finally(() => running.delete(id));
  running.set(id, job);
  return job;
}
