// Ort → Kontext (Rückmeldung 20.11.2026: nach dem Einfügen eines Pfads in die Adresszeile soll links das passende
// Projekt mitwandern). EINE Funktion für alle Wege, auf denen
// ein Ort in die App kommt – Adresszeile, Einfügen, Ziehen, Rückweg aus dem Explorer, Links aus Mail/Chat:
// lokaler Pfad (Sync-Ordner, Netzlaufwerk), SharePoint-/OneDrive-Adresse, App-Pfad („Projekte\…“). Ergebnis:
// Überordner, Gruppen, Projekt, Ordner/Datei im Projekt – oder ehrlich „kein Projekt“.
//
// Prinzip: Jeder bekannte Ort (Projektordner, Gruppen, Überordner, übrige Ablagen) hat Präfixe (Web-Adresse,
// lokaler Pfad je Gerät, App-Pfad). Der LÄNGSTE passende Präfix gewinnt – so landet „…\Gruppe\Projekt\Unterordner“ im
// Projekt und nicht in der Gruppe „2025“, egal wie viele Ebenen und Überordner es gibt. Der Rest wird im Projekt Ordner
// für Ordner gesucht; was fehlt, wird gemeldet statt geraten. Freigabelinks („…/:f:/s/…“) brauchen Microsoft Graph
// (`graph/locate-link.ts`), alles andere geht ohne Netz.

import type { FileNode, FileRoot, ID, State, StorageLocation } from "./types";
import { childrenOf, rootLabel } from "./files";
import { currentDevice, localPathOf } from "./workspace";
import { projectBases, baseIdOf } from "./project-bases";
import { localPathOfStorage } from "./storage-pick";
import { projectsFolder } from "../i18n";

export type Via = "path" | "local" | "web";

/** Navigationsziel (passt zu `navigate()` in store/nav.ts; die Domäne kennt den Store nicht) */
export interface NavTarget {
  projectId: ID | null;
  tab: "files";
  /** Ordner bzw. Datei, die der Dateien-Reiter öffnet/auswählt (null = Wurzel) */
  item: ID | null;
}

export type Located =
  /** in einem Projekt (Wurzel, Unterordner oder Datei); `missing`: nicht gefundene Ordner/Dateien am Ende */
  | { kind: "project"; projectId: ID; baseId: ID; groupIds: ID[]; rootId: ID; folderId: ID | null; fileId?: ID; missing: string[]; via: Via }
  /** im Überordner bzw. in einer Gruppe selbst – kein Projekt */
  | { kind: "container"; baseId: ID; groupIds: ID[]; missing: string[]; via: Via }
  /** in einer anderen Ablage (persönlich, Unternehmen) – kein Projekt */
  | { kind: "root"; rootId: ID; folderId: ID | null; fileId?: ID; missing: string[]; via: Via }
  /** nirgends bekannt – ggf. „Als Projekt-Überordner hinzufügen“ anbieten (`input` für die Auflösung) */
  | { kind: "outside"; input: string; via: Via }
  /** Freigabelink: erst über Microsoft Graph auflösen (`locateLink`) */
  | { kind: "shareLink"; url: string };

type Target = { kind: "project"; projectId: ID; rootId: ID } | { kind: "group"; groupId: ID; baseId: ID } | { kind: "base"; baseId: ID } | { kind: "root"; rootId: ID };
interface Place {
  prefix: string[];
  target: Target;
}

const segs = (text: string) => text.split(/[\\/›]+/).map((x) => x.trim()).filter(Boolean);
const key = (x: string) => x.normalize("NFC").toLowerCase();

/** Web-Adresse → Segmente (ohne Schema; SharePoint-Ansichten „…/Forms/AllItems.aspx?id=/sites/…“ → id) */
export function webSegments(raw: string): string[] | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const id = u.searchParams.get("id");
  let path = id && id.startsWith("/") ? id : u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* unverändert */
  }
  if (!id) path = path.replace(/\/Forms\/[^/]+\.aspx$/i, "").replace(/\/[^/]+\.aspx$/i, "");
  return [u.host, ...segs(path)];
}

/** Freigabelink („…sharepoint.com/:f:/s/…“, „1drv.ms/…“)? */
export const isShareLink = (raw: string) => /^https?:\/\/[^/]+\/:[a-z]:\//i.test(raw.trim()) || /^https?:\/\/1drv\.ms\//i.test(raw.trim());

const isLocalPath = (raw: string) => /^[a-z]:[\\/]/i.test(raw) || raw.startsWith("\\\\") || raw.startsWith("//") || (raw.startsWith("/") && !raw.startsWith("//"));

const webOf = (loc: StorageLocation) => (loc.kind === "network" ? null : webSegments([loc.url.replace(/\/+$/, ""), ...loc.path.split("/").filter(Boolean)].join("/")));

/** Alle bekannten Orte mit ihren Präfixen für einen Weg (Web, lokal auf diesem Gerät, App-Pfad) */
function places(s: State, via: Via, deviceId?: ID): Place[] {
  const out: Place[] = [];
  const add = (prefix: string[] | null | undefined, target: Target) => prefix?.length && out.push({ prefix: prefix.map(key), target });
  const local = (loc: StorageLocation | undefined) => (loc?.kind === "network" ? segs(localPathOfStorage(loc)) : null);
  const bases = projectBases(s);
  for (const b of bases) {
    if (via === "web") add(webOf(b.storage), { kind: "base", baseId: b.id });
    if (via === "local") add(local(b.storage), { kind: "base", baseId: b.id });
    if (via === "path") add([b.name], { kind: "base", baseId: b.id });
  }
  for (const g of s.projectGroups ?? []) {
    const t: Target = { kind: "group", groupId: g.id, baseId: baseIdOf(g) };
    if (via === "web") {
      add(webOf(g.storage), t);
      if (g.graph?.webUrl) add(webSegments(g.graph.webUrl), t);
    }
    if (via === "local") add(local(g.storage), t);
  }
  for (const r of s.fileRoots) {
    const p = r.projectId ? s.projects.find((x) => x.id === r.projectId) : undefined;
    if (r.projectId && (!p || r.linked)) continue;
    const t: Target = p ? { kind: "project", projectId: p.id, rootId: r.id } : { kind: "root", rootId: r.id };
    if (via === "web") {
      if (r.storage) add(webOf(r.storage), t);
      if (r.graph?.webUrl) add(webSegments(r.graph.webUrl), t);
    }
    if (via === "local") {
      add(local(r.storage), t);
      const here = deviceId ? localPathOf(s, r.id, deviceId) : null;
      if (here) add(segs(here.path), t);
      for (const path of Object.values(r.localPaths ?? {})) add(segs(path), t);
    }
    if (via === "path") add([rootLabel(s, r)], t);
  }
  return out;
}

function longest(list: Place[], parts: string[]): { place: Place; rest: string[] } | null {
  const want = parts.map(key);
  let best: Place | null = null;
  for (const p of list) {
    if (p.prefix.length > want.length || (best && p.prefix.length <= best.prefix.length)) continue;
    if (p.prefix.every((x, i) => x === want[i])) best = p;
  }
  return best ? { place: best, rest: parts.slice(best.prefix.length) } : null;
}

/** Rest-Segmente in einer Ablage-Wurzel Ordner für Ordner suchen (Groß-/Kleinschreibung egal); Fehlendes melden */
function walk(s: State, rootId: ID, rest: string[]): { folderId: ID | null; fileId?: ID; missing: string[] } {
  let folderId: ID | null = null;
  for (let i = 0; i < rest.length; i += 1) {
    const hit: FileNode | undefined = childrenOf(s, rootId, folderId).find((f) => !f.trashedAt && key(f.name) === key(rest[i]!));
    if (!hit) return { folderId, missing: rest.slice(i) };
    if (hit.kind === "file") return { folderId, fileId: hit.id, missing: rest.slice(i + 1) };
    folderId = hit.id;
  }
  return { folderId, missing: [] };
}

const groupChain = (s: State, groupId: ID | undefined): ID[] => {
  const out: ID[] = [];
  for (let g = s.projectGroups?.find((x) => x.id === groupId); g; g = s.projectGroups?.find((x) => x.id === g!.parentId)) out.unshift(g.id);
  return out;
};

/**
 * Ort → Kontext. `input`: lokaler Pfad, Adresse oder App-Pfad. `deviceId` (Desktop): für Sync-Pfade dieses Geräts;
 * `currentRootId`: App-Pfad ohne bekannte erste Ebene gilt relativ zu dieser Ablage (wie bisher in der Adresszeile).
 */
export function locate(s: State, input: string, opts: { deviceId?: ID; currentRootId?: ID | null } = {}): Located | null {
  const raw = input.trim().replace(/^"(.*)"$/, "$1");
  if (!raw) return null;
  if (isShareLink(raw)) return { kind: "shareLink", url: raw };
  const via: Via = /^https?:\/\//i.test(raw) ? "web" : isLocalPath(raw) ? "local" : "path";
  let parts = via === "web" ? webSegments(raw) ?? [] : segs(raw);
  if (via === "path" && parts.length && key(parts[0]!) === key(projectsFolder())) parts = parts.slice(1);
  const deviceId = opts.deviceId ?? currentDevice(s, false)?.id;
  const hit = longest(places(s, via, deviceId), parts);
  // App-Pfad: Projekt direkt über seine Bezeichnung („Neubau Meier\04_Planung“), sonst relativ zur aktuellen Ablage
  if (!hit && via === "path") {
    const p = s.projects.find((x) => !x.archived && key(x.name) === key(parts[0] ?? "")) ?? s.projects.find((x) => key(x.name) === key(parts[0] ?? ""));
    const r = p && s.fileRoots.find((x) => x.projectId === p.id && x.kind === "project" && !x.linked);
    if (p && r) return { kind: "project", projectId: p.id, baseId: baseIdOf(p), groupIds: groupChain(s, p.groupId), rootId: r.id, ...walk(s, r.id, parts.slice(1)), via };
    const cur = opts.currentRootId ? s.fileRoots.find((x) => x.id === opts.currentRootId) : undefined;
    if (cur) return located(s, cur.projectId ? { kind: "project", projectId: cur.projectId, rootId: cur.id } : { kind: "root", rootId: cur.id }, parts, via);
    return parts.length ? { kind: "outside", input: raw, via } : null;
  }
  if (!hit) return { kind: "outside", input: raw, via };
  // App-Pfad über Überordner/Gruppen: nächste Ebenen als Gruppen- bzw. Projektnamen weitergehen
  if (via === "path" && hit.place.target.kind === "base") return descend(s, hit.place.target.baseId, null, hit.rest, via);
  return located(s, hit.place.target, hit.rest, via);
}

function located(s: State, t: Target, rest: string[], via: Via): Located {
  if (t.kind === "project") {
    const p = s.projects.find((x) => x.id === t.projectId)!;
    return { kind: "project", projectId: p.id, baseId: baseIdOf(p), groupIds: groupChain(s, p.groupId), rootId: t.rootId, ...walk(s, t.rootId, rest), via };
  }
  if (t.kind === "root") return { kind: "root", rootId: t.rootId, ...walk(s, t.rootId, rest), via };
  if (t.kind === "group") return { kind: "container", baseId: t.baseId, groupIds: groupChain(s, t.groupId), missing: rest, via };
  return { kind: "container", baseId: t.baseId, groupIds: [], missing: rest, via };
}

/** App-Pfad „<Überordner>\<Gruppe>\…\<Projekt>\…“ Ebene für Ebene über die Namen */
function descend(s: State, baseId: ID, groupId: ID | null, rest: string[], via: Via): Located {
  if (!rest.length) return { kind: "container", baseId, groupIds: groupChain(s, groupId ?? undefined), missing: [], via };
  const name = key(rest[0]!);
  const g = s.projectGroups?.find((x) => baseIdOf(x) === baseId && (x.parentId ?? null) === groupId && key(x.name) === name);
  if (g) return descend(s, baseId, g.id, rest.slice(1), via);
  const p = s.projects.find((x) => baseIdOf(x) === baseId && (x.groupId ?? null) === groupId && key(x.name) === name);
  const r = p && s.fileRoots.find((x) => x.projectId === p.id && x.kind === "project" && !x.linked);
  if (p && r) return located(s, { kind: "project", projectId: p.id, rootId: r.id }, rest.slice(1), via);
  return { kind: "container", baseId, groupIds: groupChain(s, groupId ?? undefined), missing: rest, via };
}

/**
 * Wohin navigieren und was die Projektleiste zeigt: Projekt → Projekt + Reiter Dateien + Ordner/Datei (`item`),
 * Leiste markiert das Projekt und klappt seine Überordner-/Gruppenkette auf; sonst keine Projektauswahl (ehrlich
 * „kein Projekt“), Leiste ohne Auswahl (Gruppe/Überordner höchstens aufgeklappt).
 */
export function navTargetOf(l: Located): { nav: NavTarget | null; sidebar: { projectId: ID | null; baseId: ID | null; groupIds: ID[] }; files: { rootId: ID; folderId: ID | null; fileId?: ID } | null } {
  if (l.kind === "project") return { nav: { projectId: l.projectId, tab: "files", item: l.fileId ?? l.folderId }, sidebar: { projectId: l.projectId, baseId: l.baseId, groupIds: l.groupIds }, files: { rootId: l.rootId, folderId: l.folderId, fileId: l.fileId } };
  if (l.kind === "root") return { nav: { projectId: null, tab: "files", item: l.fileId ?? l.folderId }, sidebar: { projectId: null, baseId: null, groupIds: [] }, files: { rootId: l.rootId, folderId: l.folderId, fileId: l.fileId } };
  if (l.kind === "container") return { nav: null, sidebar: { projectId: null, baseId: l.baseId, groupIds: l.groupIds }, files: null };
  return { nav: null, sidebar: { projectId: null, baseId: null, groupIds: [] }, files: null };
}

/** Ablage-Wurzel eines Kontexts (für Aufrufer, die nur die Wurzel brauchen) */
export const rootOfLocated = (s: State, l: Located): FileRoot | undefined => ("rootId" in l ? s.fileRoots.find((r) => r.id === l.rootId) : undefined);
