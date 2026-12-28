// Neue Dateien auf dem Weg auf die Platte beobachten (#296, Rückmeldung 03.12.2026: kein Fortschritt zu sehen, auch
// nicht in den Aktivitäten). Hineingezogenes aus Explorer, Feldrechner oder Dateiauswahl steht sofort im
// Zustand; geschrieben wird es danach vom Dateiabgleich (platform/filesync.ts `execute`, Vorgang „create“). Hier meldet
// der Abgleich je Knoten „geschrieben“ bzw. „gescheitert“ und fragt vor dem Schreiben, ob abgebrochen wurde. Klein und
// ohne Abhängigkeiten: der Abgleich lädt es statisch, die Oberfläche (features/files/upload-progress.ts) meldet an.

export interface WriteWatcher {
  written(id: string, bytes: number): void;
  failed(id: string, error: string): void;
  /** „Abbrechen“ gewählt: noch nicht Geschriebenes wird nicht mehr geschrieben */
  readonly canceled: boolean;
}

const watched = new Map<string, WriteWatcher>();

/** Diese Knoten beobachten; liefert das Abmelden */
export function watchWrites(ids: Iterable<string>, watcher: WriteWatcher): () => void {
  const mine = [...ids];
  for (const id of mine) watched.set(id, watcher);
  return () => {
    for (const id of mine) if (watched.get(id) === watcher) watched.delete(id);
  };
}

/** Vom Abgleich: Datei liegt auf der Platte */
export function wrote(id: string, bytes: number): void {
  const w = watched.get(id);
  if (!w) return;
  watched.delete(id);
  w.written(id, bytes);
}

/** Vom Abgleich: Schreiben gescheitert */
export function writeFailed(id: string, error: string): void {
  const w = watched.get(id);
  if (!w) return;
  watched.delete(id);
  w.failed(id, error);
}

/** Vom Abgleich vor dem Schreiben: abgebrochen? Dann nicht mehr schreiben (der Knoten verschwindet aus dem Zustand) */
export function writeCanceled(id: string): boolean {
  const w = watched.get(id);
  if (!w?.canceled) return false;
  watched.delete(id);
  return true;
}

/** Nur für Tests */
export function resetWriteWatch(): void {
  watched.clear();
}
