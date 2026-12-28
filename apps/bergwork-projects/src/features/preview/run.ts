// Aufträge an den Vorschau-Worker. Ein Worker für alles; wechselt die Auswahl, während er noch rechnet, wird er
// beendet und neu gestartet (große DXF/Tabellen blockieren sonst die nächste Vorschau).

import type { WorkerTask, WorkerRequest } from "./worker-run";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function spawn(): Worker {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "vorschau" });
  w.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result);
    else p.reject(new Error(e.data.error));
  };
  w.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || "worker"));
    pending.clear();
    worker = null;
  };
  return w;
}

export class Aborted extends Error {}

/** Auftrag im Worker; `signal` bricht ab (Worker wird dann neu gestartet, wenn er noch daran rechnet) */
export function inWorker<T>(job: WorkerTask, bytes: Uint8Array, signal?: AbortSignal): Promise<T> {
  // ohne Worker nur in den Tests (Node); im Build fällt der Zweig samt Lesern weg
  if (import.meta.env.MODE === "test" && typeof Worker === "undefined") return inline<T>(job, bytes);
  worker ??= spawn();
  const id = ++seq;
  const w = worker;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    signal?.addEventListener("abort", () => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Aborted());
      // noch beschäftigt mit dem abgebrochenen Auftrag: neu starten (laufende andere Aufträge melden einen Fehler)
      if (worker === w) {
        w.terminate();
        worker = null;
        for (const p of pending.values()) p.reject(new Aborted());
        pending.clear();
      }
    });
    const req: WorkerRequest = { id, job, bytes };
    w.postMessage(req);
  });
}

/** Ohne Worker (Tests in Node) */
async function inline<T>(job: WorkerTask, bytes: Uint8Array): Promise<T> {
  const mod = await import("./worker-run");
  return (await mod.runJob(job, bytes)) as T;
}
