// Hauptablage echt wählen (Bürotest 20.11.2026: Rückmeldung: einen OneDrive-Link einfügen oder den Ordner im Explorer
// auswählen können): ein im Explorer gewählter Ordner bzw. ein eingefügter OneDrive-/
// SharePoint-Link wird zu einem Ablageort. Rein (ohne Netz/Platte), damit testbar; das Auflösen eines Links über
// Microsoft Graph steht in graph/storage-link.ts.

import type { FolderCandidate, ID, Project, State, StorageLocation } from "./types";
import { adoptMainFolder, dropAsleepElsewhere, existingChild, folderBack, folderVanished, justCreated, localFolderProjectId, looksUnreachable } from "./folder-projects";
import { applyGroups, splitByDepth, type FolderNode } from "./project-depth";
import { networkStorage } from "./onboarding-setup";
import { childStorage, setRootStorage } from "./workspace";
import { detachProjects, dropOwnDeleted, isReleased, placeKey } from "./release-project";

/** Ordner, den der OneDrive-Client synchronisiert (src-tauri/src/onedrive.rs) */
export interface SyncedRoot {
  kind: "onedrive" | "sharepoint";
  label: string;
  path: string;
  url?: string;
  /** Ordner der Bibliothek, den `path` abbildet (Unterordner-Sync, Verknüpfung; domain/sync-scope.ts) */
  scope?: string | null;
}

const slashes = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** Site und Bibliothek aus der Web-Adresse einer Bibliothek (`/sites/<Site>/<Bibliothek>`, `/personal/<konto>/Documents`) */
export function libraryParts(url: string): { site: string; library: string } {
  try {
    const parts = decodeURIComponent(new URL(url).pathname).split("/").filter(Boolean);
    return { site: parts[1] ?? "", library: parts[2] ?? "" };
  } catch {
    return { site: "", library: "" };
  }
}

/**
 * Lokal gewählter Ordner → Ablageort. Liegt er in einem vom OneDrive-Client synchronisierten Ordner, die Cloud-Adresse
 * mit Unterpfad (dann sehen ihn alle mit Zugriff); sonst Netzlaufwerk bzw. lokaler Ordner.
 * `ownOneDrive`: Ablageort des eigenen OneDrive (für den persönlichen Sync-Ordner).
 */
export function storageFromLocalPath(path: string, roots: SyncedRoot[], ownOneDrive?: StorageLocation): StorageLocation {
  // Unicode-Form egal („ü“ als ein oder zwei Zeichen), ebenso Groß-/Kleinschreibung
  const p = slashes(path).normalize("NFC");
  const baseOf = (r: SyncedRoot) => slashes(r.path).normalize("NFC");
  const root = roots
    .filter((r) => r.scope !== null)
    .filter((r) => {
      const base = baseOf(r).toLowerCase();
      return p.toLowerCase() === base || p.toLowerCase().startsWith(`${base}/`);
    })
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (root) {
    const rest = p.slice(baseOf(root).length).replace(/^\/+/, "");
    if (root.kind === "sharepoint" && root.url) {
      const url = root.url.replace(/\/+$/, "");
      const { site, library } = libraryParts(url);
      // Unterordner-Sync bzw. Verknüpfung: der lokale Ordner ist `scope` in der Bibliothek
      const inLib = [...(root.scope ?? "").split("/"), ...rest.split("/")].filter(Boolean).join("/");
      return { kind: "sharepoint", site: site || root.label, library: library || root.label, path: inLib, url };
    }
    if (root.kind === "onedrive" && ownOneDrive) return { ...ownOneDrive, path: rest };
  }
  return networkStorage(path);
}

/** Freigabe-ID für `/shares/{id}/driveItem` (Microsoft: „u!“ + base64url der Adresse ohne Auffüllung) */
export function shareId(url: string): string {
  const bytes = new TextEncoder().encode(url);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `u!${btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}`;
}

/**
 * Eingefügten Link vorbereiten: Browser-Adressen der SharePoint-Ansicht (`…/Forms/AllItems.aspx?id=/sites/…/Ordner`)
 * auf die Ordneradresse zurückführen. `null` = kein OneDrive-/SharePoint-Link (z. B. Teams-Link).
 */
export function normalizeStorageLink(raw: string): string | null {
  const text = raw.trim();
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (!/(\.sharepoint\.com|\.sharepoint\.de|onedrive\.live\.com|1drv\.ms)$/i.test(u.hostname)) return null;
  const id = u.searchParams.get("id");
  if (id && id.startsWith("/") && /\/Forms\/|\.aspx$/i.test(u.pathname)) return `${u.origin}${id.split("/").map(encodeURIComponent).join("/")}`;
  return text;
}

/** Ergebnis von `/shares/…/driveItem` + `/drives/{id}` → Ablageort (eigenes OneDrive als „onedrive“) */
export function storageFromDriveItem(
  item: { name: string; root?: unknown; parentReference?: { driveId?: string; path?: string } },
  drive: { id: string; webUrl: string; name?: string; driveType?: string; owner?: { user?: { displayName?: string } } },
  myDriveId?: string,
): StorageLocation {
  const parent = item.parentReference?.path ?? "";
  const below = parent.includes("root:") ? decodeURIComponent(parent.slice(parent.indexOf("root:") + 5)).replace(/^\/+/, "") : "";
  const path = item.root !== undefined || !item.parentReference?.path ? "" : [below, item.name].filter(Boolean).join("/");
  const url = drive.webUrl.replace(/\/+$/, "");
  if (myDriveId && drive.id === myDriveId) return { kind: "onedrive", site: drive.owner?.user?.displayName ?? "", library: drive.name ?? "", path, url };
  const { site, library } = libraryParts(url);
  return { kind: "sharepoint", site: site || drive.owner?.user?.displayName || "", library: drive.name || library, path, url };
}

/**
 * Unterordner eines lokal/im Netz gewählten Hauptablage-Ordners (gelesen in Rust, list_local_dirs): jeder wird ein
 * Projekt, Bezeichnung = Ordnername (Rückmeldung 20.11.2026, domain/folder-projects.ts adoptMainFolder). Nur früher mit
 * „Kein Projekt“ ausgeblendete bleiben Vorschlag. Verschwundene Ordner: unberührtes Projekt verschwindet mit, eines mit
 * eigenen Daten wird archiviert (`folderVanished`). Liefert die Zahl neu übernommener Ordner.
 */
export function applyLocalCandidates(s: State, base: StorageLocation, dirs: { name: string; mtimeMs: number; fileId?: string }[], now = new Date()): number {
  return applyLocalTree(s, base, dirs.map((d) => ({ id: d.name, name: d.name, modifiedAt: new Date(d.mtimeMs || now.getTime()).toISOString(), ...(d.fileId ? { fileId: d.fileId } : {}) })), 0, now);
}

/**
 * Wie `applyLocalCandidates`, aber mit Projekten `depth` Ebenen tiefer (domain/project-depth.ts): die Ordner darüber
 * werden Gruppen. `nodes` = Unterordner der Hauptablage, je Gruppe mit `children` bis zur Projektebene. Projekt-IDs aus
 * dem Pfad; im Explorer umbenannt oder verschoben (gleiche Ordner-ID `fileId` aus Rust, alter Ort weg) bleibt es
 * dasselbe Projekt mit neuem Ort und Namen (#135) – ohne `fileId` (ältere Fassung, Ort liefert keine) wie bisher:
 * alter Ordner weg, neuer da.
 */
export function applyLocalTree(s: State, base: StorageLocation, nodes: FolderNode[], depth: number, now = new Date(), baseId?: ID): number {
  // Überordner (domain/project-bases.ts): nur dessen Projekte und Gruppen werden angefasst
  const mineBase = (p: { baseId?: ID }) => (p.baseId ?? undefined) === baseId;
  // eindeutige IDs je Pfad (gleiche Namen in verschiedenen Gruppen)
  const withPath = (list: FolderNode[], prefix: string[]): FolderNode[] => list.map((n) => ({ ...n, id: [...prefix, n.name].join("/"), children: n.children && withPath(n.children, [...prefix, n.name]) }));
  const split = splitByDepth(withPath(nodes, []), depth);
  const groupIds = applyGroups(s, base, split, undefined, undefined, baseId);
  const prev = new Map((baseId ? [] : s.folderCandidates ?? []).map((c) => [c.name, c]));
  const candidates: FolderCandidate[] = [];
  const known = new Set(s.projects.map((p) => p.id));
  const parent = base.path.split("/").filter(Boolean).join("/").toLowerCase();
  // Pfad ab Hauptablage (klein) eines lokal gelesenen Projekts, sonst null
  const placeOf = (p: Project, withGraph = false) => {
    const loc = s.fileRoots.find((r) => r.id === `root:${p.id}`)?.storage;
    if ((p.graph && !withGraph) || !mineBase(p) || !loc || loc.kind !== base.kind || loc.url.toLowerCase() !== base.url.toLowerCase()) return null;
    const full = loc.path.split("/").filter(Boolean).join("/").toLowerCase();
    if (parent && !full.startsWith(`${parent}/`)) return null;
    return parent ? full.slice(parent.length + 1) : full;
  };
  // schon bekannte Projekte je Ordner (auch in der App angelegte mit eigener ID): nie ein zweites für denselben Ordner
  // (Windows-Kurzcheck 0.1.15: neues Projekt stand nach dem nächsten Einlesen doppelt in der Projektleiste)
  const byPlace = new Map<string, ID>();
  for (const p of s.projects) {
    const rel = placeOf(p, true);
    if (rel !== null && (!p.archived || p.vanishedAt) && !byPlace.has(rel)) byPlace.set(rel, p.id);
  }
  // Ordner-ID → Projekt (lokal umbenannt/verschoben folgen); nur, wenn der alte Ort jetzt fehlt
  const here = new Set(split.projects.map(({ node, path }) => [...path, node.name].join("/").toLowerCase()));
  const byDir = new Map<string, Project>();
  for (const p of s.projects) {
    const rel = p.localDirId ? placeOf(p, true) : null;
    if (rel !== null && !here.has(rel) && !byDir.has(p.localDirId!)) byDir.set(p.localDirId!, p);
  }
  let added = 0;
  const paths = new Set<string>();
  for (const { node, parentId, path } of split.projects) {
    const rel = [...path, node.name].join("/");
    paths.add(rel.toLowerCase());
    // „Nicht mehr als Projekt führen“ (domain/release-project.ts): nicht wieder aufnehmen, ein anderes eigenes Gerät
    // hat es vielleicht schon gelöst – dann auch hier (nur lokal)
    if (isReleased(s, [placeKey(existingChild(base, rel))])) {
      const gone = s.projects.filter((p) => placeOf(p, true) === rel.toLowerCase()).map((p) => p.id);
      if (gone.length) detachProjects(s, gone);
      continue;
    }
    const p = prev.get(node.name);
    if (p?.ignored && !path.length) {
      candidates.push({ ...p, storage: childStorage(base, node.name) });
      continue;
    }
    const moved = !byPlace.has(rel.toLowerCase()) && node.fileId ? byDir.get(node.fileId) : undefined;
    if (moved) {
      // im Explorer umbenannt/verschoben: gleiches Projekt (ID, Aufgaben, Zuordnungen), neuer Ort, Bezeichnung = Ordnername
      byDir.delete(node.fileId!);
      setRootStorage(s, `root:${moved.id}`, existingChild(base, rel));
      const root = s.fileRoots.find((r) => r.id === `root:${moved.id}`);
      if (root) {
        root.label = node.name;
        // ein fest gewählter Pfad zeigte auf den alten Ort
        delete root.localPaths;
      }
      moved.name = node.name;
      byPlace.set(rel.toLowerCase(), moved.id);
      folderBack(s, moved);
    }
    const projectId = byPlace.get(rel.toLowerCase()) ?? localFolderProjectId(base, rel);
    if (!known.has(projectId)) {
      const adopted = adoptMainFolder(s, base, { projectId, name: node.name, modifiedAt: node.modifiedAt ?? now.toISOString() }, now);
      if (baseId) adopted.baseId = baseId;
      known.add(projectId);
      added += 1;
    }
    const project = s.projects.find((x) => x.id === projectId)!;
    if (node.fileId && project.localDirId !== node.fileId) project.localDirId = node.fileId;
    const groupId = parentId ? groupIds.get(parentId) : undefined;
    if (groupId) project.groupId = groupId;
    else delete project.groupId;
    const root = s.fileRoots.find((r) => r.id === `root:${projectId}`);
    if (root && path.length) root.storage = existingChild(base, rel);
  }
  if (!baseId) s.folderCandidates = candidates;
  dropAsleepElsewhere(s, (p) => !mineBase(p) || placeOf(p) !== null);
  // Ordner fehlt, Hauptablage aber gelesen: auch in der App angelegte Projekte („Als Projekt“, „Neues Projekt“) –
  // bis 0.1.20 blieben sie still stehen. Nie, wenn auf einmal viele fehlen (eher nicht erreichbar), nie frisch angelegte
  // nur Projekte auf Projektebene (ein „Als Projekt“ tiefer in der Ablage steht nie in `paths`)
  const atLevel = (p: Project) => ((rel) => rel !== null && rel.split("/").length === depth + 1)(placeOf(p));
  const mine = s.projects.filter((p) => !p.archived && atLevel(p));
  const gone = mine.filter((p) => !paths.has(placeOf(p)!) && (p.folderOnly || !justCreated(p, now)));
  if (!looksUnreachable(mine.length, gone.length)) folderVanished(s, gone.map((p) => p.id), now);
  // Ordner wieder da (Papierkorb, zurückverschoben): deshalb archiviertes Projekt wieder aktiv
  for (const p of s.projects) if (p.vanishedAt && placeOf(p) !== null && paths.has(placeOf(p)!)) folderBack(s, p);
  // auf einem anderen eigenen Gerät mit „Projekt löschen…“ gelöscht: nicht ins Archiv, sondern lösen
  dropOwnDeleted(s, detachProjects);
  return added;
}

/** Lokaler Pfad eines Netzlaufwerk-/lokalen Ablageorts */
export const localPathOfStorage = (loc: StorageLocation) => [loc.url.replace(/[\\/]+$/, ""), ...loc.path.split("/").filter(Boolean)].join(loc.url.includes("\\") ? "\\" : "/");
