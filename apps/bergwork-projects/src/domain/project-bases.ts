// Projekt-Überordner (Rückmeldung 20.11.2026): die Firmen-Hauptablage (für alle, einrichtung.json) und beliebig viele
// persönliche Überordner je Person (einstellungen.json). Eine Logik für alle: jeder Unterordner (bzw. N Ebenen tiefer)
// ist ein Projekt, Bezeichnung = Ordnername, Projekt-ID aus der Ordner-ID, Ebenen darüber sind Gruppen. Die Firmen-
// Hauptablage ist nur der Sonderfall „für alle“. Persönliche Projekte stehen nur im Zustand der Person, die den
// Überordner hinzugefügt hat.

import type { ID, PersonalProjectFolder, Project, State, StorageLocation } from "./types";
import { projectDepth, MAX_PROJECT_DEPTH } from "./project-depth";
import { stableId } from "./folder-projects";
import { sameUrl } from "./workspace";
import { projectsFolder, t as tr } from "../i18n";
import { ensurePersonalSetup } from "./personal-setup";

/** Überordner „Firmen-Hauptablage“ (Projekte ohne `baseId`) */
export const COMPANY_BASE = "base:company";

export interface ProjectBase {
  id: ID;
  /** Name der Gruppe in der Projektleiste */
  name: string;
  storage: StorageLocation;
  depth: number;
  scope: "company" | "personal";
  /** persönlich: wem er gehört */
  ownerId?: ID;
}

const clamp = (n: number | undefined) => Math.max(0, Math.min(MAX_PROJECT_DEPTH, Math.floor(Number(n) || 0)));

/** Name eines Überordners: wie der Ordner (letzter Pfadteil), sonst Bibliothek bzw. Site */
export const folderNameOf = (storage: StorageLocation): string =>
  storage.path.split("/").filter(Boolean).pop() ||
  (storage.kind === "network" ? storage.url.split(/[\\/]+/).filter(Boolean).pop() : undefined) ||
  storage.library ||
  storage.site ||
  projectsFolder();

/**
 * Alle Überordner, die für mich gelten: Firma zuerst, dann meine persönlichen in ihrer Reihenfolge. Auch der der Firma
 * heißt wie sein Ordner (z. B. „Projekte“) – der Firmenname steht schon in der Bereichszeile darüber (Abnahme 0.1.15).
 */
export function projectBases(s: State): ProjectBase[] {
  const out: ProjectBase[] = [];
  if (s.setup?.projectsStorage) out.push({ id: COMPANY_BASE, name: folderNameOf(s.setup.projectsStorage), storage: s.setup.projectsStorage, depth: projectDepth(s), scope: "company" });
  for (const f of s.personalSetup?.[s.me]?.projectFolders ?? []) out.push({ id: f.id, name: f.name, storage: f.storage, depth: clamp(f.depth), scope: "personal", ownerId: s.me });
  return out;
}

/** Überordner eines Projekts bzw. einer Gruppe */
export const baseIdOf = (x: { baseId?: ID }) => x.baseId ?? COMPANY_BASE;
export const baseOf = (s: State, x: { baseId?: ID }) => projectBases(s).find((b) => b.id === baseIdOf(x));

/** Projekte eines Überordners (ohne archivierte) */
export function projectsOfBase(s: State, baseId: ID): Project[] {
  return s.projects.filter((p) => !p.archived && baseIdOf(p) === baseId);
}

const inside = (inner: StorageLocation, outer: StorageLocation) => {
  if (inner.kind !== outer.kind || !sameUrl(inner.url, outer.url)) return false;
  const a = inner.path.toLowerCase().split("/").filter(Boolean).join("/");
  const b = outer.path.toLowerCase().split("/").filter(Boolean).join("/");
  return !b || a === b || a.startsWith(`${b}/`);
};

/**
 * Taugt dieser Ordner als weiterer Überordner? Nicht doppelt und nicht in bzw. über einem anderen Überordner (sonst
 * wären dieselben Ordner zweimal Projekt). null = in Ordnung.
 */
export function projectFolderProblem(s: State, storage: StorageLocation, exceptId?: ID): string | null {
  for (const b of projectBases(s)) {
    if (b.id === exceptId) continue;
    if (inside(storage, b.storage) || inside(b.storage, storage)) return tr("projectFolders.overlaps", { name: b.name });
  }
  return null;
}

/** Persönlichen Überordner hinzufügen; liefert ID oder den Grund, warum nicht */
export function addProjectFolder(s: State, input: { name?: string; storage: StorageLocation; depth?: number }): { id: ID } | { problem: string } {
  const problem = projectFolderProblem(s, input.storage);
  if (problem) return { problem };
  const name = (input.name ?? "").trim() || folderNameOf(input.storage);
  const id = stableId("pb", `${input.storage.url}|${input.storage.path}`.toLowerCase());
  const own = ensurePersonalSetup(s);
  const folder: PersonalProjectFolder = { id, name, storage: input.storage, ...(clamp(input.depth) ? { depth: clamp(input.depth) } : {}) };
  own.projectFolders = [...(own.projectFolders ?? []), folder];
  return { id };
}

/** Name (Gruppe in der Projektleiste) oder Tiefe eines persönlichen Überordners ändern */
export function updateProjectFolder(s: State, id: ID, patch: { name?: string; depth?: number }): string | null {
  const f = s.personalSetup?.[s.me]?.projectFolders?.find((x) => x.id === id);
  if (!f) return tr("tasks.notFound");
  if (patch.name !== undefined) {
    if (!patch.name.trim()) return tr("bez.missing");
    f.name = patch.name.trim();
  }
  if (patch.depth !== undefined) {
    const d = clamp(patch.depth);
    if (d) f.depth = d;
    else delete f.depth;
  }
  return null;
}

/** Reihenfolge der persönlichen Überordner (−1 nach oben, +1 nach unten) */
export function moveProjectFolder(s: State, id: ID, dir: -1 | 1) {
  const list = s.personalSetup?.[s.me]?.projectFolders;
  const i = list?.findIndex((x) => x.id === id) ?? -1;
  const j = i + dir;
  if (!list || i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j]!, list[i]!];
}

/** Persönlichen Überordner entfernen (nur die Einstellung; die Projekte löst `detachBaseProjects`) */
export function removeProjectFolder(s: State, id: ID) {
  const own = s.personalSetup?.[s.me];
  if (own?.projectFolders) own.projectFolders = own.projectFolders.filter((x) => x.id !== id).length ? own.projectFolders.filter((x) => x.id !== id) : undefined;
}

/**
 * Projekte eines entfernten Überordners aus der App lösen – NUR lokal (`applyExternal`, ohne Abgleich): Ordner,
 * projekt.json, Pläne und Aufgaben in Microsoft 365 bleiben unangetastet. Liefert die Zahl gelöster Projekte.
 */
export function detachBaseProjects(s: State, baseId: ID): number {
  const ids = new Set(s.projects.filter((p) => baseIdOf(p) === baseId).map((p) => p.id));
  if (!ids.size && !s.projectGroups?.some((g) => baseIdOf(g) === baseId)) return 0;
  const roots = new Set(s.fileRoots.filter((r) => r.projectId && ids.has(r.projectId)).map((r) => r.id));
  s.projects = s.projects.filter((p) => !ids.has(p.id));
  s.fileRoots = s.fileRoots.filter((r) => !roots.has(r.id));
  s.files = s.files.filter((f) => !roots.has(f.rootId));
  s.buckets = s.buckets.filter((b) => !ids.has(b.projectId));
  s.tasks = s.tasks.filter((t) => !t.projectId || !ids.has(t.projectId));
  s.projectGroups = s.projectGroups?.filter((g) => baseIdOf(g) !== baseId);
  if (!s.projectGroups?.length) delete s.projectGroups;
  return ids.size;
}

/**
 * Wer sieht einen persönlichen Überordner noch? (Freigaben des Ordners, beim Abgleich gelesen.) Leer = nur ich.
 * Ehrlich anzeigen statt „privat“ zu versprechen.
 */
export function sharedWithOf(s: State, baseId: ID): string[] {
  return s.graph?.baseShares?.[baseId] ?? [];
}
