// Android-App: `localStorage` dauerhaft machen. Die Android-Webview verliert Schreibvorgänge, wenn das System die App
// beendet (Nullstrecke im LevelDB-Log, der Rest des Blocks fällt beim Wiederherstellen weg; Notiz
// interne Notiz android-webview-localstorage-lost-on-kill). Betroffen wären Abgleich-Warteschlange und
// Delta-Links (graph/auth.ts), Einstellungen samt Lesemarken (domain/account-prefs.ts), Ziele von Meldungen.
//
// Statt jede Stelle umzubauen, spiegelt diese Schicht jeden Schreibvorgang sofort in Dateien der App
// (src-tauri/src/durable.rs: je Schlüssel eine Datei, atomar mit fsync – wie der Zustand). Beim Start gelten die Dateien:
// weicht der Webview-Speicher ab, wird er zurückgeschrieben (und die Seite einmal neu geladen, weil Einstellungen schon
// gelesen sind). Beim ersten Start mit dieser Schicht übernimmt sie, was im Webview-Speicher steht.

export interface DurableApi {
  all(): Promise<Record<string, string>>;
  put(key: string, value: string | null): Promise<void>;
}

/** Merker in den Dateien: Übernahme aus dem Webview-Speicher ist erfolgt */
export const MIRRORED = "__bergwork-durable";

type StorageProto = Pick<Storage, "setItem" | "removeItem" | "clear">;

/**
 * Stellt den Speicher aus den Dateien her und spiegelt ab jetzt jede Änderung. `proto` ist `Storage.prototype` (die
 * Methoden einer Storage-Instanz lassen sich nicht einzeln ersetzen – eine Zuweisung legte einen Eintrag an).
 * Liefert die zurückgeschriebenen Schlüssel (nicht leer = früher gelesene Werte sind veraltet).
 */
export async function installDurable(storage: Storage, proto: StorageProto, api: DurableApi, onError: (e: unknown) => void = () => undefined): Promise<string[]> {
  const set = proto.setItem, remove = proto.removeItem, clear = proto.clear;
  const native = (await api.all()) ?? {};
  const changed: string[] = [];
  const migrate = native[MIRRORED] === undefined;
  if (!migrate) {
    for (const [k, v] of Object.entries(native)) {
      if (k === MIRRORED || storage.getItem(k) === v) continue;
      set.call(storage, k, v);
      changed.push(k);
    }
  }

  // Spiegeln: je Schlüssel nur der letzte Wert, in Reihenfolge (ein Schreibvorgang je Schlüssel gleichzeitig)
  const pending = new Map<string, string | null>();
  const busy = new Set<string>();
  const flush = async (key: string) => {
    if (busy.has(key)) return;
    busy.add(key);
    try {
      while (pending.has(key)) {
        const value = pending.get(key)!;
        pending.delete(key);
        await api.put(key, value).catch(onError);
      }
    } finally {
      busy.delete(key);
    }
  };
  const mirror = (key: string, value: string | null) => {
    pending.set(key, value);
    void flush(key);
  };
  proto.setItem = function (this: Storage, key: string, value: string) {
    set.call(this, key, value);
    if (this === storage) mirror(String(key), String(value));
  };
  proto.removeItem = function (this: Storage, key: string) {
    remove.call(this, key);
    if (this === storage) mirror(String(key), null);
  };
  proto.clear = function (this: Storage) {
    const keys = this === storage ? Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => k !== null) : [];
    clear.call(this);
    for (const k of keys) mirror(k, null);
  };

  if (migrate) {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k !== null) mirror(k, storage.getItem(k) ?? "");
    }
    mirror(MIRRORED, "1");
  }
  return changed;
}
