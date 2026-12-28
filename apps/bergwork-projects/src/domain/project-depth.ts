// Projekte liegen N Ebenen unter der Hauptablage (Rückmeldung 20.11.2026: liegen Projekte mehrere Stufen tief, sind die
// Stufen darüber nur Gruppen in der linken Leiste). Die Ordner darüber sind Gruppen der
// Projektleiste, keine Projekte. Quelle der Wahrheit ist die Ordnerstruktur: Gruppen werden bei jedem Abgleich aus den
// echten Ordnern gelesen (Name = Ordnername, ID aus Ordner-ID bzw. Pfad); gespeichert wird nur die Tiefe
// (`setup.projectDepth`, einrichtung.json). Verschieben/Umbenennen wirkt in beide Richtungen (Explorer ↔ App).

import type { ID, Project, ProjectGroup, State, StorageLocation } from "./types";
import { defaultSetup } from "./workspace";
import { bezeichnungProblem, sanitizeName } from "./naming";
import { existingChild, stableId } from "./folder-projects";
import { t as tr } from "../i18n";

export const MAX_PROJECT_DEPTH = 3;

const clamp = (n: number | undefined) => Math.max(0, Math.min(MAX_PROJECT_DEPTH, Math.floor(Number(n) || 0)));

/** Eingestellte Tiefe (0 = Projekte direkt in der Hauptablage) */
export const projectDepth = (s: Pick<State, "setup">) => clamp(s.setup?.projectDepth);

/** Tiefe ändern (Einrichtung/Unternehmenseinstellungen); beim nächsten Abgleich ordnen sich Projekte und Gruppen neu */
export function setProjectDepth(s: State, depth: number) {
  s.setup ??= defaultSetup(s);
  const d = clamp(depth);
  if (d) s.setup.projectDepth = d;
  else delete s.setup.projectDepth;
}

// ---------------------------------------------------------------- Ordnerbaum (Vorschau, Vorschlag)

/** Ein gelesener Ordner (Microsoft 365 oder lokal); `children` fehlt = nicht gelesen */
export interface FolderNode {
  /** Graph-ID bzw. Name (lokal) */
  id: string;
  name: string;
  children?: FolderNode[];
  /** enthält Dateien (nicht nur Ordner) */
  hasFiles?: boolean;
  modifiedAt?: string;
  webUrl?: string;
  /** lokal/im Netz: feste Ordner-ID (Rust `fsops::dir_id`), übersteht Umbenennen und Verschieben im Explorer */
  fileId?: string;
}

export interface DepthSplit {
  /** Gruppen mit Pfad (Ordnernamen ab Hauptablage, inkl. eigenem Namen) */
  groups: { node: FolderNode; parentId: string | null; path: string[] }[];
  /** Projektordner mit dem Pfad ihrer Gruppen (ohne eigenen Namen) */
  projects: { node: FolderNode; parentId: string | null; path: string[] }[];
}

const byName = (a: FolderNode, b: FolderNode) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Unterordner der Hauptablage bei Tiefe `depth` in Gruppen und Projekte aufteilen (für Abgleich und Live-Vorschau) */
export function splitByDepth(nodes: FolderNode[], depth: number): DepthSplit {
  const out: DepthSplit = { groups: [], projects: [] };
  const walk = (list: FolderNode[], level: number, parentId: string | null, path: string[]) => {
    for (const node of list) {
      if (node.name.startsWith(".")) continue;
      if (level >= depth) out.projects.push({ node, parentId, path });
      else {
        out.groups.push({ node, parentId, path: [...path, node.name] });
        walk(node.children ?? [], level + 1, node.id, [...path, node.name]);
      }
    }
  };
  walk(nodes, 0, null, []);
  return out;
}

/**
 * Vorschlag für die Tiefe aus der echten Struktur (Grundsatz 7: nur Vorschlag, die Wahl hat der Mensch). Eine Ebene
 * tiefer, wenn (a) fast alle Ordner der Ebene nur Unterordner haben und (b) diese Unterordner unterschiedlich heißen –
 * gleiche Namen in jedem Ordner (Vorlagenstruktur wie „Eingang“, „Ausgang“) sind die Struktur IN Projekten.
 * Liefert Tiefe und einen Beispielpfad (erste Gruppe › … › erstes Projekt).
 */
export function suggestDepth(nodes: FolderNode[]): { depth: number; example?: string[] } {
  let level = 0;
  let current = nodes.filter((n) => !n.name.startsWith("."));
  while (level < MAX_PROJECT_DEPTH && current.length) {
    const withSub = current.filter((n) => (n.children?.length ?? 0) > 0 && !n.hasFiles);
    if (withSub.length < Math.max(1, Math.ceil(current.length * 0.8))) break;
    const next = withSub.flatMap((n) => n.children!);
    const distinct = new Set(next.map((c) => c.name.trim().toLowerCase())).size;
    if (next.length < 2 || distinct / next.length < 0.8) break;
    level += 1;
    current = next;
  }
  if (!level) return { depth: 0 };
  // Beispielpfad: erste Gruppe › … › erstes Projekt
  const example: string[] = [];
  let list = nodes;
  for (let i = 0; i <= level && list.length; i += 1) {
    const first = [...list].filter((n) => !n.name.startsWith(".") && (i === level || n.children?.length)).sort(byName)[0];
    if (!first) break;
    example.push(first.name);
    list = first.children ?? [];
  }
  return { depth: level, example };
}

// ---------------------------------------------------------------- Zustand

/** Gruppen-ID: aus der Graph-Ordner-ID (alle Geräte gleich) bzw. aus Ablage + Pfad (lokal) */
export const groupIdOf = (base: StorageLocation, path: string[], graphId?: string) =>
  graphId ? stableId("pg", graphId) : stableId("gl", `${base.url}|${existingChild(base, path.join("/")).path}`.toLowerCase());

/**
 * Gelesene Gruppen übernehmen (Abgleich bzw. lokales Lesen). Eine eigene, noch nicht übertragene Änderung (`keep`)
 * bleibt stehen. Liefert die Zuordnung Ordner-ID der Gruppe → Gruppen-ID.
 */
export function applyGroups(s: State, base: StorageLocation, split: DepthSplit, keep: (id: ID) => boolean = () => false, drive?: { driveId: string }, baseId?: ID): Map<string, ID> {
  const ids = new Map<string, ID>();
  // nur die Gruppen dieses Überordners ersetzen (Firma: ohne baseId), die der anderen bleiben
  const mine = (g: ProjectGroup) => (g.baseId ?? undefined) === (baseId ?? undefined);
  const others = (s.projectGroups ?? []).filter((g) => !mine(g));
  const prev = new Map((s.projectGroups ?? []).filter(mine).map((g) => [g.id, g]));
  const next: ProjectGroup[] = [];
  // Reihenfolge wie im Explorer: je Elternordner nach Name (natürlich)
  const rank = new Map([...split.groups].sort((a, b) => byName(a.node, b.node)).map((x, i) => [x.node.id, i]));
  split.groups.forEach(({ node, parentId, path }) => {
    const order = rank.get(node.id) ?? 0;
    const id = groupIdOf(base, path, drive ? node.id : undefined);
    ids.set(node.id, id);
    const old = prev.get(id);
    if (old && keep(id)) {
      next.push(old);
      return;
    }
    next.push({
      id,
      name: node.name,
      parentId: parentId ? ids.get(parentId) ?? null : null,
      order,
      storage: existingChild(base, path.join("/")),
      ...(drive ? { graph: { id: node.id, webUrl: node.webUrl, extra: { driveId: drive.driveId } } } : {}),
      ...(baseId ? { baseId } : {}),
    });
  });
  // Gruppen mit eigener ausstehender Änderung, die (noch) nicht gelesen wurden, behalten
  for (const g of prev.values()) if (keep(g.id) && !next.some((x) => x.id === g.id)) next.push(g);
  const all = [...others, ...next];
  s.projectGroups = all.length ? all : undefined;
  return ids;
}

/** Pfad einer Gruppe als Namen („2025 › Bauleitplanung“) */
export function groupPath(s: Pick<State, "projectGroups">, groupId: ID | undefined): string[] {
  const out: string[] = [];
  for (let g = s.projectGroups?.find((x) => x.id === groupId); g; g = s.projectGroups?.find((x) => x.id === g!.parentId)) out.unshift(g.name);
  return out;
}

/** Tiefe eines Überordners (fehlt = Firmen-Hauptablage, sonst persönlicher Überordner) */
export function depthOfBase(s: State, baseId?: ID): number {
  if (!baseId) return projectDepth(s);
  return clamp(s.personalSetup?.[s.me]?.projectFolders?.find((f) => f.id === baseId)?.depth);
}

/** Gruppen, in die ein Projekt verschoben werden kann: unterste Ebene (direkt über den Projekten), je Überordner */
export function leafGroups(s: State, baseId?: ID): ProjectGroup[] {
  const level = (g: ProjectGroup) => groupPath(s, g.id).length;
  return (s.projectGroups ?? []).filter((g) => (g.baseId ?? undefined) === (baseId ?? undefined) && level(g) === depthOfBase(s, g.baseId));
}

/**
 * Projekt in eine andere Gruppe verschieben (= Projektordner verschieben, beim Abgleich `project.move`). Ablage-Pfad
 * zieht sofort mit. Lokal/Netzlaufwerk kann berg:work keinen Ordner verschieben → Hinweis. Liefert Grund oder null.
 */
export function moveProjectToGroup(s: State, projectId: ID, groupId: ID): string | null {
  const p = s.projects.find((x) => x.id === projectId);
  const g = s.projectGroups?.find((x) => x.id === groupId);
  if (!p || !g) return tr("tasks.notFound");
  if (p.groupId === groupId) return null;
  // nur innerhalb desselben Überordners (Firma ↔ persönlich wäre ein Umzug in eine andere Ablage)
  if ((p.baseId ?? undefined) !== (g.baseId ?? undefined)) return tr("groups.otherBase");
  if (!leafGroups(s, g.baseId).some((x) => x.id === groupId)) return tr("groups.notLeaf");
  if (g.storage.kind === "network") return tr("groups.moveInExplorer");
  const root = s.fileRoots.find((r) => r.projectId === projectId && r.kind === "project" && !r.linked);
  const name = root?.storage?.path.split("/").filter(Boolean).pop() ?? sanitizeName("folder", p.name);
  const siblings = s.projects.filter((x) => x.id !== projectId && x.groupId === groupId).map((x) => x.name);
  if (siblings.some((x) => x.toLowerCase() === p.name.toLowerCase())) return tr("bez.exists");
  p.groupId = groupId;
  if (root?.storage) root.storage = { ...root.storage, path: [g.storage.path, name].filter(Boolean).join("/") };
  return null;
}

/**
 * Gruppe umbenennen (= Gruppenordner umbenennen, beim Abgleich `group.rename`); Pfade der Projekte darin ziehen mit.
 * Liefert Grund oder null.
 */
export function renameGroup(s: State, groupId: ID, next: string): string | null {
  const g = s.projectGroups?.find((x) => x.id === groupId);
  if (!g) return tr("tasks.notFound");
  const name = next.trim().replace(/\s+/g, " ");
  if (name === g.name) return null;
  const siblings = (s.projectGroups ?? []).filter((x) => x.id !== groupId && x.parentId === g.parentId).map((x) => x.name);
  const problem = bezeichnungProblem(name, siblings);
  if (problem) return problem;
  if (g.storage.kind === "network") return tr("groups.renameInExplorer");
  const oldPath = g.storage.path;
  const parts = oldPath.split("/").filter(Boolean);
  parts[parts.length - 1] = name;
  const newPath = parts.join("/");
  const rebase = (loc: StorageLocation): StorageLocation => (loc.url === g.storage.url && (loc.path === oldPath || loc.path.startsWith(`${oldPath}/`)) ? { ...loc, path: newPath + loc.path.slice(oldPath.length) } : loc);
  for (const x of s.projectGroups ?? []) x.storage = rebase(x.storage);
  for (const r of s.fileRoots) if (r.storage && r.kind === "project") r.storage = rebase(r.storage);
  g.name = name;
  return null;
}

/** Projekte einer Gruppe (nicht archiviert) – für die Projektleiste */
export function projectsInGroup(s: State, groupId: ID | null): Project[] {
  return s.projects.filter((p) => !p.archived && (p.groupId ?? null) === groupId);
}
