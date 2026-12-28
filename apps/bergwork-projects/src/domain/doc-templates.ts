// „Neu aus Vorlage …“ (schlanker Kern-Dienst): Dokumentvorlagen (DOCX/DOTX mit f{}-Platzhaltern) liegen in einem
// Vorlagenordner der Unternehmensablage und optional in einem eigenen Ordner je Projektvorlage. Daraus entsteht eine
// gefüllte Datei im gewählten Ordner. Ordner werden als Pfad in der Unternehmensablage gespeichert (gleich auf allen
// Geräten, auch in Microsoft 365). Das Füllen der Bytes steht in docx-fill.ts (nachgeladen).

import type { FileNode, ID, State } from "./types";
import { COMPANY_ROOT, childrenOf, createFile, nodeById, splitName } from "./files";
import { companyPathVariants } from "./company-storage";
import { resolve } from "./templates";
import { t as tr } from "../i18n";

export const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** Word-Dokument oder Dokumentvorlage */
export const isDocxName = (name: string) => /\.(docx|dotx)$/i.test(name);

export interface DocTemplate {
  node: FileNode;
  /** Herkunft: Projektvorlage oder Unternehmen */
  source: "template" | "company";
  /** Unterordner im Vorlagenordner („Briefe/Intern“), leer = direkt darin */
  group: string;
}

const parts = (path: string) => path.split("/").map((x) => x.trim()).filter(Boolean);

/** Ordner der Unternehmensablage zu einem Pfad */
export function companyFolderAt(s: State, path: string | undefined): FileNode | undefined {
  if (!path?.trim()) return undefined;
  // gegen beide Wurzeln (Bibliothek, früher Hauptablage; domain/company-storage.ts)
  for (const p of companyPathVariants(s, path)) {
    const hit = folderAtExact(s, p);
    if (hit) return hit;
  }
  return undefined;
}

function folderAtExact(s: State, path: string): FileNode | undefined {
  let parent: ID | null = null;
  let node: FileNode | undefined;
  for (const name of parts(path)) {
    node = childrenOf(s, COMPANY_ROOT, parent).find((f) => f.kind === "folder" && !f.trashedAt && f.name.toLowerCase() === name.toLowerCase());
    if (!node) return undefined;
    parent = node.id;
  }
  return node;
}

/** Pfad eines Ordners der Unternehmensablage (für die Einstellung) */
export function companyPathOf(s: State, node: FileNode): string {
  const out: string[] = [];
  for (let n: FileNode | undefined = node; n; n = n.parentId ? nodeById(s, n.parentId) : undefined) out.unshift(n.name);
  return out.join("/");
}

/** Vorlagenordner für ein Projekt: erst der der Projektvorlage, dann der des Unternehmens */
export function docTemplateFolders(s: State, projectId: ID | null): { path: string; source: DocTemplate["source"]; node: FileNode | undefined }[] {
  const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
  const tpl = project?.templateId ? s.templates.find((t) => t.id === project.templateId) : undefined;
  const out: { path: string; source: DocTemplate["source"]; node: FileNode | undefined }[] = [];
  if (tpl?.docFolder?.trim()) out.push({ path: tpl.docFolder.trim(), source: "template", node: companyFolderAt(s, tpl.docFolder) });
  const company = s.setup?.docTemplatesFolder?.trim();
  if (company && !out.some((x) => x.path.toLowerCase() === company.toLowerCase())) out.push({ path: company, source: "company", node: companyFolderAt(s, company) });
  return out;
}

/** Alle Dokumentvorlagen für ein Projekt (bzw. ohne Projekt nur die des Unternehmens), mit Unterordnern */
export function docTemplatesFor(s: State, projectId: ID | null): DocTemplate[] {
  const out: DocTemplate[] = [];
  const seen = new Set<ID>();
  for (const folder of docTemplateFolders(s, projectId)) {
    if (!folder.node) continue;
    const walk = (parentId: ID, group: string) => {
      for (const n of childrenOf(s, COMPANY_ROOT, parentId)) {
        if (n.trashedAt || seen.has(n.id)) continue;
        if (n.kind === "folder") walk(n.id, group ? `${group}/${n.name}` : n.name);
        else if (isDocxName(n.name)) {
          seen.add(n.id);
          out.push({ node: n, source: folder.source, group });
        }
      }
    };
    walk(folder.node.id, "");
  }
  return out;
}

/** Wert eines Platzhalters für ein Projekt (null = unbekannt oder leer, bleibt im Dokument sichtbar) */
export function tokenValueFor(s: State, projectId: ID | null): (path: string) => string | null {
  const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
  return (path) => {
    const r = resolve(`f{${path}}`, { project, state: s });
    return r.problems.length ? null : r.text;
  };
}

/** Name der neuen Datei: Platzhalter im Vorlagennamen aufgelöst, .dotx → .docx */
export function documentName(s: State, template: Pick<FileNode, "name">, projectId: ID | null): string {
  const [base] = splitName(template.name);
  const value = tokenValueFor(s, projectId);
  const name = base.replace(/(\\?)f\{([^{}]*)\}/g, (whole, esc: string, raw: string) => (esc ? whole.slice(1) : value(raw.trim()) ?? "")).replace(/\s+/g, " ").trim();
  return `${name.replace(/[\\/:*?"<>|]+/g, " ").trim() || base}.docx`;
}

/** Gefüllte Datei anlegen (Inhalt liegt schon als Blob vor); liefert den neuen Knoten */
export function addDocument(s: State, target: { rootId: ID; parentId: ID | null }, name: string, blobKey: string, size: number, mime = DOCX_MIME_TYPE): FileNode {
  return createFile(s, { rootId: target.rootId, parentId: target.parentId, name, content: { type: "blob", key: blobKey }, size, mime });
}

/** Vorlagenordner des Unternehmens setzen (leer = keiner) */
export function setDocTemplatesFolder(s: State, path: string | undefined) {
  if (!s.setup) return;
  if (path?.trim()) s.setup.docTemplatesFolder = parts(path).join("/");
  else delete s.setup.docTemplatesFolder;
}

/** Vorlagenordner einer Projektvorlage setzen (leer = keiner) */
export function setTemplateDocFolder(s: State, templateId: ID, path: string | undefined) {
  const t = s.templates.find((x) => x.id === templateId);
  if (!t) return;
  if (path?.trim()) t.docFolder = parts(path).join("/");
  else delete t.docFolder;
}

/** Kurzbeschreibung der Herkunft (Gruppenkopf im Dialog) */
export function sourceLabel(s: State, d: Pick<DocTemplate, "source" | "group">, projectId: ID | null): string {
  const project = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
  const tpl = project?.templateId ? s.templates.find((t) => t.id === project.templateId) : undefined;
  const head = d.source === "template" && tpl ? tpl.name : tr("common.company");
  return d.group ? `${head} › ${d.group.split("/").join(" › ")}` : head;
}

/** Alle Ordner der Unternehmensablage als Pfad (Auswahl des Vorlagenordners) */
export function companyFolderOptions(s: State): { value: string; label: string }[] {
  return s.files
    .filter((f) => f.rootId === COMPANY_ROOT && f.kind === "folder" && !f.trashedAt)
    .map((f) => companyPathOf(s, f))
    .sort()
    .map((p) => ({ value: p, label: p.split("/").join(" › ") }));
}
