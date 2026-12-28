// Web-Vorschau mit großem Prüfmandanten (`?seed=gross`): Projektordner auf einer simulierten Platte mit Datei-Index
// in einem eigenen Thread (gross-disk.worker.ts) – derselbe Weg wie in der Desktop-App (Dateiabgleich, IndexList,
// Namenssuche über den Index), nur ohne echte Dateien.

import type { FileIndexApi, FilesApi, OrdnerStand } from "../platform/types";
import { GROSS, GROSS_PROJECT } from "../domain/seed-gross";

export function grossDisk(): FilesApi {
  const worker = new Worker(new URL("./gross-disk.worker.ts", import.meta.url), { type: "module" });
  let seq = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  const indexListeners = new Set<(rootId: string) => void>();
  worker.onmessage = (e: MessageEvent<{ id: number; value?: unknown; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.error) p.reject(new Error(e.data.error));
    else p.resolve(e.data.value);
  };
  const call = <T,>(op: string, ...args: unknown[]): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      seq += 1;
      pending.set(seq, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ id: seq, op, args });
    });
  const changed = (rootIds: string[]) => {
    for (const r of rootIds) for (const l of indexListeners) l(r);
  };

  const index: FileIndexApi = {
    list: (rootId, rel, opts = {}) => call("list", rootId, rel, opts),
    search: (query, scope, limit = 60) => call("search", query, scope, limit),
    stat: (rootId, rel) => call("stat", rootId, rel),
    stats: (rootId, rels) => call("stats", rootId, rels),
    status: () => call("status"),
    fulltext: async () => ({ hits: [], total: 0, capped: false, micros: 0 }),
    fulltextText: async () => [],
    setFulltext: async () => ({ enabled: false, documents: 0, running: false }),
    fulltextStatus: async () => ({ enabled: false, documents: 0, running: false }),
    async onChange(listener) {
      indexListeners.add(listener);
      return () => indexListeners.delete(listener);
    },
  };

  return {
    async setRoots(roots) {
      // Ordner der Projektvorlagen aus dem Zustand, damit die erzeugten Dateien in den gewohnten Ordnern liegen
      const { getState } = await import("../store/store");
      const s = getState();
      const byId = new Map(s.files.map((f) => [f.id, f] as const));
      const rel = (id: string | null): string => {
        const f = id ? byId.get(id) : undefined;
        if (!f) return "";
        const up = rel(f.parentId);
        return up ? `${up}/${f.name}` : f.name;
      };
      const folders = new Map<string, string[]>();
      for (const f of s.files) if (f.kind === "folder" && !f.trashedAt) (folders.get(f.rootId) ?? folders.set(f.rootId, []).get(f.rootId)!).push(rel(f.id));
      await call("setRoots", roots.map((r) => ({ ...r, folders: folders.get(r.id) ?? [] })), GROSS.files, `root:${GROSS_PROJECT}`);
    },
    scan: (root, rel, maxDepth) => call("scan", root, rel ?? null, maxDepth),
    async apply(ops) {
      const { result, changed: roots } = await call<{ result: Awaited<ReturnType<FilesApi["apply"]>>; changed: string[] }>("apply", ops);
      changed(roots);
      return result;
    },
    write: (path, data) => call("write", path, data.length),
    read: async (path) => new TextEncoder().encode(path.split("/").pop() ?? ""),
    trashIndex: async () => ({}),
    // Sync-Einträge des OneDrive-Clients: im Prüfmandanten keine; e2e (#355) setzt sie zum Nachstellen des Umhängens
    syncRoots: async () => ((globalThis as { __bwSyncEintraege?: Awaited<ReturnType<FilesApi["syncRoots"]>> }).__bwSyncEintraege ?? []).map((x) => ({ ...x })),
    // Stand eines Ordners: e2e (#398) setzt ihn je Pfad (gelöscht, Laufwerk nicht da, kein Zugriff)
    folderStates: async (paths) => paths.map((p) => (globalThis as { __bwOrdnerStand?: Record<string, OrdnerStand> }).__bwOrdnerStand?.[p] ?? "da"),
    mkdirp: (path) => call("mkdirp", path),
    open: async () => undefined,
    reveal: async () => undefined,
    pickFolder: async () => null,
    onChange: async () => () => undefined,
    index,
  };
}
