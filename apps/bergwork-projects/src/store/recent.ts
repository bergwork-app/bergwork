// Zuletzt benutzt: besuchte bzw. gewählte Projekte und geöffnete Dateien (Rückmeldung 22.11.2026, Nice-to-have Punkt 10
// und die gemeinsame Projektwahl). Folgt dem Konto (domain/account-prefs.ts, wie die Ansichten je PC/Handy).
// Eine Liste für alles, was ein Projekt wählt: Strg K ohne Eingabe, „Zuletzt“ in der Projektwahl, Zuordnen am Handy.
// Geschrieben wird nur, wenn sich der Anfang der Liste ändert (kein Abgleich bei jedem Klick im selben Projekt).

import type { FileNode, ID, Scope, State } from "../domain/types";
import { accountPrefs } from "../domain/account-prefs";

const PROJECTS = "recent.projects";
/** frühere Liste der Mail-Zuordnung am Handy (features/mail/ProjectSheet.tsx bis 0.1.17) */
const LEGACY_MAIL = "mail.recentProjects";
const FILES = "recent.files";
const KEEP = 12;

export function recentProjectIds(): ID[] {
  const own = accountPrefs().get(PROJECTS) as ID[] | undefined;
  if (own?.length) return own;
  return (accountPrefs().get(LEGACY_MAIL) as ID[] | undefined) ?? [];
}

/** Projekt besucht oder als Ziel gewählt: an den Anfang */
export function noteProjectUse(id: ID): void {
  const now = recentProjectIds();
  if (now[0] === id) return;
  accountPrefs().set(PROJECTS, [id, ...now.filter((x) => x !== id)].slice(0, KEEP));
}

export interface RecentFile {
  id: ID;
  name: string;
  rootId: ID;
  /** Pfad in der Ablage mit „/“ (Datei-Index: Knoten nach einem Neustart wiederfinden) */
  rel?: string;
  projectId?: ID;
  scope?: Scope;
}

export function recentFiles(): RecentFile[] {
  return (accountPrefs().get(FILES) as RecentFile[] | undefined) ?? [];
}

/** Datei geöffnet (Doppelklick, Enter, Leertaste, Strg K) */
export function noteFileOpen(s: State, node: FileNode): void {
  if (node.kind !== "file" || node.id.startsWith("@")) return;
  const now = recentFiles();
  if (now[0]?.id === node.id) return;
  const root = s.fileRoots.find((r) => r.id === node.rootId);
  const byId = new Map(s.files.map((f) => [f.id, f] as const));
  const names: string[] = [node.name];
  for (let p = node.parentId ? byId.get(node.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) names.unshift(p.name);
  const entry: RecentFile = {
    id: node.id,
    name: node.name,
    rootId: node.rootId,
    rel: names.join("/"),
    projectId: root?.kind === "project" ? root.projectId : undefined,
    scope: root?.kind === "project" ? undefined : root?.kind === "company" ? "company" : "personal",
  };
  accountPrefs().set(FILES, [entry, ...now.filter((x) => x.id !== node.id)].slice(0, KEEP));
}
