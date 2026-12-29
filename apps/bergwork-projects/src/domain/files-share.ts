// OneDrive/SharePoint-Funktionen, die man jeden Monat braucht: Freigeben (nur intern), Versionsverlauf.

import type { FileNode, FileVersion, ID, ShareLink, State } from "./types";
import { uid } from "./id";
import { fileWebUrl } from "./m365";
import { t } from "../i18n";
import { findIn, rawItems, where } from "./draft";

const MAX_VERSIONS = 50;

// ---------------------------------------------------------------- Freigeben

export function createShareLink(s: State, nodeId: ID, input: { scope: ShareLink["scope"]; edit: boolean; peopleIds?: ID[] }, now = new Date()): ShareLink | null {
  const node = findIn(s.files, (f) => f.id === nodeId);
  if (!node || node.trashedAt) return null;
  const people = input.scope === "people" ? (input.peopleIds ?? []).filter((id) => s.people.some((p) => p.id === id)) : undefined;
  if (input.scope === "people" && !people?.length) return null;
  // Gleiche Einstellungen → vorhandenen Link wiederverwenden (wie OneDrive)
  const same = node.shares?.find((l) => l.scope === input.scope && l.edit === input.edit && (input.scope === "org" || sameSet(l.peopleIds ?? [], people!)));
  if (same) return same;
  const link: ShareLink = { id: uid("sh"), scope: input.scope, edit: input.edit, createdAt: now.toISOString(), createdBy: s.me, ...(people ? { peopleIds: people } : {}) };
  node.shares = [...(node.shares ?? []), link];
  return link;
}

const sameSet = (a: ID[], b: ID[]) => a.length === b.length && a.every((x) => b.includes(x));

export function removeShareLink(s: State, nodeId: ID, linkId: ID) {
  const node = findIn(s.files, (f) => f.id === nodeId);
  if (!node?.shares) return;
  node.shares = node.shares.filter((l) => l.id !== linkId);
  if (!node.shares.length) delete node.shares;
}

/** Adresse des Freigabelinks (SharePoint/OneDrive) */
export function shareUrl(s: State, node: FileNode, link: ShareLink): string {
  const root = s.fileRoots.find((r) => r.id === node.rootId);
  const base = root ? fileWebUrl(s, root, node) : node.name;
  return `${base}?share=${link.id}&e=${link.edit ? "edit" : "view"}`;
}

export function shareLabel(s: State, link: ShareLink): string {
  const who = link.scope === "org" ? t("files.peopleIn", { name: s.company.name }) : (link.peopleIds ?? []).map((id) => s.people.find((p) => p.id === id)?.name.split(" ")[0]).join(", ");
  return `${who} · ${link.edit ? t("common.edit") : t("common.show")}`;
}

// ---------------------------------------------------------------- Versionen

/** Stand vor einer Änderung oder einen konkurrierenden Entwurf als Version ablegen. */
export function recordVersion(node: FileNode, source: Pick<FileNode, "modifiedAt" | "modifiedBy" | "size" | "content"> = node) {
  if (node.kind !== "file") return;
  const v: FileVersion = { id: uid("v"), at: source.modifiedAt, by: source.modifiedBy, size: source.size ?? 0, content: source.content };
  node.versions = [...(node.versions ?? []), v].slice(-MAX_VERSIONS);
}

export interface VersionRow {
  id: ID | "current";
  number: string;
  at: string;
  by: ID;
  size: number;
  current: boolean;
}

/** Alle Versionen, neueste zuerst, nummeriert wie in SharePoint (1.0, 2.0, …) */
export function versionsOf(node: FileNode): VersionRow[] {
  const old = node.versions ?? [];
  const rows: VersionRow[] = old.map((v, i) => ({ id: v.id, number: `${i + 1}.0`, at: v.at, by: v.by, size: v.size, current: false }));
  rows.push({ id: "current", number: `${old.length + 1}.0`, at: node.modifiedAt, by: node.modifiedBy, size: node.size ?? 0, current: true });
  return rows.reverse();
}

/** Ältere Version wiederherstellen: wird zur neuen aktuellen Version (die bisherige bleibt im Verlauf) */
export function restoreVersion(s: State, nodeId: ID, versionId: ID, now = new Date()): boolean {
  const node = findIn(s.files, (f) => f.id === nodeId);
  const v = node?.versions?.find((x) => x.id === versionId);
  if (!node || !v) return false;
  recordVersion(node);
  node.content = v.content;
  node.size = v.size;
  node.modifiedAt = now.toISOString();
  node.modifiedBy = s.me;
  return true;
}

export function versionContent(node: FileNode, versionId: ID | "current") {
  return versionId === "current" ? node.content : node.versions?.find((v) => v.id === versionId)?.content;
}
