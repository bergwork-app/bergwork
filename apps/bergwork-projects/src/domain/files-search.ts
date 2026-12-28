// Suchtreffer aus dem Datei-Index kommen als Knoten in den Zustand (damit Öffnen, Menü, Ziehen gehen). Nach der Suche
// räumt `pruneSearchNodes` sie wieder weg – nur, was allein für die Suche geholt wurde und niemand mehr braucht.
// Sonst wächst der Zustand mit jeder Suche (Messung 11.11.: 42 → ~1 900 Knoten).

import type { FileNode, ID, State } from "./types";
import { isFavorite } from "./file-favorites";

const folderKey = (rootId: ID, folderId: ID | null) => `${rootId}|${folderId ?? ""}`;

/**
 * Kandidaten: Treffer und ihre Elternordner, solange deren Ordner nie gezeigt (also nicht gespiegelt) wurde.
 * Was in einem gezeigten Ordner liegt, hält der Abgleich ohnehin im Zustand.
 */
export function searchCandidates(s: State, hits: ID[], shown: Set<string>): Set<ID> {
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  const out = new Set<ID>();
  for (const id of hits) {
    let n: FileNode | undefined = byId.get(id);
    while (n && !shown.has(folderKey(n.rootId, n.parentId)) && !out.has(n.id)) {
      out.add(n.id);
      n = n.parentId ? byId.get(n.parentId) : undefined;
    }
  }
  return out;
}

/**
 * Entfernt Kandidaten, die niemand braucht: nicht benutzt (angeklickt, geöffnet, gezogen …), nicht angeheftet,
 * nicht an Aufgaben gehängt, nicht im Papierkorb, ohne behaltene Nachfahren. Liefert die entfernten IDs.
 */
export function pruneSearchNodes(d: State, candidates: Set<ID>, keep: Set<ID>): ID[] {
  if (!candidates.size) return [];
  const referenced = new Set<ID>();
  for (const t of d.tasks) for (const a of t.attachments ?? []) if (a.fileId) referenced.add(a.fileId);
  const byId = new Map(d.files.map((f) => [f.id, f] as const));
  const needed = new Set<ID>();
  const hold = (id: ID | null | undefined) => {
    for (let n = id ? byId.get(id) : undefined; n && !needed.has(n.id); n = n.parentId ? byId.get(n.parentId) : undefined) needed.add(n.id);
  };
  for (const f of d.files) {
    if (keep.has(f.id) || isFavorite(d, f) || f.trashedAt || referenced.has(f.id)) hold(f.id);
    // Kinder außerhalb der Kandidaten (z. B. inzwischen gezeigt) halten ihre Elternordner
    else if (!candidates.has(f.id) && f.parentId && candidates.has(f.parentId)) hold(f.parentId);
  }
  const remove = [...candidates].filter((id) => byId.has(id) && !needed.has(id));
  if (!remove.length) return [];
  const gone = new Set(remove);
  d.files = d.files.filter((f) => !gone.has(f.id));
  return remove;
}

export { folderKey as shownFolderKey };
