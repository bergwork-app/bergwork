// Zwischenspeicher der Vorschau (Rückmeldung 20.11.: Dateivorschauen zwischenspeichern): im Speicher die letzten Ergebnisse
// (Hin- und Herschalten sofort), auf der Platte teure Ergebnisse (Punktwolken-Draufsicht, DWG → DXF, eingebettete und
// Windows-Vorschaubilder) je Datei und Stand – platform/diskcache.ts, 200 MB, älteste zuerst raus.

import { cached } from "../../platform/diskcache";

const MEM_MAX = 48;
const mem = new Map<string, Promise<unknown>>();

/** Ergebnis im Speicher merken (Fehler nicht) */
export function remember<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = mem.get(key) as Promise<T> | undefined;
  if (hit) {
    mem.delete(key);
    mem.set(key, hit);
    return hit;
  }
  const p = load();
  mem.set(key, p);
  p.catch(() => mem.delete(key));
  while (mem.size > MEM_MAX) mem.delete(mem.keys().next().value as string);
  return p;
}

/** Ergebnis auf der Platte merken; `null` wird nicht gemerkt */
export function onDisk<T extends Blob | string>(ns: string, key: string, load: () => Promise<T | null>): Promise<T | null> {
  const id = `${ns}|${key}`;
  const p = remember(id, () => cached<T>(`vorschau-${ns}`, key, load).then((v) => v ?? null));
  // „nichts“ nicht merken: beim nächsten Mal neu versuchen (z. B. nach dem Anmelden bei Microsoft 365)
  void p.then((v) => v === null && mem.get(id) === p && mem.delete(id), () => undefined);
  return p;
}

/** Nur für Tests */
export function clearMemory() {
  mem.clear();
}
