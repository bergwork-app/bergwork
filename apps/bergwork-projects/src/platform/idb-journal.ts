// Web-Vorschau: großer Zustand inkrementell in IndexedDB (Schnappschuss + Journal), siehe platform/persist.ts.
// Der localStorage fasst nur wenige MB; kleine Stände bleiben dort (wie bisher).

import type { StateJournal } from "./types";

const SNAP = "snapshot";
const utf8 = new TextEncoder();
const LOG = "journal";

export function idbJournal(name: string): StateJournal {
  let opening: Promise<IDBDatabase> | null = null;
  const db = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(SNAP);
        req.result.createObjectStore(LOG, { keyPath: "seq" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    }));
  const tx = <T,>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void) =>
    db().then(
      (d) =>
        new Promise<T | undefined>((resolve, reject) => {
          const t = d.transaction(stores, mode);
          const req = fn(t);
          t.oncomplete = () => resolve(req ? req.result : undefined);
          t.onerror = () => reject(t.error);
          t.onabort = () => reject(t.error);
        }),
    );
  const partKey = (gen: number, i: number) => `p:${gen}:${String(i).padStart(6, "0")}`;
  return {
    async loadSnapshot() {
      // still: Web-Vorschau (Beispieldaten): ohne lesbaren Stand beginnt sie neu
      const head = await tx<string[] | { gen: number; count: number; lines?: boolean | "each" }>([SNAP], "readonly", (t) => t.objectStore(SNAP).get("state")).catch(() => undefined);
      if (Array.isArray(head)) return head.length ? head.join("") : null;
      if (!head) return null;
      // still: Web-Vorschau (Beispieldaten): ohne lesbaren Stand beginnt sie neu
      const parts = await tx<(string | Uint8Array)[]>([SNAP], "readonly", (t) => t.objectStore(SNAP).getAll(IDBKeyRange.bound(partKey(head.gen, 0), partKey(head.gen, 999_999)))).catch(() => undefined);
      if (!parts || parts.length !== head.count) return null;
      // Zeilenformat: Blöcke enden an Zeilengrenzen – nicht zu einem großen Text zusammensetzen. Blöcke liegen als
      // UTF-8 (Lesen kopiert nur Bytes; Text kostete beim Start ~10× so viel), Bereiche werden erst beim Parsen dekodiert
      // `each`: ein Datensatz je Zeile (als Zeilen markiert, ohne Zeilenumbrüche darin)
      return !head.lines ? parts.join("") : head.lines === "each" ? { lines: parts } : parts;
    },
    async load() {
      // still: Web-Vorschau (Beispieldaten): ohne lesbaren Stand beginnt sie neu
      const rows = await tx<{ seq: number; line: string }[]>([LOG], "readonly", (t) => t.objectStore(LOG).getAll()).catch(() => undefined);
      return (rows ?? []).map((r) => r.line);
    },
    async append(lines) {
      await tx([LOG], "readwrite", (t) => {
        const store = t.objectStore(LOG);
        for (const line of lines) store.put({ seq: Number(/"seq":(\d+)/.exec(line)?.[1] ?? 0), line });
      });
    },
    async snapshot(parts, seq) {
      // Teile in kleinen Transaktionen schreiben (ein großes `put` kopiert alles in einem Block im Hauptthread),
      // dann in einer letzten Transaktion umschalten: Kopf auf die neue Generation, Journal bis `seq` und alte Teile weg
      const gen = Date.now();
      // Je Zeile ein Datensatz (Zeilen großer Bereiche sind ~1 MB, platform/sections.ts), je Datensatz eine kurze
      // Transaktion. Geteilt wird an jedem Teil "\n" (entfällt): beim Laden muss nichts mehr nach Zeilen durchsucht werden
      let count = 0;
      for (let i = 0; i < parts.length; ) {
        const block: string[] = [];
        while (i < parts.length && parts[i] !== "\n") {
          block.push(parts[i]!);
          i += 1;
        }
        if (i < parts.length) i += 1;
        const key = partKey(gen, count);
        count += 1;
        const bytes = utf8.encode(block.join(""));
        await tx([SNAP], "readwrite", (t) => void t.objectStore(SNAP).put(bytes, key));
      }
      await tx([SNAP, LOG], "readwrite", (t) => {
        t.objectStore(SNAP).put({ gen, count, lines: "each" }, "state");
        t.objectStore(LOG).delete(IDBKeyRange.upperBound(seq));
        // ältere Generationen (auch abgebrochene Schreibvorgänge) – Zeitstempel gleicher Länge sortieren richtig
        t.objectStore(SNAP).delete(IDBKeyRange.bound("p:", partKey(gen, 0), false, true));
      });
    },
    async clear() {
      await tx([SNAP, LOG], "readwrite", (t) => {
        t.objectStore(SNAP).clear();
        t.objectStore(LOG).clear();
      });
    },
  };
}
