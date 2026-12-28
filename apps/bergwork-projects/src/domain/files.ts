// Dateiablage (Explorer): Baum über parentId, Papierkorb über trashedAt am obersten gelöschten Knoten,
// Kopieren/Verschieben mit Kollisionsauflösung. Alle Befehle sind reine Funktionen auf dem Zustand.

import { projectTitle } from "./selectors";
import type { FileContent, FileNode, FileRoot, ID, Scope, State } from "./types";
import { uid } from "./id";
import { foldMatches, foldTerms } from "./fold";
import { recordVersion } from "./files-share";
import { newFolderName, t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";
import { hasMounts, mountedAt } from "./mounts";

export const COMPANY_ROOT = "root:company";
export const personalRootId = (userId: ID) => `root:personal:${userId}`;
export const projectRootId = (projectId: ID) => `root:${projectId}`;

export type Resolution = "replace" | "keep-both" | "skip";

export interface Target {
  rootId: ID;
  parentId: ID | null;
}

// ---------------------------------------------------------------- Lesen

export function rootById(s: State, rootId: ID): FileRoot | undefined {
  return s.fileRoots.find((r) => r.id === rootId);
}

/** Anzeigename einer Wurzel: Projektwurzeln heißen wie ihr Ordner im Explorer (ohne Ordner: Projekttitel) */
export function rootLabel(s: State, root: FileRoot | undefined): string {
  if (!root) return "";
  // weiterer Ordner eines Projekts (NAS, CAD …): eigener Name
  if (root.linked) return root.label;
  if (root.kind === "project") {
    const folder = root.storage?.path.split("/").filter(Boolean).pop();
    if (folder) return folder;
    const p = s.projects.find((x) => x.id === root.projectId);
    return p ? `${projectTitle(p, s)}` : root.label;
  }
  if (root.kind === "company") return s.company.name;
  return root.label;
}

/** Wurzeln, die eine Ansicht zeigt: persönlich = eigene Ablage, Unternehmen = Firmenablage + Projekte, Projekt = Projektablage */
export function rootsFor(s: State, scope: Scope, projectId: ID | null): FileRoot[] {
  // Projekt: Projektordner, dann weitere verknüpfte Ordner (NAS, CAD …) in ihrer Reihenfolge
  if (projectId) return [...s.fileRoots.filter((r) => r.id === projectRootId(projectId)), ...s.fileRoots.filter((r) => r.linked && r.projectId === projectId).sort((a, b) => a.linked!.order - b.linked!.order)];
  if (scope === "personal") return [...s.fileRoots.filter((r) => r.id === personalRootId(s.me)), ...s.fileRoots.filter((r) => r.extra && r.ownerId === s.me).sort((a, b) => a.extra!.order - b.extra!.order)];
  return [...s.fileRoots.filter((r) => r.kind === "company"), ...projectRoots(s)];
}

/** Projektablagen nicht archivierter Projekte, nach Projektnummer */
export function projectRoots(s: State): FileRoot[] {
  const order = new Map(s.projects.filter((p) => !p.archived).map((p) => [projectRootId(p.id), p.number] as const));
  return s.fileRoots.filter((r) => r.kind === "project" && order.has(r.id)).sort((a, b) => order.get(a.id)!.localeCompare(order.get(b.id)!));
}

export function nodeById(s: State, id: ID | null | undefined): FileNode | undefined {
  if (!id) return undefined;
  const ix = frozenIndex(s.files);
  return ix ? ix.byId.get(id) : findIn(s.files, (f) => f.id === id);
}

/**
 * Index je übernommenem (nicht mehr veränderten) Dateiarray: Kinder und Knoten in O(1) statt bei jeder Zeile einmal
 * über alle Dateien. Der Store meldet jeden neuen Zustand (`markCommitted`); Entwürfe und Kopien lesen weiter direkt.
 */
const indexCache = new WeakMap<readonly FileNode[], { byId: Map<ID, FileNode>; live: Map<string, FileNode[]> }>();
const committed = new WeakSet<readonly FileNode[]>();
export function markCommitted(files: readonly FileNode[]) {
  committed.add(files);
}
function frozenIndex(files: readonly FileNode[]) {
  if (!committed.has(files)) return null;
  let ix = indexCache.get(files);
  if (!ix) {
    const byId = new Map<ID, FileNode>();
    const live = new Map<string, FileNode[]>();
    for (const f of files) {
      byId.set(f.id, f);
      if (f.trashedAt) continue;
      const key = `${f.rootId}|${f.parentId ?? ""}`;
      const list = live.get(key);
      if (list) list.push(f);
      else live.set(key, [f]);
    }
    ix = { byId, live };
    indexCache.set(files, ix);
  }
  return ix;
}

/** Index für viele Abfragen hintereinander */
export function indexFiles(s: State) {
  const byId = new Map<ID, FileNode>();
  const children = new Map<string, FileNode[]>();
  for (const f of s.files) {
    byId.set(f.id, f);
    const key = `${f.rootId}|${f.parentId ?? ""}`;
    const list = children.get(key);
    if (list) list.push(f);
    else children.set(key, [f]);
  }
  return { byId, children };
}

/**
 * Innere Ablage, deren Inhalt in diesem Ordner liegt (Projektordner in der Unternehmensablage, domain/mounts.ts),
 * sonst null
 */
export function mountedRoot(s: State, rootId: ID, folderId: ID | null): ID | null {
  if (!hasMounts(rootId)) return null;
  return mountedAt(s, (id) => nodeById(s, id), rootId, folderId, committed.has(s.files));
}

/** Ziel auf den Besitzer abbilden: Ordner, der eine andere Ablage ist → deren oberste Ebene */
export function resolveTarget<T extends { rootId: ID; parentId: ID | null }>(s: State, target0: T): T {
  let target = target0;
  // Ordner einer anderen Ablage (unter einem Einhängepunkt gefunden): dessen Ablage zählt
  const parent = target.parentId ? nodeById(s, target.parentId) : undefined;
  if (parent && parent.rootId !== target.rootId) target = { ...target, rootId: parent.rootId };
  for (let i = 0; i < 8 && hasMounts(target.rootId); i += 1) {
    const inner = mountedRoot(s, target.rootId, target.parentId);
    if (!inner || inner === target.rootId) break;
    target = { ...target, rootId: inner, parentId: null };
  }
  return target;
}

/** Lebende (nicht gelöschte) Kinder eines Ordners bzw. der Wurzel; ein Einhängepunkt zeigt die innere Ablage */
export function childrenOf(s: State, rootId: ID, parentId: ID | null): FileNode[] {
  const inner = mountedRoot(s, rootId, parentId);
  if (inner && inner !== rootId) return childrenOf(s, inner, null);
  const ix = frozenIndex(s.files);
  if (ix) return ix.live.get(`${rootId}|${parentId ?? ""}`)?.slice() ?? [];
  return where(s.files, (f) => f.rootId === rootId && f.parentId === parentId && !f.trashedAt);
}

/** Vorfahren von oben nach unten (ohne den Knoten selbst) */
export function ancestorsOf(s: State, node: FileNode): FileNode[] {
  const out: FileNode[] = [];
  let parent = nodeById(s, node.parentId);
  const seen = new Set<ID>();
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    out.unshift(parent);
    parent = nodeById(s, parent.parentId);
  }
  return out;
}

/** Knoten oder ein Vorfahr liegt im Papierkorb */
export function isInTrash(s: State, node: FileNode): boolean {
  if (node.trashedAt) return true;
  return ancestorsOf(s, node).some((a) => a.trashedAt);
}

/** Alle Nachfahren (auch gelöschte), Tiefensuche */
export function descendantsOf(s: State, id: ID): FileNode[] {
  const out: FileNode[] = [];
  const stack = [id];
  while (stack.length) {
    const current = stack.pop()!;
    for (const f of s.files) {
      if (f.parentId === current) {
        out.push(f);
        if (f.kind === "folder") stack.push(f.id);
      }
    }
  }
  return out;
}

/** Pfad innerhalb der Wurzel, z. B. `Entwürfe\Druck\Plakat.pdf` */
export function relativePath(s: State, node: FileNode): string {
  return [...ancestorsOf(s, node).map((a) => a.name), node.name].join("\\");
}

/** Pfad mit Wurzelname, z. B. `Projektordner\Entwürfe` */
export function displayPath(s: State, node: FileNode | null, rootId: ID): string {
  const label = rootLabel(s, rootById(s, rootId));
  return node ? `${label}\\${relativePath(s, node)}` : label;
}

/** Vollständiger Speicherort für „Pfad kopieren“ (OneDrive/SharePoint/lokal) */
export function fullPath(s: State, node: FileNode): string {
  const root = rootById(s, node.rootId);
  const base = (root?.location ?? rootLabel(s, root)).replace(/\s*›\s*/g, "\\");
  return `${base}\\${relativePath(s, node)}`;
}

/** Pfad aus der Adresszeile auflösen: `Wurzel\Ordner\Unterordner` oder relativ zur aktuellen Wurzel */
export function resolvePath(s: State, roots: FileRoot[], currentRootId: ID | null, path: string): Target | null {
  const parts = path.split(/[\\/›]+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const norm = (x: string) => x.toLowerCase();
  let rootId: ID | null = null;
  const first = norm(parts[0]!);
  const root = roots.find((r) => norm(rootLabel(s, r)) === first || norm(r.label) === first || (r.kind === "project" && norm(s.projects.find((p) => p.id === r.projectId)?.name ?? "") === first));
  if (root) {
    rootId = root.id;
    parts.shift();
  } else rootId = currentRootId;
  if (!rootId) return null;
  let parentId: ID | null = null;
  for (const part of parts) {
    const next: FileNode | undefined = childrenOf(s, rootId, parentId).find((f) => f.kind === "folder" && norm(f.name) === norm(part));
    if (!next) return null;
    parentId = next.id;
  }
  return { rootId, parentId };
}

/** Oberste Elemente im Papierkorb der gegebenen Wurzeln, neueste zuerst */
export function trashOf(s: State, rootIds: ID[]): FileNode[] {
  const set = new Set(rootIds);
  return s.files
    .filter((f) => set.has(f.rootId) && f.trashedAt && !ancestorsOf(s, f).some((a) => a.trashedAt))
    .sort((a, b) => b.trashedAt!.localeCompare(a.trashedAt!));
}

/** Größe und Inhalt eines Ordners (nur lebende Elemente) */
export function folderStats(s: State, id: ID): { files: number; folders: number; size: number } {
  const stats = { files: 0, folders: 0, size: 0 };
  const node = nodeById(s, id);
  if (!node) return stats;
  // über childrenOf: ein Einhängepunkt zählt den Inhalt der inneren Ablage (domain/mounts.ts)
  const stack: FileNode[] = [node];
  while (stack.length) {
    const current = stack.pop()!;
    for (const f of childrenOf(s, current.rootId, current.id)) {
      if (f.kind === "folder") {
        stats.folders += 1;
        stack.push(f);
      } else {
        stats.files += 1;
        stats.size += f.size ?? 0;
      }
    }
  }
  return stats;
}

export function nodeSize(s: State, node: FileNode): number {
  return node.kind === "folder" ? folderStats(s, node.id).size : node.size ?? 0;
}

/** Lebende Knoten aller Wurzeln unterhalb eines Ordners (oder ganzer Wurzeln) */
function liveNodesUnder(s: State, rootIds: ID[], folderId: ID | null): FileNode[] {
  const { children } = indexFiles(s);
  const out: FileNode[] = [];
  const walk = (rootId: ID, parentId: ID | null) => {
    for (const f of children.get(`${rootId}|${parentId ?? ""}`) ?? []) {
      if (f.trashedAt) continue;
      out.push(f);
      if (f.kind === "folder") walk(rootId, f.id);
    }
  };
  for (const r of rootIds) walk(r, folderId);
  return out;
}

/**
 * Suche in Ordner + Unterordnern: alle Begriffe müssen in Name oder Textinhalt vorkommen. `names`: nur Name und Titel
 * (Dateien-Ansicht – Inhalte stehen dort im eigenen Abschnitt „In Inhalten“, features/files/contents).
 */
export function searchFiles(s: State, rootIds: ID[], folderId: ID | null, query: string, opts: { names?: boolean } = {}): FileNode[] {
  // eine Suchform für alle Suchen (domain/fold.ts): Umlaute, ß, Trennzeichen, Groß/klein
  const terms = foldTerms(query);
  if (!terms.length) return [];
  return liveNodesUnder(s, rootIds, folderId).filter((f) => foldMatches(terms, f.name, f.content?.type === "text" && !opts.names ? f.content.text : "", f.content?.type === "generated" ? f.content.title : ""));
}

/** Zuletzt geänderte Dateien */
export function recentFiles(s: State, rootIds: ID[], limit = 30): FileNode[] {
  return liveNodesUnder(s, rootIds, null)
    .filter((f) => f.kind === "file")
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    .slice(0, limit);
}

// ---------------------------------------------------------------- Typen

export function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return [name, ""];
  return [name.slice(0, dot), name.slice(dot)];
}

export const extOf = (name: string) => splitName(name)[1].slice(1).toLowerCase();

export type FileCategory = "folder" | "pdf" | "image" | "sheet" | "doc" | "text" | "csv" | "cad" | "points" | "archive" | "code" | "mail" | "other";

export function categoryOf(node: Pick<FileNode, "kind" | "name" | "mime">): FileCategory {
  if (node.kind === "folder") return "folder";
  const ext = extOf(node.name);
  if (ext === "pdf") return "pdf";
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "heic", "tif", "tiff"].includes(ext) || node.mime?.startsWith("image/") && ext !== "dxf") return "image";
  if (["xlsx", "xls", "ods"].includes(ext)) return "sheet";
  if (["docx", "doc", "odt", "rtf"].includes(ext)) return "doc";
  if (ext === "csv") return "csv";
  if (["txt", "md", "log", "ini"].includes(ext) || node.mime === "text/plain") return "text";
  if (["dwg", "dxf", "dgn"].includes(ext)) return "cad";
  if (["las", "laz", "e57", "xyz", "ply"].includes(ext)) return "points";
  if (["zip", "7z", "rar"].includes(ext)) return "archive";
  if (["xml", "json", "html", "js", "ts", "gml"].includes(ext)) return "code";
  if (["eml", "msg"].includes(ext)) return "mail";
  return "other";
}

// Dateityp wie im Explorer: Format + Art („PDF-Dokument“ / „PDF document“)
const TYPE_KIND: Record<string, [format: string, kind: "document" | "image" | "file" | "pointCloud"]> = {
  pdf: ["PDF", "document"], xml: ["XML", "document"], jpg: ["JPEG", "image"], jpeg: ["JPEG", "image"], png: ["PNG", "image"], gif: ["GIF", "image"],
  webp: ["WebP", "image"], svg: ["SVG", "image"], heic: ["HEIC", "image"], tif: ["TIFF", "image"], tiff: ["TIFF", "image"], csv: ["CSV", "file"],
  json: ["JSON", "file"], las: ["LAS", "pointCloud"], laz: ["LAZ", "pointCloud"], e57: ["E57", "pointCloud"],
};
const TYPE_LABEL: Record<string, () => string> = {
  xlsx: () => tr("files.excelWorkbook"),
  xls: () => tr("files.excelWorkbook"),
  docx: () => tr("files.wordDocument"),
  doc: () => tr("files.wordDocument"),
  txt: () => tr("files.textDocument"),
  md: () => tr("files.markdownDocument"),
  dwg: () => tr("files.autocadDrawing"),
  dxf: () => tr("files.dxfDrawing"),
  zip: () => tr("files.compressedZippedFolder"),
  pptx: () => tr("files.powerpointPresentation"),
  eml: () => tr("files.emailMessage"),
  msg: () => tr("files.outlookItem"),
};

export function typeLabel(node: Pick<FileNode, "kind" | "name">): string {
  if (node.kind === "folder") return tr("files.fileFolder");
  const ext = extOf(node.name);
  const kind = TYPE_KIND[ext];
  if (kind) return kind[1] === "file" ? tr("files.file", { toUpperCase: kind[0] }) : kind[1] === "image" ? tr("files.imageOf", { format: kind[0] }) : kind[1] === "pointCloud" ? tr("files.pointCloudOf", { format: kind[0] }) : tr("files.documentOf", { format: kind[0] });
  return TYPE_LABEL[ext]?.() ?? (ext ? tr("files.file", { toUpperCase: ext.toUpperCase() }) : tr("common.file"));
}

export function mimeFor(name: string): string {
  const ext = extOf(name);
  const map: Record<string, string> = {
    txt: "text/plain", md: "text/markdown", csv: "text/csv", pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
    xml: "application/xml", json: "application/json", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", dxf: "image/vnd.dxf", dwg: "application/acad", zip: "application/zip",
  };
  return map[ext] ?? "application/octet-stream";
}

/** Als Text bearbeitbar */
export function isTextLike(name: string, mime?: string) {
  return ["txt", "md", "csv", "xml", "json", "log", "ini", "gml", "html"].includes(extOf(name)) || !!mime?.startsWith("text/");
}

export type SortKey = "name" | "modified" | "type" | "size" | "location" | "trashed";

/**
 * Ordner zuerst (abschaltbar: Downloads nach Datum, gruppierte Liste – domain/files-groups.ts), dann nach Schlüssel;
 * Namen natürlich sortiert (Datei 2 < Datei 10)
 */
export function sortNodes(s: State, nodes: FileNode[], key: SortKey, dir: 1 | -1, foldersFirst = true): FileNode[] {
  const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
  const sizeOf = new Map<ID, number>();
  const size = (n: FileNode) => {
    if (!sizeOf.has(n.id)) sizeOf.set(n.id, n.kind === "folder" ? childrenOf(s, n.rootId, n.id).length : n.size ?? 0);
    return sizeOf.get(n.id)!;
  };
  const cmp = (a: FileNode, b: FileNode): number => {
    switch (key) {
      case "modified":
        return a.modifiedAt.localeCompare(b.modifiedAt);
      case "type":
        return collator.compare(typeLabel(a), typeLabel(b));
      case "size":
        return size(a) - size(b);
      case "location":
        return collator.compare(displayPath(s, nodeById(s, a.parentId) ?? null, a.rootId), displayPath(s, nodeById(s, b.parentId) ?? null, b.rootId));
      case "trashed":
        return (a.trashedAt ?? "").localeCompare(b.trashedAt ?? "");
      default:
        return 0;
    }
  };
  return [...nodes].sort((a, b) => {
    if (foldersFirst && a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    return (cmp(a, b) || collator.compare(a.name, b.name)) * dir;
  });
}

// ---------------------------------------------------------------- Namen

const INVALID = /[\\/:*?"<>|]/;

/** Fehlertext oder null */
export function validateName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return tr("files.theNameCanTBe");
  if (INVALID.test(trimmed)) return tr("files.aNameCanTContain");
  if (/^\.+$/.test(trimmed)) return tr("files.invalidName");
  if (trimmed.length > 200) return tr("files.theNameIsTooLong");
  return null;
}

const nameTaken = (s: State, rootId: ID, parentId: ID | null, name: string, excludeId?: ID) =>
  childrenOf(s, rootId, parentId).some((f) => f.id !== excludeId && f.name.toLowerCase() === name.toLowerCase());

/** Freier Name: „Neuer Ordner (2)“, „Plan - Kopie (3).pdf“ */
export function uniqueName(s: State, rootId: ID, parentId: ID | null, name: string, options: { excludeId?: ID; copy?: boolean; folder?: boolean } = {}): string {
  const [base0, ext] = options.folder ? [name, ""] : splitName(name);
  const base = options.copy ? tr("files.copy", { base0 }) : base0;
  let candidate = `${base}${ext}`;
  for (let n = 2; nameTaken(s, rootId, parentId, candidate, options.excludeId); n += 1) candidate = `${base} (${n})${ext}`;
  return candidate;
}

// ---------------------------------------------------------------- Anlegen, Bearbeiten

const now = () => new Date().toISOString();

function touchParent(s: State, parentId: ID | null, at: string) {
  const parent = nodeById(s, parentId);
  if (parent) {
    parent.modifiedAt = at;
    parent.modifiedBy = s.me;
  }
}

export function createFolder(s: State, rootId0: ID, parentId0: ID | null, name = newFolderName()): FileNode {
  const { rootId, parentId } = resolveTarget(s, { rootId: rootId0, parentId: parentId0 });
  const at = now();
  const node: FileNode = { id: uid("f"), rootId, parentId, name: uniqueName(s, rootId, parentId, name.trim(), { folder: true }), kind: "folder", createdAt: at, modifiedAt: at, modifiedBy: s.me };
  s.files.push(node);
  touchParent(s, parentId, at);
  return node;
}

export function createFile(s: State, init0: { rootId: ID; parentId: ID | null; name: string; content: FileContent; size?: number; mime?: string; modifiedAt?: string }): FileNode {
  const init = resolveTarget(s, init0);
  const at = now();
  const size = init.size ?? (init.content.type === "text" ? textBytes(init.content.text) : 0);
  const node: FileNode = {
    id: uid("f"),
    rootId: init.rootId,
    parentId: init.parentId,
    name: uniqueName(s, init.rootId, init.parentId, init.name.trim()),
    kind: "file",
    mime: init.mime || mimeFor(init.name),
    size,
    createdAt: at,
    modifiedAt: init.modifiedAt ?? at,
    modifiedBy: s.me,
    content: init.content,
  };
  s.files.push(node);
  touchParent(s, init.parentId, at);
  return node;
}

export const textBytes = (text: string) => new TextEncoder().encode(text).length;

/** Umbenennen; liefert Fehlertext oder null */
export function renameNode(s: State, id: ID, name: string): string | null {
  const node = nodeById(s, id);
  if (!node) return tr("files.itemNotFound");
  const trimmed = name.trim();
  const error = validateName(trimmed);
  if (error) return error;
  if (trimmed === node.name) return null;
  if (nameTaken(s, node.rootId, node.parentId, trimmed, node.id)) return tr("files.alreadyExistsInThisFolder", { trimmed });
  const extChanged = extOf(trimmed) !== extOf(node.name);
  node.name = trimmed;
  node.modifiedAt = now();
  node.modifiedBy = s.me;
  if (node.kind === "file" && extChanged) node.mime = mimeFor(trimmed);
  return null;
}

/**
 * Mehrere umbenennen wie im Explorer (F2 auf einer Auswahl): alle heißen „Name (1)“, „Name (2)“ … in der gegebenen
 * Reihenfolge, jede Datei behält ihre Endung (Ordner haben keine). Nummern, die im selben Ordner schon vergeben sind,
 * werden übersprungen – nie überschreiben. Liefert die neuen Namen je ID oder einen Fehlertext; ändert nur bei Erfolg.
 */
export function renameMany(s: State, ids: ID[], name: string): { names: Map<ID, string> } | { error: string } {
  const base = name.trim();
  const error = validateName(base);
  if (error) return { error };
  const nodes = ids.map((id) => nodeById(s, id)).filter((n): n is FileNode => !!n);
  if (!nodes.length) return { error: tr("files.itemNotFound") };
  const moving = new Set(nodes.map((n) => n.id));
  // je Ordner: Namen, die bleiben (nicht umbenannte Geschwister) plus schon vergebene neue Namen
  const taken = new Map<string, Set<string>>();
  const takenIn = (n: FileNode) => {
    const key = `${n.rootId}|${n.parentId ?? ""}`;
    let set = taken.get(key);
    if (!set) {
      set = new Set(childrenOf(s, n.rootId, n.parentId).filter((x) => !moving.has(x.id)).map((x) => x.name.toLowerCase()));
      taken.set(key, set);
    }
    return set;
  };
  // Das Feld zeigt den Namen der ersten Datei mit Endung: diese Endung gehört nicht zum gemeinsamen Namen
  const firstExt = nodes[0]!.kind === "file" ? splitName(nodes[0]!.name)[1].toLowerCase() : "";
  const stem = firstExt && splitName(base)[1].toLowerCase() === firstExt ? splitName(base)[0] : base;
  const names = new Map<ID, string>();
  let n = 0;
  for (const node of nodes) {
    const ext = node.kind === "file" ? splitName(node.name)[1] : "";
    const set = takenIn(node);
    let candidate: string;
    do {
      n += 1;
      candidate = nodes.length === 1 ? base : `${stem} (${n})${ext}`;
      if (nodes.length === 1) break;
    } while (set.has(candidate.toLowerCase()));
    if (nodes.length === 1 && set.has(candidate.toLowerCase())) return { error: tr("files.alreadyExistsInThisFolder", { trimmed: candidate }) };
    const bad = validateName(candidate);
    if (bad) return { error: bad };
    set.add(candidate.toLowerCase());
    names.set(node.id, candidate);
  }
  for (const node of nodes) {
    const next = names.get(node.id)!;
    if (next === node.name) continue;
    const extChanged = extOf(next) !== extOf(node.name);
    node.name = next;
    node.modifiedAt = now();
    node.modifiedBy = s.me;
    if (node.kind === "file" && extChanged) node.mime = mimeFor(next);
  }
  return { names };
}

export function saveText(s: State, id: ID, text: string) {
  saveEdited(s, id, { type: "text", text }, textBytes(text));
}

/**
 * Bearbeiteten Inhalt speichern (Editor). Text, der nicht UTF-8 ohne BOM war, kommt als Blob in der ursprünglichen
 * Kodierung (features/files/text-save.ts) – nie als umkodierter Text.
 */
export function saveEdited(s: State, id: ID, content: FileContent, size: number) {
  const node = nodeById(s, id);
  if (!node || node.kind !== "file") return;
  recordVersion(node);
  node.content = content;
  node.size = size;
  node.modifiedAt = now();
  node.modifiedBy = s.me;
}

/** Inhalt ersetzen (Text oder Blob), alte Fassung als Version behalten – wie Speichern im Editor */
export function replaceContent(s: State, id: ID, content: FileContent, size: number) {
  const node = nodeById(s, id);
  if (!node || node.kind !== "file") return;
  recordVersion(node);
  node.content = content;
  node.size = size;
  node.cloud = undefined;
  node.modifiedAt = now();
  node.modifiedBy = s.me;
}

export function setRootLocation(s: State, rootId: ID, location: string) {
  const root = rootById(s, rootId);
  if (!root) return;
  root.location = location.trim() || undefined;
  // eigener Ort statt der Hauptablage (domain/company-storage.ts)
  if (root.storageFrom) {
    delete root.storageFrom;
    delete root.storage;
    delete root.storageFallback;
  }
}

/** Echten Ordner auf diesem Gerät als Wurzel verbinden (Unternehmensablage, Pfad je Gerät) */
export function connectLocalRoot(s: State, rootId: ID, deviceId: string, path: string) {
  const root = rootById(s, rootId);
  if (!root || !path.trim()) return;
  root.localPaths = { ...(root.localPaths ?? {}), [deviceId]: path };
  root.location = path;
  if (root.storageFrom) {
    delete root.storageFrom;
    delete root.storage;
    delete root.storageFallback;
  }
}

// ---------------------------------------------------------------- Papierkorb

/** In den Papierkorb (nur oberster Knoten wird markiert, Inhalt bleibt erhalten) */
export function trashNodes(s: State, ids: ID[]) {
  const at = now();
  for (const node of topLevel(s, ids)) {
    if (node.trashedAt) continue;
    node.trashedAt = at;
    touchParent(s, node.parentId, at);
  }
}

/** Wiederherstellen am ursprünglichen Ort; fehlt der Ordner, landet es in der Wurzel. Namenskollision → „(2)“ */
export function restoreNodes(s: State, ids: ID[]) {
  for (const id of ids) {
    const node = nodeById(s, id);
    if (!node?.trashedAt) continue;
    const parent = nodeById(s, node.parentId);
    if (node.parentId && (!parent || isInTrash(s, parent))) node.parentId = null;
    node.trashedAt = undefined;
    node.name = uniqueName(s, node.rootId, node.parentId, node.name, { excludeId: node.id, folder: node.kind === "folder" });
  }
}

/** Endgültig löschen (mit Inhalt). Liefert Blob-Schlüssel, die danach nirgends mehr verwendet werden. */
export function purgeNodes(s: State, ids: ID[]): string[] {
  const remove = new Set<ID>();
  for (const id of ids) {
    if (!nodeById(s, id)) continue;
    remove.add(id);
    for (const d of descendantsOf(s, id)) remove.add(d.id);
  }
  const keys = new Set<string>();
  for (const f of s.files) if (remove.has(f.id) && f.content?.type === "blob") keys.add(f.content.key);
  s.files = rawItems(s.files).filter((f) => !remove.has(f.id));
  const used = blobKeysInUse(s);
  return [...keys].filter((k) => !used.has(k));
}

export function emptyTrash(s: State, rootIds: ID[]): string[] {
  return purgeNodes(s, trashOf(s, rootIds).map((f) => f.id));
}

/** Blob-Schlüssel, die Dateien oder Notizbilder noch verwenden */
export function blobKeysInUse(s: State): Set<string> {
  const keys = new Set<string>();
  for (const f of s.files) {
    if (f.content?.type === "blob") keys.add(f.content.key);
    for (const v of f.versions ?? []) if (v.content?.type === "blob") keys.add(v.content.key);
  }
  const walk = (blocks: { image?: FileContent; children?: unknown[] }[]) => {
    for (const b of blocks) {
      if (b.image?.type === "blob") keys.add(b.image.key);
      if (b.children) walk(b.children as never);
    }
  };
  for (const p of s.pages) walk(p.blocks);
  for (const m of s.mails) for (const a of m.attachments) if (a.content?.type === "blob") keys.add(a.content.key);
  for (const m of s.chat) for (const a of m.attachments ?? []) if (a.content?.type === "blob") keys.add(a.content.key);
  return keys;
}

// ---------------------------------------------------------------- Kopieren, Verschieben

/** Nur die obersten ausgewählten Knoten (Kinder ausgewählter Ordner fallen weg) */
export function topLevel(s: State, ids: ID[]): FileNode[] {
  const set = new Set(ids);
  return ids
    .map((id) => nodeById(s, id))
    .filter((n): n is FileNode => !!n)
    .filter((n) => !ancestorsOf(s, n).some((a) => set.has(a.id)))
    .filter((n, i, all) => all.findIndex((x) => x.id === n.id) === i);
}

/** Ziel liegt im Element selbst oder darunter */
export function isInside(s: State, targetParentId: ID | null, nodeId: ID): boolean {
  if (!targetParentId) return false;
  if (targetParentId === nodeId) return true;
  const target = nodeById(s, targetParentId);
  return !!target && ancestorsOf(s, target).some((a) => a.id === nodeId);
}

export function canTransfer(s: State, ids: ID[], target0: Target, mode: "move" | "copy"): boolean {
  const target = resolveTarget(s, target0);
  const nodes = topLevel(s, ids);
  if (!nodes.length) return false;
  if (nodes.some((n) => isInside(s, target.parentId, n.id))) return false;
  if (mode === "move" && nodes.every((n) => n.rootId === target.rootId && n.parentId === target.parentId && !n.trashedAt)) return false;
  return true;
}

export interface Conflict {
  source: FileNode;
  existing: FileNode;
}

/**
 * Gleichnamige Dateien im Ziel (ohne das Element selbst). Gleichnamige Ordner sind keine Kollision: sie werden
 * zusammengeführt wie im Explorer (Rückmeldung 26.11.2026: einen Ordner mit vorhandenem Namen beim Hineinziehen
 * zusammenführen, nicht umbenennen oder ersetzen) – gefragt wird nur nach gleichnamigen Dateien darin.
 * Datei trifft Ordner (oder umgekehrt) bleibt eine Kollision.
 */
export function findConflicts(s: State, ids: ID[], target: Target): Conflict[] {
  const out: Conflict[] = [];
  const walk = (sources: FileNode[], into: Target) => {
    const existing = childrenOf(s, into.rootId, into.parentId);
    for (const source of sources) {
      const hit = existing.find((e) => e.id !== source.id && e.name.toLowerCase() === source.name.toLowerCase());
      if (!hit) continue;
      if (hit.kind === "folder" && source.kind === "folder") walk(childrenOf(s, source.rootId, source.id), { rootId: into.rootId, parentId: hit.id });
      else out.push({ source, existing: hit });
    }
  };
  walk(topLevel(s, ids), target);
  return out;
}

/** Original seit dem Kopieren geändert? Der cTag deckt nur den Inhalt ab; ohne ihn zählt der eTag */
export const originalGeaendert = (von: NonNullable<FileNode["kopieVon"]>, jetzt: { cTag?: string; eTag?: string }) =>
  von.cTag && jetzt.cTag ? von.cTag !== jetzt.cTag : !!von.etag && von.etag !== jetzt.eTag;

function cloneTree(s: State, node: FileNode, target: Target, name: string, at: string): FileNode {
  const copy: FileNode = { ...structuredClone(node), id: uid("f"), rootId: target.rootId, parentId: target.parentId, name, createdAt: at, trashedAt: undefined, favorite: undefined, graph: undefined, cloud: undefined, onlineGeloescht: undefined };
  const driveId = node.graph?.extra?.driveId;
  if (node.kind === "file" && !node.content && node.graph?.id && driveId) copy.kopieVon = { driveId, itemId: node.graph.id, cTag: node.graph.extra?.cTag, etag: node.graph.etag };
  s.files.push(copy);
  if (node.kind === "folder") {
    for (const child of childrenOf(s, node.rootId, node.id)) cloneTree(s, child, { rootId: target.rootId, parentId: copy.id }, child.name, at);
  }
  return copy;
}

export function setRootDeep(s: State, node: FileNode, rootId: ID) {
  node.rootId = rootId;
  for (const d of descendantsOf(s, node.id)) d.rootId = rootId;
}

/** Datei bzw. Ordner mit Dateien, deren Inhalt nicht auf diesem Gerät liegt (online geführt, hier nie geöffnet) */
export const ungeoeffnet = (s: State, node: FileNode): boolean => [node, ...descendantsOf(s, node.id)].some((f) => f.kind === "file" && !f.content);

/** Hinweis nach „Kopieren mit Ersetzen“: die erste Kopie, die statt zu ersetzen daneben liegt (`transferNodes`) */
export function bleibtDaneben(s: State, ids: ID[], target: Target): { name: string; other: string } | undefined {
  const c = findConflicts(s, ids, target).find((x) => ungeoeffnet(s, x.source));
  return c && { name: c.source.name, other: uniqueName(s, c.existing.rootId, c.existing.parentId, c.source.name, { folder: c.source.kind === "folder" }) };
}

/**
 * Kopieren oder Verschieben mit einer Entscheidung für alle Datei-Kollisionen:
 * replace = vorhandene Datei in den Papierkorb, keep-both = „(2)“, skip = auslassen. Kopiert wird nie über etwas, solange
 * die Bytes der Quelle nicht auf dem Gerät sind (#426): dann wie keep-both. Gleichnamige Ordner werden immer
 * zusammengeführt (Explorer); der leere Quellordner geht danach beim Verschieben in den Papierkorb (Lösch-Bremse),
 * bleibt etwas darin (ausgelassen, nicht eingelesen), bleibt er stehen.
 * Liefert die IDs der Ergebnisse im Ziel.
 */
export function transferNodes(s: State, ids: ID[], target0: Target, mode: "move" | "copy", resolution: Resolution = "keep-both"): ID[] {
  const target = resolveTarget(s, target0);
  const at = now();
  const result: ID[] = [];
  for (const node of topLevel(s, ids)) {
    if (isInside(s, target.parentId, node.id)) continue;
    const sameSpot = node.rootId === target.rootId && node.parentId === target.parentId && !node.trashedAt;
    if (mode === "move" && sameSpot) {
      result.push(node.id);
      continue;
    }
    if (sameSpot) {
      result.push(cloneTree(s, node, target, uniqueName(s, node.rootId, node.parentId, node.name, { copy: true, folder: node.kind === "folder" }), at).id);
      continue;
    }
    const clash = childrenOf(s, target.rootId, target.parentId).find((e) => e.id !== node.id && e.name.toLowerCase() === node.name.toLowerCase());
    let name = node.name;
    if (clash) {
      if (clash.kind === "folder" && node.kind === "folder") {
        // Zusammenführen: Inhalt mit derselben Entscheidung (für Dateien) in den vorhandenen Ordner
        transferNodes(s, childrenOf(s, node.rootId, node.id).map((c) => c.id), { rootId: target.rootId, parentId: clash.id }, mode, resolution);
        // leerer Quellordner in den Papierkorb (nie endgültig: nicht eingelesener Inhalt auf der Platte hält die
        // Lösch-Bremse zurück); bleibt etwas darin, bleibt er
        if (mode === "move" && !childrenOf(s, node.rootId, node.id).length) node.trashedAt = at;
        result.push(clash.id);
        continue;
      }
      if (resolution === "skip") continue;
      if (resolution === "keep-both" || (mode === "copy" && ungeoeffnet(s, node))) name = uniqueName(s, target.rootId, target.parentId, node.name, { folder: node.kind === "folder" });
      else clash.trashedAt = at;
    }
    if (mode === "copy") {
      result.push(cloneTree(s, node, target, name, at).id);
    } else {
      touchParent(s, node.parentId, at);
      node.parentId = target.parentId;
      node.name = name;
      node.trashedAt = undefined;
      if (node.rootId !== target.rootId) setRootDeep(s, node, target.rootId);
      result.push(node.id);
    }
  }
  touchParent(s, target.parentId, at);
  return result;
}

/** Duplizieren im selben Ordner („Name - Kopie“) */
export function duplicateNodes(s: State, ids: ID[]): ID[] {
  const at = now();
  return topLevel(s, ids).map((node) => cloneTree(s, node, { rootId: node.rootId, parentId: node.parentId }, uniqueName(s, node.rootId, node.parentId, node.name, { copy: true, folder: node.kind === "folder" }), at).id);
}

/** Dateien eines Ordners für ZIP/Download: relative Pfade (nur lebende Elemente) */
export function zipEntries(s: State, nodes: FileNode[]): { path: string; node: FileNode }[] {
  const out: { path: string; node: FileNode }[] = [];
  const walk = (node: FileNode, prefix: string) => {
    const path = `${prefix}${node.name}`;
    if (node.kind === "file") out.push({ path, node });
    else {
      const kids = childrenOf(s, node.rootId, node.id);
      if (!kids.length) out.push({ path: `${path}/`, node });
      for (const c of kids) walk(c, `${path}/`);
    }
  };
  for (const n of nodes) walk(n, "");
  return out;
}

// ---------------------------------------------------------------- Suchbereich (Kern, domain/search-scope.ts)

/** Laufwerk unter „Dieser PC“, das (noch) nur beim Öffnen gelesen wird */
export const browseOnly = (root: FileRoot | undefined) => !!root?.drive && !root.drive.search;

/** Für den Index (`files_set_roots`): Einträge einer Ablage */
export function searchOverrides(root: FileRoot | undefined): { searchInclude?: string[]; searchExclude?: string[] } {
  if (!root?.search) return {};
  return { ...(root.search.include?.length ? { searchInclude: root.search.include.map(normRel) } : {}), ...(root.search.exclude?.length ? { searchExclude: root.search.exclude.map(normRel) } : {}) };
}

const normRel = (rel: string) => rel.split("/").filter(Boolean).join("/");
