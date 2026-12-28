// Hochgeladene Dateiinhalte in IndexedDB. Im Zustand steht nur der Schlüssel (`content.key`).

import { uid } from "./id";

const DB_NAME = "bergwork-projects-blobs";
const STORE = "blobs";

interface Stored {
  type: string;
  data: ArrayBuffer;
}

let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise<T | undefined>((resolve, reject) => {
        const tx = d.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

/** Speichert den Inhalt und liefert den Schlüssel */
export async function putBlob(blob: Blob, key = uid("blob")): Promise<string> {
  const value: Stored = { type: blob.type, data: await blob.arrayBuffer() };
  await run("readwrite", (store) => store.put(value, key));
  return key;
}

/** Inhalte außerhalb von IndexedDB (Desktop: `local:`-Schlüssel = Datei im lokalen Ordner, siehe platform/filesync) */
type BlobSource = (key: string) => Promise<Blob | undefined> | undefined;
let source: BlobSource | null = null;

export function setBlobSource(fn: BlobSource | null) {
  source = fn;
}

export async function getBlob(key: string): Promise<Blob | undefined> {
  // Beispiel-Dokumentvorlagen der Beispielmandanten entstehen beim Lesen (src/demo/doc-samples)
  if (key.startsWith("sample:")) return (await import("../demo/doc-samples")).sampleBlob(key);
  const external = source?.(key);
  if (external) return external;
  const value = (await run<Stored>("readonly", (store) => store.get(key))) as Stored | undefined;
  return value ? new Blob([value.data], { type: value.type }) : undefined;
}

export async function deleteBlobs(keys: string[]): Promise<void> {
  if (!keys.length) return;
  await run("readwrite", (store) => {
    for (const k of keys) store.delete(k);
  });
}
