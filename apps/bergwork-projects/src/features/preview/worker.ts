/// <reference lib="webworker" />
// Vorschau-Worker: liest fremde Dateien (Anhänge!) abseits des Fensters – ohne Zugriff auf die App, Tauri-Befehle oder
// das Microsoft-Konto (Workers bekommen keine Tauri-Schnittstelle). Jede Art lädt ihren Leser erst bei Bedarf.

import { runJob } from "./worker-run";

import type { WorkerRequest } from "./worker-run";
export type { WorkerTask, WorkerRequest } from "./worker-run";

/** Große Puffer übertragen statt kopieren */
function transferables(value: unknown, out: Transferable[] = [], depth = 0): Transferable[] {
  if (!value || typeof value !== "object" || depth > 4) return out;
  if (ArrayBuffer.isView(value)) {
    if (value.byteLength > 64 * 1024 && value.byteOffset === 0 && value.byteLength === value.buffer.byteLength && !out.includes(value.buffer as ArrayBuffer)) out.push(value.buffer as ArrayBuffer);
    return out;
  }
  for (const v of Array.isArray(value) ? value.slice(0, 200) : Object.values(value)) transferables(v, out, depth + 1);
  return out;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const { id, job, bytes } = e.data;
  try {
    const result = await runJob(job, bytes);
    scope.postMessage({ id, ok: true, result }, transferables(result));
  } catch (error) {
    scope.postMessage({ id, ok: false, error: String((error as Error)?.message ?? error) });
  }
};
