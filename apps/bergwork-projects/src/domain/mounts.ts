// Ein Knoten je physischem Ort (Gegenstück zu src-tauri/src/places.rs): Liegt eine Ablage-Rolle im Ordner einer
// anderen (seit 0.1.15: Projektordner in der Unternehmensablage = Hauptablage), gehört ihr Inhalt genau einer Rolle,
// der innersten. Der gleichnamige Ordner der äußeren Rolle ist ein Einhängepunkt: Seine Kinder sind die oberste Ebene
// der inneren Rolle. Damit ist derselbe Ordner im Projekt und im Unternehmen-Explorer ein Knoten, wird einmal gelesen,
// und Favoriten, Auswahl und Merker gelten überall. Rollen bleiben Ansichten.
//
// Hier nur die Nachschlagetabelle (Startpfad, childrenOf braucht sie). Gesetzt wird sie nachgeladen von
// platform/filesync-places.ts aus den Orten, die das Gerät meldet (Rust kennt die echten Pfade: Netzlaufwerk ↔ UNC,
// Verknüpfungen); ohne lokale Ordner (Web, Handy, Demo) bleibt sie leer.

import type { FileNode, ID, State } from "./types";

/** Rolle → Ort und Unterordner im Ort (Antwort von `files_set_roots`) */
export interface RolePlace {
  id: ID;
  place: string;
  prefix: string;
}

export interface Mount {
  /** äußere Rolle */
  outer: ID;
  /** Ordner in der äußeren Rolle mit „/“ ("" = dieselbe Stelle) */
  rel: string;
  /** innere Rolle, der der Inhalt gehört */
  inner: ID;
}

/** äußere Rolle → (Ordner klein → innere Rolle); `cache` je übernommenem Dateiarray */
export const mountTable = { byOuter: new Map<ID, Map<string, ID>>(), cache: new WeakMap<readonly FileNode[], Map<string, ID | null>>() };

const lower = (s: string) => s.toLowerCase();

/** Hat diese Rolle Einhängepunkte? */
export const hasMounts = (outer: ID) => mountTable.byOuter.has(outer);

/**
 * Innere Rolle, deren Inhalt in diesem Ordner liegt (`folderId` null = die Wurzel selbst, wenn zwei Rollen dieselbe
 * Stelle meinen), sonst null. `byId` schlägt Knoten nach (domain/files nodeById).
 */
export function mountedAt(s: Pick<State, "files">, byId: (id: ID) => FileNode | undefined, rootId: ID, folderId: ID | null, cacheable = false): ID | null {
  const map = mountTable.byOuter.get(rootId);
  if (!map) return null;
  if (folderId === null) return map.get("") ?? null;
  const k = `${rootId}|${folderId}`;
  let memo = mountTable.cache.get(s.files);
  if (memo?.has(k)) return memo.get(k)!;
  // Pfad des Ordners in seiner Wurzel über die Elternzeiger
  const parts: string[] = [];
  let cur = byId(folderId);
  let rel: string | null = null;
  if (cur?.rootId === rootId && cur.kind === "folder") {
    for (let i = 0; cur && i < 64; i += 1) {
      parts.unshift(cur.name);
      if (!cur.parentId) {
        rel = lower(parts.join("/"));
        break;
      }
      cur = byId(cur.parentId);
    }
  }
  const inner = rel === null ? null : (map.get(rel) ?? null);
  if (cacheable) {
    if (!memo) mountTable.cache.set(s.files, (memo = new Map()));
    memo.set(k, inner);
  }
  return inner;
}

/** Liegt `rel` (in der äußeren Rolle) in oder auf einem Einhängepunkt? Liefert innerste Rolle und Rest. */
export function mountUnder(outer: ID, rel: string): { inner: ID; rest: string } | null {
  const map = mountTable.byOuter.get(outer);
  if (!map) return null;
  const clean = rel.replace(/^\/+|\/+$/g, "");
  const l = lower(clean);
  let best: { inner: ID; at: number } | null = null;
  for (const [m, inner] of map) if ((!m || l === m || l.startsWith(`${m}/`)) && (!best || m.length > best.at)) best = { inner, at: m.length };
  if (!best) return null;
  const rest = clean.slice(best.at).replace(/^\/+/, "");
  return mountUnder(best.inner, rest) ?? { inner: best.inner, rest };
}
