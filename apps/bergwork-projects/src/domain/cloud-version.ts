// Fassung einer Datei in Microsoft 365, wie der Ablage-Puls sie sah (#198, graph/sync.ts `pulse`): Änderungszeit, Größe,
// von wem, Adresse. Den lokalen Ordner füllt der OneDrive-Client, wann er will (SharePoint-Bibliotheken: Minuten) –
// beim Öffnen sagt die App, wenn die Datei auf diesem PC älter ist, und bietet die Online-Fassung an
// (platform/filesync.ts `openLocal`), wie Office/Explorer mit „Online öffnen“. berg:work schreibt dafür nie selbst in den
// synchronisierten Ordner.
//
// Nur für diese Sitzung (nicht im gespeicherten Zustand): nach einem Neustart liegt die Fassung meist längst auf dem PC,
// und der Puls sieht jede neue Änderung wieder.

import type { FileNode, State } from "./types";

export interface CloudVersion {
  driveId: string;
  itemId: string;
  /** Pfad in der Bibliothek, „/“-getrennt */
  path: string;
  /** Änderungszeit der Datei (`fileSystemInfo`, sonst `lastModifiedDateTime`) */
  modifiedAt: string;
  size?: number;
  /** Anzeigename, wer sie zuletzt geändert hat */
  by?: string;
  webUrl?: string;
}

/** Abstand, ab dem die Fassung in Microsoft 365 als neuer gilt (Zeitstempel von Dateisystemen runden) */
export const NEWER_SLACK_MS = 2000;

const versions = new Map<string, CloudVersion>();
const key = (driveId: string, path: string) => `${driveId}|${path.replace(/^\/+|\/+$/g, "").toLowerCase()}`;

export function noteCloudVersion(v: CloudVersion): void {
  versions.set(key(v.driveId, v.path), v);
}

/** Abmelden, Kontowechsel, Tests */
export function clearCloudVersions(): void {
  versions.clear();
}

/** Laufwerk und Pfad in der Bibliothek eines Dateiknotens (Ablage mit Ort in Microsoft 365), sonst null */
export function libraryPathOf(s: Pick<State, "files" | "fileRoots" | "setup">, node: FileNode): { driveId: string; path: string } | null {
  const root = s.fileRoots.find((r) => r.id === node.rootId);
  const storage = root?.storage;
  if (!storage || storage.kind === "network") return null;
  const main = s.setup?.projectsStorage;
  const driveId = storage.driveId ?? (main?.driveId && main.url === storage.url ? main.driveId : undefined);
  if (!driveId) return null;
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  const segs = [node.name];
  const seen = new Set([node.id]);
  for (let cur = node.parentId ? byId.get(node.parentId) : undefined; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id);
    segs.unshift(cur.name);
  }
  return { driveId, path: [storage.path, ...segs].filter(Boolean).join("/") };
}

export function cloudVersionOf(s: Pick<State, "files" | "fileRoots" | "setup">, node: FileNode): CloudVersion | undefined {
  const at = libraryPathOf(s, node);
  return at ? versions.get(key(at.driveId, at.path)) : undefined;
}

/** Fassung in Microsoft 365 neuer als die Datei auf diesem PC (Änderungszeit der Platte)? */
export function cloudNewer(v: CloudVersion | undefined, localMtimeMs: number | null | undefined): v is CloudVersion {
  if (!v || localMtimeMs == null) return false;
  const remote = Date.parse(v.modifiedAt);
  return Number.isFinite(remote) && remote > localMtimeMs + NEWER_SLACK_MS;
}
