// Hauptablage bzw. ein Ordner darüber in Microsoft 365 umbenannt oder verschoben (#333, Fehlerkatalog #328 Lücke 4).
//
// Der Ordner behält seine ID, Graph findet ihn weiter, und das Delta der Projektordner meldet „unverändert“ – die
// Hauptablage steht dort nur als Ordner ohne Signatur, Ordner darüber kennt es gar nicht. Der OneDrive-Client benennt auf
// der Platte aber sofort um: Pfad der Hauptablage und aller Projektordner darunter zeigten ins Leere, jeder Projektordner
// galt als „fehlt“ (Rückmeldung 17.12.2026: 202 auf einmal). Der Ort folgte bisher nur, wenn die Einrichtung in der Hauptablage
// selbst liegt (graph/setup-home.ts); jetzt liest jeder Abgleich Name und Elternpfad der Hauptablage mit
// (graph/pull.ts `mainAt`), und hier ziehen alle Ablagen darunter mit. Rein, ohne Protokoll (graph/map.ts schreibt die Zeile).

import type { State, StorageLocation } from "./types";
import { normScopeUrl } from "./sync-scope";
import { setStorageOf } from "./workspace";

const segs = (p: string) => p.split("/").filter(Boolean);
const norm = (p: string) => segs(p).join("/").normalize("NFC").toLowerCase();

/** Gleicher Pfad in der Bibliothek? */
export const samePath = (a: string, b: string) => norm(a) === norm(b);

/** Liegt `path` in `base` (gleich oder darunter)? Groß-/Kleinschreibung egal wie in SharePoint */
function under(path: string, base: string): boolean {
  const p = norm(path);
  const b = norm(base);
  return !b || p === b || p.startsWith(`${b}/`);
}

/** `path` von `from` nach `to` umhängen (Teil unterhalb bleibt in Originalschreibweise) */
function moved(path: string, from: string, to: string): string {
  return [...segs(to), ...segs(path).slice(segs(from).length)].join("/");
}

/** Gleicher Ordner, anderer Pfad? (nur mit festen IDs, sonst hat das Einlesen ihn ohnehin über den Pfad gefunden) */
export function mainPathChanged(cur: StorageLocation, at: { driveId: string; itemId: string; path: string }): boolean {
  return cur.kind !== "network" && cur.driveId === at.driveId && cur.itemId === at.itemId && norm(cur.path) !== norm(at.path);
}

/** Bibliotheks-Adresse aus der Adresse des Ordners (ohne seinen Pfad); null = nicht ableitbar */
export function libraryUrlOf(webUrl: string | undefined, path: string): string | null {
  if (!webUrl) return null;
  let web = webUrl;
  try {
    web = decodeURI(webUrl);
  } catch {
    // schon dekodiert
  }
  web = web.replace(/\/+$/, "");
  const tail = segs(path).join("/");
  if (!tail) return web;
  return web.toLowerCase().endsWith(`/${tail.toLowerCase()}`) ? web.slice(0, web.length - tail.length - 1) : null;
}

/** Hat sich die Adresse der Bibliothek geändert (Site bzw. Bibliothek umbenannt)? */
export function libraryUrlChanged(cur: StorageLocation, at: { path: string; webUrl?: string }): boolean {
  const lib = libraryUrlOf(at.webUrl, at.path);
  return !!lib && !!cur.url && normScopeUrl(lib) !== normScopeUrl(cur.url);
}

/**
 * Alle Orte in `from` (gleiche Bibliothek, gleicher Ordner oder darunter) auf `to` umhängen: Ablagen (auch Rückgriff),
 * vorgeschlagene Ordner, persönliche Projekt-Überordner und die Bereiche der Sync-Einträge aller Geräte. Liefert die Zahl der umgehängten Ablagen. `from`/`to` selbst ändert der Aufrufer.
 */
export function rebaseStorages(s: State, from: StorageLocation, to: StorageLocation): number {
  if (from.kind === "network" || !from.url || norm(from.path) === norm(to.path)) return 0;
  const url = normScopeUrl(from.url);
  const inFrom = (st: StorageLocation | undefined): st is StorageLocation => !!st && st.kind !== "network" && normScopeUrl(st.url) === url && under(st.path, from.path);
  const next = (st: StorageLocation): StorageLocation => {
    const path = moved(st.path, from.path, to.path);
    const out: StorageLocation = { ...st, path };
    if (st.crumbs?.length) out.crumbs = [...st.crumbs.slice(0, Math.max(0, st.crumbs.length - segs(st.path).length)), ...segs(path)];
    return out;
  };
  let n = 0;
  for (const r of s.fileRoots) {
    let hit = false;
    if (inFrom(r.storage)) {
      setStorageOf(r, next(r.storage));
      hit = true;
    }
    if (inFrom(r.storageFallback)) {
      r.storageFallback = next(r.storageFallback);
      hit = true;
    }
    if (hit) n += 1;
  }
  for (const c of s.folderCandidates ?? []) if (inFrom(c.storage)) c.storage = next(c.storage);
  for (const p of Object.values(s.personalSetup ?? {})) for (const f of p.projectFolders ?? []) if (inFrom(f.storage)) f.storage = next(f.storage);
  // Sync-Einträge der Geräte, die die Hauptablage bzw. einen Ordner darin abbilden (Unterordner-Sync, Verknüpfung, selbst
  // gewählt): der lokale Ordner bleibt, er bildet jetzt den neuen Pfad ab (sonst bis zum Neu-Zuordnen nichts lokal)
  for (const d of s.devices ?? [])
    for (const x of d.syncs) if (normScopeUrl(x.url) === url && x.scope && under(x.scope, from.path)) x.scope = moved(x.scope, from.path, to.path);
  return n;
}
