// Ablegen auf ein Projekt (Seitenleiste): Zielordner vorschlagen, Ordnerauswahl aufbereiten, Namenskonflikte erkennen.

import type { ID, MailMessage, State } from "./types";
import { childrenOf, nodeById, projectRootId, type Target } from "./files";
import { roleFolderId } from "./folder-roles";
import { attachmentFolder, plainFolderName } from "./mail";
import { rolePattern } from "./workspace";

/**
 * Muster des Eingangsordners (Unternehmenseinstellung, Vorgabe `*Eingang*`): wohin Dateien, Anhänge und Downloads
 * beim Ablegen auf ein Projekt kommen. Rückmeldung 23.11.2026: keine Projektvariable, ein Platzhalter ist besser.
 */
export const inboxPatternOf = (s: State): string => rolePattern(s, "incoming");

/** Vorhandener Eingangsordner eines Projekts nach dem Muster (ändert nichts); null = keiner passt */
export const inboxFolderId = (s: State, projectId: ID): ID | null => roleFolderId(s, projectId, "incoming");

/** Name(n), unter dem `ensureDropTarget` den fehlenden Eingangsordner anlegen würde, z. B. „Eingang“ */
export const newInboxName = (s: State): string => inboxPatternOf(s).split("/").map(plainFolderName).join(" › ");

/** Ordner für eingehende Dateien: passend zum Muster, sonst die Wurzel */
export function defaultDropFolder(s: State, rootId: ID): ID | null {
  const project = s.projects.find((p) => projectRootId(p.id) === rootId);
  return project ? inboxFolderId(s, project.id) : null;
}

export function projectDropTarget(s: State, projectId: ID): Target | null {
  const rootId = projectRootId(projectId);
  if (!s.fileRoots.some((r) => r.id === rootId)) return null;
  return { rootId, parentId: defaultDropFolder(s, rootId) };
}

/**
 * Wie `projectDropTarget`, legt aber den Eingangsordner an, wenn keiner passt (`*Eingang*` → „Eingang“) – über
 * denselben Auflöser wie die Automation „Mailanhänge ablegen“ (domain/mail.ts `attachmentFolder`). Im Entwurf aufrufen.
 */
export function ensureDropTarget(s: State, projectId: ID): Target | null {
  const target = projectDropTarget(s, projectId);
  if (!target || target.parentId) return target;
  const none = { id: "", direction: "in", from: { name: "", email: "" }, to: [], date: new Date().toISOString(), subject: "" } as unknown as MailMessage;
  return { ...target, parentId: attachmentFolder(s, projectId, none, { enabled: true, path: inboxPatternOf(s), skipInlineImages: true }) ?? null };
}

export interface FolderOption {
  id: ID | null;
  name: string;
  depth: number;
  /** hat Unterordner */
  parent: boolean;
}

/** Ordner der Ablage als eingerückte Liste (Wurzel zuerst), bis `maxDepth` Ebenen, natürlich sortiert */
export function folderOptions(s: State, rootId: ID, rootName: string, maxDepth = 3, exclude: Set<ID> = new Set()): FolderOption[] {
  const out: FolderOption[] = [];
  const kids = (parentId: ID | null) =>
    childrenOf(s, rootId, parentId)
      .filter((f) => f.kind === "folder" && !exclude.has(f.id))
      .sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true, sensitivity: "base" }));
  out.push({ id: null, name: rootName, depth: 0, parent: kids(null).length > 0 });
  const walk = (parentId: ID | null, depth: number) => {
    if (depth > maxDepth) return;
    for (const f of kids(parentId)) {
      const sub = kids(f.id);
      out.push({ id: f.id, name: f.name, depth, parent: sub.length > 0 });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 1);
  return out;
}

/** Namen, die im Ziel schon existieren (ohne Groß-/Kleinschreibung) */
export function clashingNames(s: State, target: Target, names: string[]): string[] {
  const existing = new Set(childrenOf(s, target.rootId, target.parentId).map((f) => f.name.toLowerCase()));
  return [...new Set(names)].filter((n) => existing.has(n.toLowerCase()));
}

/** Pfad des Ziels zur Anzeige, z. B. „Projekt › Eingang“ */
export function targetLabel(s: State, target: Target, rootName: string): string {
  const parts: string[] = [];
  let node = nodeById(s, target.parentId);
  const seen = new Set<ID>();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    parts.unshift(node.name);
    node = nodeById(s, node.parentId);
  }
  return [rootName, ...parts].join(" › ");
}
